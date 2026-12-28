<?php

declare(strict_types=1);

/**
 * SudoPay for FOSSBilling: clients pay invoices in USDT (TRON, BNB Chain), Bitcoin and Litecoin
 * through your own SudoPay, or one hosted at sudopay.app.
 *
 * "Pay" makes a SudoPay invoice for what is due and sends the client to its page.
 * SudoPay calls ipn.php when the invoice changes; only a correctly signed invoice.paid records a payment.
 *
 * https://github.com/foundervoskres/sudopay/tree/main/fossbilling
 * MIT License
 */

use Box\Mod\Client\Entity\Client;
use Box\Mod\Invoice\Entity\Invoice;
use Box\Mod\Invoice\Entity\Transaction;

abstract class Payment_Adapter_Sudopay_Base
{
    public const VERSION = '1.0.0';

    /** Signature tolerance, the same as in the SudoPay docs. */
    private const TOLERANCE_SEC = 300;

    private const UNAVAILABLE = 'Crypto payment is not available right now. Please choose another way to pay.';

    protected ?Pimple\Container $di = null;

    public function __construct(private $config)
    {
        foreach (['server_url' => 'SudoPay address', 'api_key' => 'API key', 'signing_secret' => 'Signing secret'] as $field => $label) {
            if ($this->setting($field) === '') {
                throw new Payment_Exception('The ":pay_gateway" payment gateway is not fully configured. Please configure the :missing', [':pay_gateway' => 'SudoPay', ':missing' => $label], 4001);
            }
        }
        if (!preg_match('~^https?://[^\s/]+~i', $this->setting('server_url'))) {
            throw new Payment_Exception('The SudoPay address must start with https:// (or http:// when SudoPay is on the same private network)');
        }
    }

    public function setDi(Pimple\Container $di): void
    {
        $this->di = $di;
    }

    public function getDi(): ?Pimple\Container
    {
        return $this->di;
    }

    public static function getConfig(): array
    {
        return [
            'supports_one_time_payments' => true,
            'supports_subscriptions' => false,
            'description' => 'Accept USDT (TRON, BNB Chain), Bitcoin and Litecoin through your own SudoPay. No percentage fee. In SudoPay open API & webhooks: create an API key, copy the signing secret, and paste the callback URL of this gateway into Webhook URL. No server of your own? SudoPay is also hosted at https://sudopay.app. Test mode here accepts free test coins: turn it off before you go live.',
            'logo' => [
                'logo' => 'Sudopay/icon.svg',
                'height' => '50px',
                'width' => '50px',
            ],
            'form' => [
                'server_url' => [
                    'text', [
                        'label' => 'SudoPay address, like https://pay.example.com:',
                        'required_when' => ['enabled' => true],
                    ],
                ],
                'api_key' => [
                    'password', [
                        'label' => 'API key (sk_...):',
                        'required_when' => ['enabled' => true],
                        'secret' => true,
                    ],
                ],
                'signing_secret' => [
                    'password', [
                        'label' => 'Signing secret (whsec_...):',
                        'required_when' => ['enabled' => true],
                        'secret' => true,
                    ],
                ],
            ],
        ];
    }

