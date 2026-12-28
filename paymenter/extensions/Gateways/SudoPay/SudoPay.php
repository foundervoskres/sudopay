<?php

/**
 * SudoPay for Paymenter: clients pay invoices in USDT (TRON, BNB Chain), Bitcoin and Litecoin
 * through your own SudoPay, or one hosted at sudopay.app.
 *
 * "Pay" makes a SudoPay invoice for what is due and sends the client to its page.
 * SudoPay calls the webhook when the invoice changes; only a correctly signed invoice.paid records a payment.
 *
 * https://github.com/foundervoskres/sudopay/tree/main/paymenter
 * MIT License
 */

namespace Paymenter\Extensions\Gateways\SudoPay;

use App\Attributes\ExtensionMeta;
use App\Classes\Extension\Gateway;
use App\Helpers\ExtensionHelper;
use App\Models\Invoice;
use App\Models\InvoiceTransaction;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\HtmlString;

#[ExtensionMeta(
    name: 'SudoPay',
    description: 'Accept USDT (TRON, BNB Chain), Bitcoin and Litecoin through your own SudoPay. No percentage fee.',
    version: self::VERSION,
    author: 'MOWAY',
    url: 'https://github.com/foundervoskres/sudopay/tree/main/paymenter',
    icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTQiIGZpbGw9IiMwZDJiMzAiLz48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSg3IDcpIHNjYWxlKC43OCkiPjxwYXRoIGQ9Ik0yNCAyNEg0MS41TDQwLjUgNDFIMjMuNVoiIGZpbGw9IiM0ZmMzYzAiLz48cGF0aCBkPSJNMTkgNUgyOUwyNCA1OUgxNFpNNyAxOEg2MEw1OCAyOEg1Wk00MSA1SDUxTDQ2IDU5SDM2Wk02IDM3SDU5TDU3IDQ3SDRaIiBmaWxsPSIjZmZmIi8+PC9nPjwvc3ZnPgo=',
)]
class SudoPay extends Gateway
{
    public const VERSION = '1.0.3';

    /** Signature tolerance, the same as in the SudoPay docs. */
    private const TOLERANCE_SEC = 300;

    public function boot()
    {
        require __DIR__ . '/routes.php';
    }

    public function getConfig($values = [])
    {
        return [
            [
                'name' => 'server_url',
                'label' => 'SudoPay address',
                'type' => 'text',
                'placeholder' => 'https://pay.example.com',
                'description' => 'Where you open your SudoPay admin. No server of your own? SudoPay is also hosted at https://sudopay.app.',
                'required' => true,
            ],
            [
                'name' => 'api_key',
                'label' => 'API key',
                'type' => 'text',
                'placeholder' => 'sk_...',
                'description' => 'In SudoPay: API & webhooks, Create a new key.',
                'encrypted' => true,
                'required' => true,
            ],
            [
                'name' => 'signing_secret',
                'label' => 'Signing secret',
                'type' => 'text',
                'placeholder' => 'whsec_...',
                'description' => 'In SudoPay: API & webhooks, Signing secret.',
                'encrypted' => true,
                'required' => true,
            ],
            [
                'name' => 'webhook_url',
                'label' => url('/extensions/sudopay/webhook'),
                'type' => 'placeholder',
                'description' => 'Paste this address into SudoPay: API & webhooks, Webhook URL.',
            ],
        ];
    }

