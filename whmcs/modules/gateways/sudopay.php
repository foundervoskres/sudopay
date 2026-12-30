<?php
/**
 * SudoPay for WHMCS: clients pay invoices in USDT (TRON, BNB Chain), Bitcoin and Litecoin
 * through your own SudoPay, or one hosted at sudopay.app.
 *
 * The "Pay" button leads to callback/sudopay.php, which makes a SudoPay invoice for what is due
 * and sends the client to its page. SudoPay calls the same file when the invoice changes.
 *
 * https://github.com/foundervoskres/sudopay/tree/main/whmcs
 * MIT License
 */

if (!defined('WHMCS')) {
    die('This file cannot be accessed directly');
}

function sudopay_MetaData()
{
    return array(
        'DisplayName' => 'SudoPay',
        'APIVersion' => '1.1',
        'DisableLocalCreditCardInput' => true,
        'TokenisedStorage' => false,
    );
}

function sudopay_config()
{
    $system = isset($GLOBALS['CONFIG']['SystemURL']) ? rtrim($GLOBALS['CONFIG']['SystemURL'], '/') : '';
    $webhook = ($system !== '' ? $system : 'https://your-whmcs.example.com') . '/modules/gateways/callback/sudopay.php';

    return array(
        'FriendlyName' => array(
            'Type' => 'System',
            'Value' => 'SudoPay',
        ),
        'serverUrl' => array(
            'FriendlyName' => 'SudoPay address',
            'Type' => 'text',
            'Size' => '40',
            'Default' => '',
            'Description' => 'Where you open your SudoPay admin, like https://pay.example.com',
        ),
        'apiKey' => array(
            'FriendlyName' => 'API key',
            'Type' => 'password',
            'Size' => '40',
            'Default' => '',
            'Description' => 'In SudoPay: API & webhooks, Create a new key.',
        ),
        'webhookSecret' => array(
            'FriendlyName' => 'Signing secret',
            'Type' => 'password',
            'Size' => '40',
            'Default' => '',
            'Description' => 'In SudoPay: API & webhooks, Signing secret. Paste this address there as the Webhook URL: ' . $webhook,
        ),
    );
}

/** The button on the invoice. A SudoPay invoice is made only when the client presses it. */
function sudopay_link($params)
{
    if (trim((string) $params['serverUrl']) === '' || trim((string) $params['apiKey']) === '') {
        return '';
    }
    $action = rtrim($params['systemurl'], '/') . '/modules/gateways/callback/sudopay.php';

    return '<form method="get" action="' . htmlspecialchars($action, ENT_QUOTES, 'UTF-8') . '">'
        . '<input type="hidden" name="invoice" value="' . (int) $params['invoiceid'] . '">'
        . '<input type="hidden" name="key" value="' . SudoPayWhmcs::payKey($params, $params['invoiceid']) . '">'
        . '<input type="submit" class="btn btn-primary" value="' . htmlspecialchars($params['langpaynow'], ENT_QUOTES, 'UTF-8') . '">'
        . '</form>';
}

/** Shared by the button and the callback. A class, so no helper is taken for a WHMCS module function. */
class SudoPayWhmcs
{
    const VERSION = '1.0.3';

    /** Signature tolerance, the same as in the SudoPay docs. */
    const TOLERANCE_SEC = 300;

    /** Proves the button was shown by this WHMCS: without it anyone could look up the amounts of other clients' invoices. */
    public static function payKey(array $gateway, $invoiceId)
    {
        return hash_hmac('sha256', 'pay ' . (int) $invoiceId, trim((string) $gateway['apiKey']));
    }

    /** The SudoPay-Signature header: t=<unix time>,v1=<hex HMAC-SHA256 of "t.body" with the signing secret>. */
    public static function isSigned($secret, $body, $header, $now)
    {
        parse_str(str_replace(',', '&', (string) $header), $parts);
        $t = isset($parts['t']) && is_string($parts['t']) ? $parts['t'] : '';
        $v1 = isset($parts['v1']) && is_string($parts['v1']) ? $parts['v1'] : '';
        if (!ctype_digit($t) || abs($now - (int) $t) > self::TOLERANCE_SEC) {
            return false;
        }
        return hash_equals(hash_hmac('sha256', $t . '.' . $body, $secret), $v1);
    }