    /** A SudoPay invoice for what is due, in the invoice's currency: a button that leads to its page. */
    public function getHtml($api_admin, int $invoice_id, bool $subscription): string
    {
        $invoice = $this->invoice($invoice_id);
        if ($invoice === null) {
            throw new Payment_Exception('Invoice not found');
        }
        // A reloaded payment page must not ask for money for an invoice that is paid or cancelled.
        if ($invoice['status'] !== 'unpaid') {
            return $this->message('There is nothing to pay on this invoice.');
        }
        // The payment would come in a currency the client's balance is not in, and could not be recorded.
        if ($invoice['currency'] !== $invoice['client_currency']) {
            $this->log('warning', 'no SudoPay invoice made', ['invoice' => $invoice_id, 'error' => 'the invoice is in ' . $invoice['currency'] . ', the client in ' . $invoice['client_currency']]);

            return $this->message(self::UNAVAILABLE);
        }
        $service = $this->di['mod_service']('Invoice');
        // Newer FOSSBilling can have a part of the invoice paid already.
        $due = $this->isDoctrine() ? $service->getBalanceDue($invoice['model']) : $service->getTotalWithTax($invoice['model']);
        $amount = number_format((float) $due, 2, '.', '');
        if ((float) $amount <= 0) {
            return $this->message('There is nothing to pay on this invoice.');
        }

        $url = $this->checkoutUrl($invoice, $amount);
        if (isset($url['error'])) {
            $this->log('warning', 'no SudoPay invoice made', ['invoice' => $invoice_id, 'error' => $url['error']['code'] . ': ' . $url['error']['message']]);

            // A client can do something about the amount, and nothing about a wrong key.
            return $this->message($url['error']['code'] === 'amount_too_small' ? $url['error']['message'] : self::UNAVAILABLE);
        }
        if (!empty($url['seen'])) {
            return $this->message(in_array($url['seen'], ['underpaid', 'review'], true)
                ? 'A crypto payment for this invoice has arrived and needs a check by us. Please do not pay again, contact us.'
                : 'A crypto payment for this invoice has already been seen. Please do not pay again: the invoice is marked paid once the payment is confirmed. If that takes long, contact us.')
                . '<a class="btn btn-secondary" id="sudopay-seen" href="' . htmlspecialchars($url['url'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '">' . htmlspecialchars(__trans('See the payment'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</a>';
        }

        $html = '<a class="btn btn-primary" id="sudopay-button" href="' . htmlspecialchars($url['url'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '">' . htmlspecialchars(__trans('Pay with crypto'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</a>';
        if (!empty($this->config['auto_redirect'])) {
            $html .= '<script>window.location.href = document.getElementById("sudopay-button").href;</script>';
        }

        return $html;
    }

    /** FOSSBilling calls this for every call to ipn.php, and again when an admin presses Process on a transaction. */
    public function processTransaction($api_admin, int $id, array $data, int $gateway_id): void
    {
        $tx = $this->isDoctrine() ? $this->di['em']->getRepository(Transaction::class)->find($id) : $this->di['db']->load('Transaction', $id);
        if (!$tx) {
            throw new Payment_Exception('Transaction not found');
        }
        // The age is counted from when the call came in, so a kept one can be processed later. PHP sets this time
        // itself; the transaction's own one is local and means two moments in the hour when clocks go back.
        $came = (int) ($data['server']['REQUEST_TIME'] ?? 0);
        if ($came <= 0) {
            $came = $this->isDoctrine() ? (int) $tx->getCreatedAt()?->getTimestamp() : (int) strtotime((string) $tx->created_at);
        }
        $event = $this->signedEvent($data, $came);

        $sp = is_array($event['data']['invoice'] ?? null) ? $event['data']['invoice'] : null;
        $meta = is_array($sp['metadata'] ?? null) ? $sp['metadata'] : [];
        $ref = $meta['fossbilling_invoice'] ?? null;
        // Deposits, reusable links and invoices of other shops are none of our business. An invoice made through another
        // SudoPay gateway of this FOSSBilling is: SudoPay has one webhook URL, and a gateway added anew gets a new id.
        if (!$sp || !is_string($sp['id'] ?? null) || $sp['id'] === '' || !is_int($ref)) {
            $this->drop($tx);

            return;
        }

        $type = (string) ($event['type'] ?? '');
        $context = ['invoice' => $ref, 'sudopay_invoice' => $sp['id'], 'details' => $this->baseUrl() . '/admin/invoices/' . $sp['id']];
        if ($type !== 'invoice.paid') {
            $what = [
                'invoice.detected' => ['info', 'seen, waiting for confirmations'],
                'invoice.underpaid' => ['warning', 'underpaid: decide in SudoPay'],
                'invoice.review' => ['warning', 'held for review: decide in SudoPay'],
                'invoice.expired' => ['info', 'expired without payment'],
                'invoice.cancelled' => ['info', 'cancelled'],
                'invoice.refunded' => ['info', 'refund recorded in SudoPay'],
            ][$type] ?? ['info', 'an event this version does not know'];
            $this->log($what[0], $what[1], $context);
            // No money yet: the list of transactions is for payments.
            $this->drop($tx);

            return;
        }

        try {
            $this->withLock($sp['id'], fn () => $this->recordPaid($tx, $id, $sp, $ref, is_string($meta['fossbilling_ref'] ?? null) ? $meta['fossbilling_ref'] : '', $context));
        } catch (Throwable $e) {
            // FOSSBilling answers 200 to an error without an HTTP code, and SudoPay would not call again.
            // The log is in the same database, which may be what failed.
            try {
                $this->log('error', 'payment not recorded yet', $context + ['error' => $e->getMessage()]);
            } catch (Throwable) {
            }
            $retry = 'Box\\Mod\\Invoice\\Exception\\RetryableCallbackException';
            $why = 'SudoPay: payment ' . $sp['id'] . ' is not recorded yet: ' . $e->getMessage();

            throw class_exists($retry) ? new $retry($why) : new Payment_Exception($why, [], 503);
        }
    }

    private function recordPaid(object $tx, int $id, array $sp, int $invoiceId, string $ref, array $context): void
    {
        // What the client was asked to pay, in the invoice's currency. SudoPay keeps everything else in USD.
        // The whole price, also when you accepted less in SudoPay.
        $price = isset($sp['price']['amount'], $sp['price']['currency'])
            ? $sp['price']
            : ['amount' => $sp['amount'] ?? '', 'currency' => 'USD'];
        $amount = is_string($price['amount']) ? $price['amount'] : '';
        $currency = is_string($price['currency']) ? strtoupper($price['currency']) : '';

        // SudoPay repeats a call until it hears 200; a payment is recorded once, a refused one listed once.
        $seen = $this->sameTransactions($sp['id'], $id);
        if (in_array('processed', $seen, true)) {
            $this->drop($tx);

            return;
        }

        $invoice = $this->invoice($invoiceId);
        $why = match (true) {
            $invoice === null => 'Paid, but there is no such invoice in FOSSBilling.',
            !hash_equals(self::reference($invoice['hash']), $ref) => 'Made for another FOSSBilling. If it is yours, record it by hand.',
            !empty($sp['testnet']) && empty($this->config['test_mode']) => 'Paid with free test coins: the connection works, no payment recorded. To accept test coins, turn on test mode of this gateway.',
            !preg_match('/^\d+(\.\d+)?$/', $amount) || (float) $amount <= 0 => 'SudoPay sent no amount.',
            $currency !== $invoice['currency'] || $currency !== $invoice['client_currency'] => 'Paid in another currency than the invoice or the client has. Record it by hand.',
            default => null,
        };
        if ($why !== null) {
            $this->log('warning', $why, $context);
            if (in_array('error', $seen, true)) {
                $this->drop($tx);
            } else {
                $this->refuse($tx, $sp['id'], $amount, $currency, $invoice['model'] ?? null, $why);
            }

            return;
        }

        if ((float) ($sp['overpaid_amount'] ?? 0) > 0) {
            $this->log('warning', 'paid more than needed, return the extra or add it as credit', $context + ['overpaid_usd' => $sp['overpaid_amount']]);
        }
        $description = 'SudoPay payment ' . $sp['id'];
        if ($this->isDoctrine()) {
            $this->settleDoctrine($tx, $invoice, $sp['id'], $amount, $currency, $description);
        } else {
            $this->settle($tx, $invoice, $sp['id'], $amount, $currency, $description);
        }
        $now = $this->invoice($invoiceId);
        if (($now['status'] ?? null) === 'paid') {
            $this->log('info', 'payment recorded', $context);
        } else {
            $this->log('warning', 'payment recorded on the client\'s balance, but it was not enough and the invoice is still unpaid', $context);
        }
    }

    /**
     * FOSSBilling 0.8: the money goes to the client's balance, and the invoice is paid from it.
     * When the balance is not enough (the invoice grew after the client pressed Pay) or the invoice was paid
     * another way meanwhile, the money stays on the balance.
     */
    private function settle(object $tx, array $invoice, string $spId, string $amount, string $currency, string $description): void
    {
        $model = $invoice['model'];
        $tx->invoice_id = $model->id;
        $tx->txn_id = $spId;
        $tx->txn_status = Payment_Transaction::STATUS_COMPLETE;
        $tx->type = Payment_Transaction::TXTYPE_PAYMENT;
        $tx->amount = $amount;
        $tx->currency = $currency;
        $tx->status = Model_Transaction::STATUS_PROCESSING;
        $tx->updated_at = date('Y-m-d H:i:s');
        $this->di['db']->store($tx);

        // An earlier attempt could stop halfway, after the money was added.
        $added = $this->di['dbal']->fetchOne(
            "SELECT id FROM client_balance WHERE client_id = :client AND type = 'transaction' AND description = :description",
            ['client' => $model->client_id, 'description' => $description]
        );
        if ($added === false) {
            $client = $this->di['db']->getExistingModelById('Client', $model->client_id);
            $this->di['mod_service']('Client')->addFunds($client, $amount, $description, ['type' => 'transaction', 'rel_id' => $tx->id]);
        }

        $service = $this->di['mod_service']('Invoice');
        if ($model->status === Model_Invoice::STATUS_UNPAID) {
            if ($service->isInvoiceTypeDeposit($model)) {
                // Adding funds: the money is on the balance already, that is what the invoice is for.
                if (round((float) $amount, 2) >= round((float) $service->getTotalWithTax($model), 2)) {
                    $service->markAsPaid($model);
                }
            } else {
                if (!$model->approved) {
                    $service->approveInvoice($model, ['use_credits' => false]);
                }
                // That attempt could also stop after the money was taken off the balance, before the invoice was marked paid.
                $taken = $added !== false && $this->di['dbal']->fetchOne(
                    "SELECT id FROM client_balance WHERE client_id = :client AND type = 'invoice' AND rel_id = :invoice AND amount < 0 AND id > :added",
                    ['client' => $model->client_id, 'invoice' => (string) $model->id, 'added' => $added]
                ) !== false;
                if ($taken) {
                    $service->markAsPaid($model, false, true);
                } else {
                    $service->payInvoiceWithCredits($model);
                }
            }
        }

        $tx->status = Model_Transaction::STATUS_PROCESSED;
        $tx->error = null;
        $tx->error_code = null;
        $tx->updated_at = date('Y-m-d H:i:s');
        $this->di['db']->store($tx);
    }

    /** FOSSBilling after 0.8 does all of the above itself, in one database transaction. */
    private function settleDoctrine(Transaction $tx, array $invoice, string $spId, string $amount, string $currency, string $description): void
    {
        $model = $invoice['model'];
        $service = $this->di['mod_service']('Invoice');
        $tx->setInvoice($model);
        $tx->setTxnId($spId);
        $tx->setTxnStatus(Payment_Transaction::STATUS_COMPLETE);
        $tx->setType(Payment_Transaction::TXTYPE_PAYMENT);
        $tx->setAmount($amount);
        $tx->setCurrency($currency);
        $tx->setStatus(Transaction::STATUS_PROCESSING);
        if ($model->getStatus() === Invoice::STATUS_UNPAID && !$model->isIssued()) {
            $service->issueInvoice($model, ['use_credits' => false]);
        }
        $client = $this->di['em']->getRepository(Client::class)->find($model->getClientId());
        if (!$service->recordGatewayPayment($tx, $client, $spId, $description, 'transaction', (string) $tx->getId())) {
            $this->drop($tx);

            return;
        }
        $tx->setStatus(Transaction::STATUS_PROCESSED);
        $tx->setError(null);
        $tx->setErrorCode(null);
        $tx->setUpdatedAt(new DateTimeImmutable());
        $this->di['em']->flush();
    }

    /** Keeps the transaction with the reason, for the owner to see in Invoices → Transactions. */
    private function refuse(object $tx, string $spId, string $amount, string $currency, ?object $invoice, string $why): void
    {
        if ($this->isDoctrine()) {
            $tx->setInvoice($invoice);
            $tx->setTxnId($spId);
            $tx->setType(Payment_Transaction::TXTYPE_PAYMENT);
            $tx->setAmount(is_numeric($amount) ? $amount : null);
            $tx->setCurrency($currency);
            $tx->setStatus(Transaction::STATUS_ERROR);
            $tx->setError($why);
            $tx->setUpdatedAt(new DateTimeImmutable());
            $this->di['em']->flush();

            return;
        }
        $tx->invoice_id = $invoice->id ?? null;
        $tx->txn_id = $spId;
        $tx->type = Payment_Transaction::TXTYPE_PAYMENT;
        $tx->amount = is_numeric($amount) ? $amount : null;
        $tx->currency = $currency;
        $tx->status = Model_Transaction::STATUS_ERROR;
        $tx->error = $why;
        $tx->updated_at = date('Y-m-d H:i:s');
        $this->di['db']->store($tx);
    }

    private function drop(object $tx): void
    {
        if ($this->isDoctrine()) {
            $this->di['em']->remove($tx);
            $this->di['em']->flush();
        } else {
            $this->di['db']->trash($tx);
        }
    }

    /** @return string[] statuses of the other transactions of this SudoPay invoice */
    private function sameTransactions(string $spId, int $exceptId): array
    {
        $db = $this->isDoctrine() ? $this->di['em']->getConnection() : $this->di['dbal'];

        return $db->fetchFirstColumn(
            'SELECT status FROM ' . $db->quoteSingleIdentifier('transaction') . ' WHERE txn_id = :txn AND id != :id',
            ['txn' => $spId, 'id' => $exceptId]
        );
    }

    /** Two calls about one payment at the same moment go one after the other. */
    private function withLock(string $what, callable $do): void
    {
        $db = $this->isDoctrine() ? $this->di['em']->getConnection() : $this->di['dbal'];
        $name = 'fb:sudopay:' . substr(hash('sha256', $what), 0, 48);
        $take = $this->isDoctrine()
            ? fn (): bool => FOSSBilling\Core\Doctrine\NamedLock::acquire($db, $name, 10)
            : fn (): bool => (int) $db->fetchOne('SELECT GET_LOCK(:name, 10)', ['name' => $name]) === 1;
        if (!$take()) {
            throw new Payment_Exception('Timed out waiting to process this SudoPay payment', [], 503);
        }

        try {
            $do();
        } finally {
            if ($this->isDoctrine()) {
                FOSSBilling\Core\Doctrine\NamedLock::release($db, $name);
            } else {
                $db->fetchOne('SELECT RELEASE_LOCK(:name)', ['name' => $name]);
            }
        }
    }

    /** @return array{model: object, id: int, status: string, hash: string, number: string, currency: string, client_currency: string}|null */
    private function invoice(int $id): ?array
    {
        if ($this->isDoctrine()) {
            $m = $this->di['em']->getRepository(Invoice::class)->find($id);
            if (!$m instanceof Invoice) {
                return null;
            }
            $client = $this->di['em']->getRepository(Client::class)->find($m->getClientId());
            [$status, $hash, $serie, $nr, $currency, $clientCurrency] = [$m->getStatus(), $m->getHash(), $m->getSerie(), $m->getNr(), $m->getCurrency(), $client?->getCurrency()];
        } else {
            $m = $this->di['db']->load('Invoice', $id);
            if (!$m instanceof Model_Invoice) {
                return null;
            }
            $client = $this->di['db']->load('Client', $m->client_id);
            [$status, $hash, $serie, $nr, $currency, $clientCurrency] = [$m->status, $m->hash, $m->serie, $m->nr, $m->currency, $client->currency ?? null];
        }

        return [
            'model' => $m,
            'id' => $id,
            'status' => (string) $status,
            'hash' => (string) $hash,
            'number' => $nr ? $serie . sprintf('%05s', $nr) : (string) $id,
            'currency' => strtoupper((string) $currency),
            'client_currency' => strtoupper((string) $clientCurrency),
        ];
    }

    /** @return array{url?: string, seen?: string, error?: array{code: string, message: string}} */
    private function checkoutUrl(array $invoice, string $amount): array
    {
        $currency = $invoice['currency'];
        if (!preg_match('/^[A-Z]{3}$/', $currency)) {
            return ['error' => ['code' => 'no_currency', 'message' => 'The invoice has no currency']];
        }
        $gatewayId = (int) $this->config['gateway_id'];
        $ref = self::reference($invoice['hash']);

        // A live SudoPay invoice for the same amount is used again, at the rate it was made with.
        $known = $this->api('/v1/invoices?' . http_build_query(['limit' => 100, 'order_id' => (string) $invoice['id']]));
        if (isset($known['error'])) {
            return $known;
        }
        $ours = 0;
        $part = $open = null;
        foreach (is_array($known['data'] ?? null) ? $known['data'] : [] as $sp) {
            if (($sp['metadata']['fossbilling_ref'] ?? null) !== $ref) {
                continue;
            }
            ++$ours;
            if ($this->isUselessTest($sp)) {
                continue;
            }
            if ($this->hasMoney($sp)) {
                return self::page($sp) + ['seen' => $sp['status']];
            }
            // A part of the money came: the rest is to be sent there too, and its page says how much.
            if ($sp['status'] === 'pending' && array_filter($sp['payments'] ?? [], static fn (array $p): bool => $p['status'] !== 'dropped')) {
                $part ??= $sp;
            }
            $price = isset($sp['price']['amount']) ? $sp['price'] : ['amount' => $sp['amount'], 'currency' => 'USD'];
            if (in_array($sp['status'], ['new', 'pending'], true) && $price['amount'] === $amount && $price['currency'] === $currency
                && strtotime($sp['expires_at']) > time() + 120) {
                $open ??= $sp;
            }
        }
        if (($part ?? $open) !== null) {
            return self::page($part ?? $open);
        }

        // Only what the invoice is: no name, email or address of the client.
        $body = [
            'amount' => $amount,
            'order_id' => (string) $invoice['id'],
            'description' => 'Invoice #' . $invoice['number'],
            'metadata' => ['fossbilling_invoice' => $invoice['id'], 'fossbilling_gateway' => $gatewayId, 'fossbilling_ref' => $ref],
            'success_url' => $this->config['return_url'],
            'cancel_url' => $this->config['cancel_url'],
        ];
        // Older SudoPay (before 1.3.0) takes USD only and doesn't know the field.
        if ($currency !== 'USD') {
            $body['currency'] = $currency;
        }
        $created = $this->api('/v1/invoices', $body, 'fossbilling-' . $ref . '-' . $ours . '-' . $amount . $currency);
        if (isset($created['error'])) {
            return $created;
        }
        if ($this->isUselessTest($created)) {
            return ['error' => ['code' => 'test_mode', 'message' => 'SudoPay is in test mode and this gateway is not. Turn off test mode in SudoPay, or turn it on here to try']];
        }

        return self::page($created);
    }

    /** Money came to this SudoPay invoice and is not recorded here yet: a second one would take it from the client twice. */
    private function hasMoney(array $sp): bool
    {
        return match ($sp['status']) {
            'detected', 'underpaid', 'review' => true,
            'paid' => !in_array('processed', $this->sameTransactions($sp['id'], 0), true),
            default => false,
        };
    }

    /** Test coins are free for anyone: a live gateway doesn't send clients to pay with them. */
    private function isUselessTest(array $sp): bool
    {
        return !empty($sp['testnet']) && empty($this->config['test_mode']);
    }

    private static function page(array $sp): array
    {
        $url = $sp['checkout_url'] ?? null;

        return is_string($url) && preg_match('~^https?://~i', $url)
            ? ['url' => $url]
            : ['error' => ['code' => 'sudopay_http', 'message' => 'SudoPay sent no page to pay on']];
    }

    /** Another FOSSBilling on the same SudoPay has invoices with the same numbers; the hash of an invoice is its own. */
    private static function reference(string $invoiceHash): string
    {
        return substr(hash('sha256', 'sudopay:' . $invoiceHash), 0, 24);
    }

    /** The event, if SudoPay signed it: SudoPay-Signature is t=<unix time>,v1=<hex HMAC-SHA256 of "t.body">. */
    protected function signedEvent(array $data, int $now): array
    {
        $body = is_string($data['http_raw_post_data'] ?? null) ? $data['http_raw_post_data'] : '';
        $header = $data['server']['HTTP_SUDOPAY_SIGNATURE'] ?? '';
        parse_str(str_replace(',', '&', is_string($header) ? $header : ''), $parts);
        $t = is_string($parts['t'] ?? null) ? $parts['t'] : '';
        $v1 = is_string($parts['v1'] ?? null) ? $parts['v1'] : '';
        if (!ctype_digit($t) || abs($now - (int) $t) > self::TOLERANCE_SEC
            || !hash_equals(hash_hmac('sha256', $t . '.' . $body, $this->setting('signing_secret')), $v1)) {
            // The code becomes the HTTP status, and SudoPay calls again for 24 hours. Behind PHP-FPM FOSSBilling 0.8 has
            // answered 200 already: there the transaction stays with this error, for the owner to press Process.
            throw new Payment_Exception('SudoPay: bad signature. Check the signing secret and the clock of this server', [], 400);
        }
        $event = json_decode($body, true);

        return is_array($event) ? $event : [];
    }

    /**
     * GET without a body, POST with one. Returns SudoPay's answer, or ['error' => ['code' => ..., 'message' => ...]]
     * the way SudoPay reports errors, also when it doesn't answer at all.
     */
    private function api(string $path, ?array $body = null, string $idempotencyKey = ''): array
    {
        $options = [
            'auth_bearer' => $this->setting('api_key'),
            'headers' => ['Accept' => 'application/json', 'User-Agent' => 'SudoPay-FOSSBilling/' . self::VERSION],
            'timeout' => 8,
            'max_duration' => 10,
            'max_redirects' => 0,
        ];
        if ($body !== null) {
            $options['json'] = $body;
            // A lost answer must not make a second invoice.
            $options['headers']['Idempotency-Key'] = $idempotencyKey;
        }

        try {
            $res = $this->di['http_client']->request($body === null ? 'GET' : 'POST', $this->baseUrl() . $path, $options);
            $status = $res->getStatusCode();
            $data = json_decode($res->getContent(false), true);
        } catch (Symfony\Contracts\HttpClient\Exception\ExceptionInterface $e) {
            return ['error' => ['code' => 'sudopay_http', 'message' => $e->getMessage()]];
        }
        if ($status >= 200 && $status < 300 && is_array($data)) {
            return $data;
        }
        if (isset($data['error']['code'], $data['error']['message'])) {
            return ['error' => ['code' => (string) $data['error']['code'], 'message' => (string) $data['error']['message']]];
        }

        return ['error' => ['code' => 'sudopay_http', 'message' => 'HTTP ' . $status . ' instead of an answer from SudoPay. Check the address: https, and nothing after the domain']];
    }

    private function setting(string $name): string
    {
        $value = $this->config[$name] ?? '';

        return is_string($value) ? trim($value) : '';
    }

    private function baseUrl(): string
    {
        return rtrim($this->setting('server_url'), '/');
    }

    private function message(string $text): string
    {
        return '<p class="alert alert-warning">' . htmlspecialchars(__trans($text), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</p>';
    }

    private function log(string $level, string $what, array $context): void
    {
        $fields = implode(' ', array_map(static fn (string $k, mixed $v): string => $k . '=' . $v, array_keys($context), $context));
        // One plain string: versions of FOSSBilling fill in placeholders differently, and none may be left in it.
        $this->di['logger']->{$level}(str_replace(['%', '{', '}'], '', 'SudoPay: ' . $what . ' (' . $fields . ')'));
    }

    /** FOSSBilling after 0.8 keeps invoices in Doctrine entities instead of Model_Invoice. */
    private function isDoctrine(): bool
    {
        return class_exists(Invoice::class);
    }
}

if (interface_exists(FOSSBilling\Core\Payment\JsonWebhookAuthenticatorInterface::class)) {
    // FOSSBilling after 0.8 asks the gateway to check a call before anything about it is stored.
    class Payment_Adapter_Sudopay extends Payment_Adapter_Sudopay_Base implements FOSSBilling\Core\Payment\JsonWebhookAuthenticatorInterface
    {
        public function authenticateJsonWebhook(array $data): void
        {
            $this->signedEvent($data, time());
        }
    }
} else {
    class Payment_Adapter_Sudopay extends Payment_Adapter_Sudopay_Base
    {
    }
}