    /** A SudoPay invoice for what is due, in the invoice's currency. Returns its page, or a message for the client. */
    public function pay(Invoice $invoice, $total)
    {
        $back = route('invoices.show', $invoice);
        $amount = number_format((float) $total, 2, '.', '');
        $currency = strtoupper((string) $invoice->currency_code);
        if ((float) $amount <= 0) {
            return $back;
        }
        if (!preg_match('/^[A-Z]{3}$/', $currency)) {
            return $this->notAvailable($invoice, 'no_currency', 'The invoice has no currency');
        }

        // A live SudoPay invoice for the same amount is used again, at the rate it was made with.
        $known = $this->api('/v1/invoices?' . http_build_query(['limit' => 100, 'order_id' => (string) $invoice->id]));
        if (isset($known['error'])) {
            return $this->notAvailable($invoice, $known['error']['code'], $known['error']['message']);
        }
        $ours = 0;
        $part = $open = null;
        foreach (is_array($known['data'] ?? null) ? $known['data'] : [] as $inv) {
            if ((string) ($inv['metadata']['paymenter_invoice'] ?? '') !== (string) $invoice->id || !self::isOurs($inv, $invoice)) {
                continue;
            }
            $ours++;
            // Its page says that the money is seen, or being checked. A second invoice would take it from the client twice.
            if (self::hasMoney($inv, $amount, $currency)) {
                return $inv['checkout_url'];
            }
            // A part of the money came: the rest is to be sent there too, and its page says how much.
            if (self::hasPart($inv)) {
                $part ??= $inv['checkout_url'];
            }
            $price = isset($inv['price']['amount']) ? $inv['price'] : ['amount' => $inv['amount'], 'currency' => 'USD'];
            if (in_array($inv['status'], ['new', 'pending'], true) && $price['amount'] === $amount && $price['currency'] === $currency
                && strtotime($inv['expires_at']) > time() + 120) {
                $open ??= $inv['checkout_url'];
            }
        }
        if (($part ?? $open) !== null) {
            return $part ?? $open;
        }

        // Only what the invoice is: no name, email or address of the client.
        $body = [
            'amount' => $amount,
            'order_id' => (string) $invoice->id,
            'description' => 'Invoice #' . ($invoice->number ?: $invoice->id),
            'metadata' => ['paymenter_invoice' => $invoice->id],
            'success_url' => self::returnUrl($invoice),
            'cancel_url' => $back,
        ];
        // Older SudoPay (before 1.3.0) takes USD only and doesn't know the field.
        if ($currency !== 'USD') {
            $body['currency'] = $currency;
        }
        $created = $this->api('/v1/invoices', $body, 'paymenter-' . substr(sha1($back), 0, 8) . '-' . $invoice->id . '-' . $ours . '-' . $amount . $currency);
        if (isset($created['error'])) {
            return $this->notAvailable($invoice, $created['error']['code'], $created['error']['message']);
        }

        return $created['checkout_url'];
    }