    /** Where a client comes back to after paying: says which WHMCS and which invoice a payment was made for. */
    public static function returnUrl($invoiceId)
    {
        $system = localAPI('GetConfigurationValue', array('setting' => 'SystemURL'));
        return rtrim(isset($system['value']) ? $system['value'] : '', '/') . '/viewinvoice.php?id=' . (int) $invoiceId . '&paymentsuccess=true';
    }

    /** Another WHMCS on the same SudoPay has invoices with the same numbers. Moving to https or www keeps it ours. */
    public static function isOurs(array $invoice, $invoiceId)
    {
        $plain = function ($url) {
            return preg_replace('~^https?://(www\.)?~i', '', $url);
        };
        return isset($invoice['success_url']) && is_string($invoice['success_url'])
            && $plain($invoice['success_url']) === $plain(self::returnUrl($invoiceId));
    }

    /**
     * The whole sum came to this SudoPay invoice, or it waits for the owner's decision, and WHMCS has no payment for it yet.
     * Test coins are nobody's money.
     */
    public static function hasMoney(array $inv, array $whmcs, $amount, $currency)
    {
        if (!empty($inv['testnet'])) {
            return false;
        }
        if ($inv['status'] !== 'paid') {
            return in_array($inv['status'], array('detected', 'underpaid', 'review'), true);
        }
        // Paid, but the call to WHMCS hasn't come through. One made for another sum or currency doesn't settle this invoice.
        $price = isset($inv['price']['amount']) ? $inv['price'] : array('amount' => $inv['amount'], 'currency' => 'USD');
        if (!array_key_exists('transactions', $whmcs) || $price['amount'] !== $amount || $price['currency'] !== $currency) {
            return false;
        }
        $recorded = isset($whmcs['transactions']['transaction']) && is_array($whmcs['transactions']['transaction']) ? $whmcs['transactions']['transaction'] : array();
        return !in_array($inv['id'], array_column($recorded, 'transid'), true);
    }

    /** Less than needed came so far, and the rest can still be sent. */
    public static function hasPart(array $inv)
    {
        if (!empty($inv['testnet']) || $inv['status'] !== 'pending') {
            return false;
        }
        foreach (isset($inv['payments']) && is_array($inv['payments']) ? $inv['payments'] : array() as $p) {
            if ($p['status'] !== 'dropped') {
                return true;
            }
        }
        return false;
    }

    /** What the client's invoices are in, like "EUR"; empty when WHMCS doesn't say. */
    public static function currency($userId)
    {
        $client = localAPI('GetClientsDetails', array('clientid' => $userId, 'stats' => false));
        // Older WHMCS versions answer without the "client" level.
        $code = isset($client['client']['currency_code']) ? $client['client']['currency_code'] : (isset($client['currency_code']) ? $client['currency_code'] : '');
        return strtoupper((string) $code);
    }

    public static function base(array $gateway)
    {
        return rtrim(trim((string) $gateway['serverUrl']), '/');
    }

    /**
     * Returns SudoPay's answer, or array('error' => array('code' => ..., 'message' => ...)) the way SudoPay
     * reports errors, also when it doesn't answer at all.
     */
    public static function request(array $gateway, $method, $path, $body = null, $idempotencyKey = '')
    {
        $headers = array('Authorization: Bearer ' . trim((string) $gateway['apiKey']), 'Accept: application/json');
        $ch = curl_init(self::base($gateway) . $path);
        curl_setopt_array($ch, array(
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => 8,
            CURLOPT_USERAGENT => 'SudoPay-WHMCS/' . self::VERSION,
        ));
        if ($body !== null) {
            $headers[] = 'Content-Type: application/json';
            // A lost answer must not make a second invoice.
            $headers[] = 'Idempotency-Key: ' . $idempotencyKey;
            curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
        }
        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
        $raw = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $failure = curl_error($ch);

        $data = is_string($raw) ? json_decode($raw, true) : null;
        if ($code >= 200 && $code < 300 && is_array($data)) {
            return $data;
        }
        if (isset($data['error']['code'], $data['error']['message'])) {
            return array('error' => array('code' => (string) $data['error']['code'], 'message' => (string) $data['error']['message']));
        }
        return array('error' => array('code' => 'sudopay_http', 'message' => $raw === false ? $failure : 'HTTP ' . $code));
    }
}