    /** SudoPay calls this when an invoice changes. */
    public function webhook(Request $request)
    {
        $secret = trim((string) $this->config('signing_secret'));
        if ($secret === '') {
            // Not 2xx: SudoPay repeats the call for 24 hours, time enough to paste the secret.
            Log::warning('SudoPay: paste the signing secret from SudoPay into the gateway settings');

            return response('Not set up', 503);
        }
        $body = $request->getContent();
        $signature = (string) $request->header('SudoPay-Signature', '');
        if (!self::isSigned($secret, $body, $signature, time())) {
            Log::warning('SudoPay: bad signature, check the signing secret', ['signature' => $signature, 'body' => substr($body, 0, 1000)]);

            return response('Bad signature', 400);
        }

        $event = json_decode($body, true);
        $sp = is_array($event['data']['invoice'] ?? null) ? $event['data']['invoice'] : null;
        $ref = $sp['metadata']['paymenter_invoice'] ?? null;
        $ref = is_int($ref) || is_string($ref) ? (string) $ref : '';
        // Deposits, reusable links and invoices of other shops on the same SudoPay are none of our business.
        if (!$sp || !is_string($sp['id'] ?? null) || !ctype_digit($ref)) {
            return response('Not ours', 200);
        }

        // What the client was asked to pay, in the invoice's currency. SudoPay keeps everything else in USD.
        $price = isset($sp['price']['amount'], $sp['price']['currency'])
            ? $sp['price']
            : ['amount' => (string) ($sp['amount'] ?? ''), 'currency' => 'USD'];
        $tx = [];
        foreach (is_array($sp['payments'] ?? null) ? $sp['payments'] : [] as $p) {
            $tx[] = ($p['network'] ?? '') . ' ' . ($p['tx_hash'] ?? '');
        }
        $type = (string) ($event['type'] ?? '');
        $log = [
            'event' => $event['id'] ?? '',
            'type' => $type,
            'paymenter_invoice' => $ref,
            'sudopay_invoice' => $sp['id'],
            'price' => $price['amount'] . ' ' . $price['currency'],
            'amount_usd' => $sp['amount'] ?? '',
            'received_usd' => $sp['received'] ?? '',
            'overpaid_usd' => $sp['overpaid_amount'] ?? '',
            'late' => !empty($sp['late']) ? 'yes' : 'no',
            'transactions' => implode(', ', $tx),
            'details' => rtrim(trim((string) $this->config('server_url')), '/') . '/admin/invoices/' . $sp['id'],
        ];

        if ($type !== 'invoice.paid') {
            $what = [
                'invoice.detected' => ['info', 'seen, waiting for confirmations'],
                'invoice.underpaid' => ['warning', 'underpaid: decide in SudoPay'],
                'invoice.review' => ['warning', 'held for review: decide in SudoPay'],
                'invoice.expired' => ['info', 'expired without payment'],
                'invoice.cancelled' => ['info', 'cancelled'],
                'invoice.refunded' => ['info', 'refund recorded in SudoPay'],
            ][$type] ?? ['info', $type];
            Log::log($what[0], 'SudoPay: ' . $what[1], $log);

            return response('OK', 200);
        }

        if (!empty($sp['testnet'])) {
            // SudoPay is in test mode: these coins are free for anyone.
            Log::warning('SudoPay: test coins, the connection works, no payment recorded', $log);

            return response('Test coins', 200);
        }

        // The SudoPay invoice id is the transaction id: a repeated call stops here.
        if (InvoiceTransaction::where('transaction_id', $sp['id'])->exists()) {
            return response('Already recorded', 200);
        }
        $invoice = Invoice::find((int) $ref);
        if (!$invoice) {
            Log::warning('SudoPay: paid, but there is no such invoice in Paymenter', $log);

            return response('No such invoice', 200);
        }
        if (!self::isOurs($sp, $invoice)) {
            Log::error('SudoPay: made for another Paymenter or another address of this one, record it by hand if it is yours', $log);

            return response('Not ours', 200);
        }
        if ($invoice->status === 'paid') {
            // Paid twice, by crypto or another way: the money is in your wallet, Paymenter is not told twice.
            Log::warning('SudoPay: paid twice, check whether to return it', $log);

            return response('Already paid', 200);
        }
        if ($price['currency'] !== strtoupper((string) $invoice->currency_code) || !preg_match('/^\d+(\.\d+)?$/', (string) $price['amount'])) {
            Log::error('SudoPay: paid in another currency than the invoice, record it by hand', $log);

            return response('Currency mismatch', 200);
        }

        // The whole price, also when you accepted less in SudoPay. A price smaller than the balance
        // (the invoice grew after the client pressed Pay) leaves the rest unpaid.
        ExtensionHelper::addPayment($invoice->id, 'SudoPay', $price['amount'], null, $sp['id']);
        if ($invoice->status === 'cancelled') {
            // Paymenter keeps the payment, but doesn't bring a cancelled invoice back.
            Log::warning('SudoPay: paid, but the invoice is cancelled: reopen it or return the money', $log);
        } elseif ((float) ($sp['overpaid_amount'] ?? 0) > 0) {
            Log::warning('SudoPay: paid more than needed, return the extra or add it as credit', $log);
        } else {
            Log::info('SudoPay: payment recorded', $log);
        }

        return response('Recorded', 200);
    }

    /**
     * The whole sum came to this SudoPay invoice, or it waits for the owner's decision, and Paymenter has no payment for
     * it yet. Test coins are nobody's money.
     */
    private static function hasMoney(array $sp, string $amount, string $currency): bool
    {
        if (!empty($sp['testnet'])) {
            return false;
        }
        if ($sp['status'] !== 'paid') {
            return in_array($sp['status'], ['detected', 'underpaid', 'review'], true);
        }
        // Paid, but the call to Paymenter hasn't come through. One made for another sum or currency doesn't settle this invoice.
        $price = isset($sp['price']['amount']) ? $sp['price'] : ['amount' => $sp['amount'], 'currency' => 'USD'];

        return $price['amount'] === $amount && $price['currency'] === $currency
            && !InvoiceTransaction::where('transaction_id', $sp['id'])->exists();
    }

    /** Less than needed came so far, and the rest can still be sent. */
    private static function hasPart(array $sp): bool
    {
        return empty($sp['testnet']) && $sp['status'] === 'pending'
            && array_filter($sp['payments'] ?? [], fn (array $p) => $p['status'] !== 'dropped') !== [];
    }

    /** Where a client comes back to after paying: says which Paymenter and which invoice a payment was made for. */
    private static function returnUrl(Invoice $invoice): string
    {
        return route('invoices.show', $invoice) . '?checkPayment=true';
    }

    /** Another Paymenter on the same SudoPay has invoices with the same numbers. Moving to https or www keeps it ours. */
    private static function isOurs(array $sp, Invoice $invoice): bool
    {
        $plain = fn (string $url) => preg_replace('~^https?://(www\.)?~i', '', $url);

        return is_string($sp['success_url'] ?? null) && $plain($sp['success_url']) === $plain(self::returnUrl($invoice));
    }

    /** The SudoPay-Signature header: t=<unix time>,v1=<hex HMAC-SHA256 of "t.body" with the signing secret>. */
    public static function isSigned(string $secret, string $body, string $header, int $now): bool
    {
        parse_str(str_replace(',', '&', $header), $parts);
        $t = is_string($parts['t'] ?? null) ? $parts['t'] : '';
        $v1 = is_string($parts['v1'] ?? null) ? $parts['v1'] : '';
        if (!ctype_digit($t) || abs($now - (int) $t) > self::TOLERANCE_SEC) {
            return false;
        }

        return hash_equals(hash_hmac('sha256', $t . '.' . $body, $secret), $v1);
    }

    /** What the client sees when no SudoPay invoice could be made. The reason goes to the log. */
    private function notAvailable(Invoice $invoice, string $code, string $message): HtmlString
    {
        Log::warning('SudoPay: no SudoPay invoice made', ['paymenter_invoice' => $invoice->id, 'error' => $code . ': ' . $message]);
        // A client can do something about the amount, and nothing about a wrong key.
        $text = $code === 'amount_too_small' ? $message : 'Crypto payment is not available right now. Please choose another way to pay.';

        return new HtmlString('<p>' . e($text) . '</p>');
    }

    /**
     * GET without a body, POST with one. Returns SudoPay's answer, or ['error' => ['code' => ..., 'message' => ...]]
     * the way SudoPay reports errors, also when it doesn't answer at all.
     */
    private function api(string $path, ?array $body = null, string $idempotencyKey = ''): array
    {
        $base = rtrim(trim((string) $this->config('server_url')), '/');
        $key = trim((string) $this->config('api_key'));
        if ($base === '' || $key === '') {
            return ['error' => ['code' => 'not_set_up', 'message' => 'Fill in the SudoPay address and API key']];
        }
        $http = Http::withToken($key)->acceptJson()->connectTimeout(5)->timeout(8)->withUserAgent('SudoPay-Paymenter/' . self::VERSION);
        try {
            // A lost answer must not make a second invoice.
            $res = $body === null ? $http->get($base . $path) : $http->withHeaders(['Idempotency-Key' => $idempotencyKey])->post($base . $path, $body);
        } catch (\Exception $e) {
            return ['error' => ['code' => 'sudopay_http', 'message' => $e->getMessage()]];
        }
        $data = $res->json();
        if ($res->successful() && is_array($data)) {
            return $data;
        }
        if (isset($data['error']['code'], $data['error']['message'])) {
            return ['error' => ['code' => (string) $data['error']['code'], 'message' => (string) $data['error']['message']]];
        }

        return ['error' => ['code' => 'sudopay_http', 'message' => 'HTTP ' . $res->status()]];
    }
}
