<?php
/**
 * SudoPay for WHMCS, two doors in one file:
 *
 * - GET, from the "Pay" button: makes a SudoPay invoice for what is due and sends the client to it.
 * - POST, from SudoPay: an invoice changed. Only a correctly signed call is believed,
 *   and an invoice is paid only on invoice.paid.
 */

require_once __DIR__ . '/../../../init.php';
require_once __DIR__ . '/../../../includes/gatewayfunctions.php';
require_once __DIR__ . '/../../../includes/invoicefunctions.php';

$gatewayModuleName = basename(__FILE__, '.php');
$gateway = getGatewayVariables($gatewayModuleName);
if (empty($gateway['type'])) {
    die('Module Not Activated');
}
require_once __DIR__ . '/../' . $gatewayModuleName . '.php';

if (isset($_SERVER['REQUEST_METHOD']) && $_SERVER['REQUEST_METHOD'] === 'POST') {
    $body = (string) file_get_contents('php://input');
    $secret = trim((string) $gateway['webhookSecret']);
    if ($secret === '') {
        // Not 2xx: SudoPay repeats the call for 24 hours, time enough to paste the secret.
        logTransaction($gateway['name'], 'Paste the signing secret from SudoPay into the module settings.', 'Not set up');
        http_response_code(503);
        exit;
    }
    $signature = isset($_SERVER['HTTP_SUDOPAY_SIGNATURE']) ? (string) $_SERVER['HTTP_SUDOPAY_SIGNATURE'] : '';
    if (!SudoPayWhmcs::isSigned($secret, $body, $signature, time())) {
        logTransaction($gateway['name'], array('signature' => $signature, 'body' => substr($body, 0, 1000)), 'Bad signature: check the signing secret');
        http_response_code(400);
        exit;
    }

    $event = json_decode($body, true);
    $invoice = isset($event['data']['invoice']) && is_array($event['data']['invoice']) ? $event['data']['invoice'] : null;
    $whmcsId = isset($invoice['metadata']['whmcs_invoice']) && is_scalar($invoice['metadata']['whmcs_invoice']) ? (string) $invoice['metadata']['whmcs_invoice'] : '';
    // Deposits, reusable links and invoices of other shops on the same SudoPay are none of our business.
    if (!$invoice || !isset($invoice['id']) || !is_string($invoice['id']) || !ctype_digit($whmcsId)) {
        http_response_code(200);
        exit;
    }

    // What the client was asked to pay, in the invoice's currency. SudoPay keeps everything else in USD.
    $price = isset($invoice['price']['amount'], $invoice['price']['currency'])
        ? $invoice['price']
        : array('amount' => (string) $invoice['amount'], 'currency' => 'USD');
    $tx = array();
    foreach (isset($invoice['payments']) && is_array($invoice['payments']) ? $invoice['payments'] : array() as $p) {
        $tx[] = $p['network'] . ' ' . $p['tx_hash'];
    }
    $log = array(
        'event' => isset($event['id']) ? $event['id'] : '',
        'type' => isset($event['type']) ? $event['type'] : '',
        'whmcs_invoice' => $whmcsId,
        'sudopay_invoice' => $invoice['id'],
        'price' => $price['amount'] . ' ' . $price['currency'],
        'amount_usd' => isset($invoice['amount']) ? $invoice['amount'] : '',
        'received_usd' => isset($invoice['received']) ? $invoice['received'] : '',
        'overpaid_usd' => isset($invoice['overpaid_amount']) ? $invoice['overpaid_amount'] : '',
        'late' => !empty($invoice['late']) ? 'yes' : 'no',
        'transactions' => implode(', ', $tx),
        'details' => SudoPayWhmcs::base($gateway) . '/admin/invoices/' . $invoice['id'],
    );

    if ($log['type'] !== 'invoice.paid') {
        $what = array(
            'invoice.detected' => 'Seen, waiting for confirmations',
            'invoice.underpaid' => 'Underpaid: decide in SudoPay',
            'invoice.review' => 'Held for review: decide in SudoPay',
            'invoice.expired' => 'Expired without payment',
            'invoice.cancelled' => 'Cancelled',
            'invoice.refunded' => 'Refund recorded in SudoPay',
        );
        logTransaction($gateway['name'], $log, isset($what[$log['type']]) ? $what[$log['type']] : $log['type']);
        http_response_code(200);
        exit;
    }

    if (!empty($invoice['testnet'])) {
        // SudoPay is in test mode: these coins are free for anyone.
        logTransaction($gateway['name'], $log, 'Test coins: the connection works, no payment recorded');
        http_response_code(200);
        exit;
    }

    if (!SudoPayWhmcs::isOurs($invoice, $whmcsId)) {
        logTransaction($gateway['name'], $log, 'Made for another WHMCS or another address of this one: record it by hand if it is yours');
        http_response_code(200);
        exit;
    }

    $whmcsId = checkCbInvoiceID((int) $whmcsId, $gateway['name']);
    // The SudoPay invoice id is the transaction id: a repeated call stops here.
    checkCbTransID($invoice['id']);

    $current = localAPI('GetInvoice', array('invoiceid' => $whmcsId));
    if (isset($current['status']) && $current['status'] === 'Paid') {
        // Paid twice, by crypto or another way: the money is in your wallet, WHMCS is not told twice.
        logTransaction($gateway['name'], $log, 'Paid twice: check whether to return it');
        http_response_code(200);
        exit;
    }
    $currency = isset($current['userid']) ? SudoPayWhmcs::currency($current['userid']) : '';
    if ($currency === '') {
        // Not 2xx: SudoPay calls again.
        logTransaction($gateway['name'], $log, 'WHMCS did not say the currency of this invoice');
        http_response_code(503);
        exit;
    }
    if ($price['currency'] !== $currency) {
        logTransaction($gateway['name'], $log, 'Paid in another currency than the invoice: record it by hand');
        http_response_code(200);
        exit;
    }
    // The whole price, also when you accepted less in SudoPay. A price smaller than the balance
    // (the invoice grew after the client pressed Pay) leaves the rest unpaid.
    logTransaction($gateway['name'], $log, 'Success');
    addInvoicePayment($whmcsId, $invoice['id'], $price['amount'], 0, $gatewayModuleName);
    http_response_code(200);
    exit;
}

/** The client's side. */
$page = function ($status, $text, $back) {
    http_response_code($status);
    header('Content-Type: text/html; charset=utf-8');
    echo '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<title>Crypto payment</title></head><body style="font-family: sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem">'
        . '<p>' . htmlspecialchars($text, ENT_QUOTES, 'UTF-8') . '</p>'
        . ($back ? '<p><a href="' . htmlspecialchars($back, ENT_QUOTES, 'UTF-8') . '">Back to the invoice</a></p>' : '')
        . '</body></html>';
    exit;
};
$go = function ($url) {
    header('Location: ' . $url, true, 303);
    exit;
};

$invoiceId = isset($_GET['invoice']) && is_string($_GET['invoice']) && ctype_digit($_GET['invoice']) ? (int) $_GET['invoice'] : 0;
$key = isset($_GET['key']) && is_string($_GET['key']) ? $_GET['key'] : '';
if ($invoiceId <= 0 || !hash_equals(SudoPayWhmcs::payKey($gateway, $invoiceId), $key)) {
    $page(403, 'This payment link is not valid. Open the invoice again and press the button there.', null);
}

$success = SudoPayWhmcs::returnUrl($invoiceId);
$back = str_replace('&paymentsuccess=true', '', $success);
$whmcs = localAPI('GetInvoice', array('invoiceid' => $invoiceId));
if (!isset($whmcs['result']) || $whmcs['result'] !== 'success') {
    $page(404, 'Invoice not found.', null);
}
$amount = number_format((float) $whmcs['balance'], 2, '.', '');
if ($whmcs['status'] !== 'Unpaid' || (float) $amount <= 0) {
    $go($back);
}
$currency = SudoPayWhmcs::currency($whmcs['userid']);

$fail = function ($code, $message) use ($gateway, $invoiceId, $page, $back) {
    logTransaction($gateway['name'], array('whmcs_invoice' => $invoiceId, 'error' => $code . ': ' . $message), 'No SudoPay invoice made');
    // A client can do something about the amount, and nothing about a wrong key.
    $page(503, $code === 'amount_too_small' ? $message : 'Crypto payment is not available right now. Please choose another way to pay.', $back);
};
if (!preg_match('/^[A-Z]{3}$/', $currency)) {
    $fail('no_currency', 'WHMCS did not say the currency of this invoice');
}

// A live SudoPay invoice for the same amount is used again, at the rate it was made with.
$known = SudoPayWhmcs::request($gateway, 'GET', '/v1/invoices?limit=100&order_id=' . $invoiceId);
if (isset($known['error'])) {
    $fail($known['error']['code'], $known['error']['message']);
}
$ours = 0;
$part = $open = null;
foreach (isset($known['data']) && is_array($known['data']) ? $known['data'] : array() as $inv) {
    if (!isset($inv['metadata']['whmcs_invoice']) || (string) $inv['metadata']['whmcs_invoice'] !== (string) $invoiceId
        || !SudoPayWhmcs::isOurs($inv, $invoiceId)) {
        continue;
    }
    $ours++;
    // Its page says that the money is seen, or being checked. A second invoice would take it from the client twice.
    if (SudoPayWhmcs::hasMoney($inv, $whmcs, $amount, $currency)) {
        $go($inv['checkout_url']);
    }
    // A part of the money came: the rest is to be sent there too, and its page says how much.
    if ($part === null && SudoPayWhmcs::hasPart($inv)) {
        $part = $inv;
    }
    $price = isset($inv['price']['amount']) ? $inv['price'] : array('amount' => $inv['amount'], 'currency' => 'USD');
    if ($open === null && in_array($inv['status'], array('new', 'pending'), true) && $price['amount'] === $amount && $price['currency'] === $currency
        && strtotime($inv['expires_at']) > time() + 120) {
        $open = $inv;
    }
}
if ($part !== null || $open !== null) {
    $go($part !== null ? $part['checkout_url'] : $open['checkout_url']);
}

$body = array(
    'amount' => $amount,
    'order_id' => (string) $invoiceId,
    'description' => 'Invoice #' . (isset($whmcs['invoicenum']) && $whmcs['invoicenum'] !== '' ? $whmcs['invoicenum'] : $invoiceId),
    'metadata' => array('whmcs_invoice' => $invoiceId),
    'success_url' => $success,
    'cancel_url' => $back,
);
if ($currency !== 'USD') {
    $body['currency'] = $currency;
}
$created = SudoPayWhmcs::request($gateway, 'POST', '/v1/invoices', $body, 'whmcs-' . substr(sha1($success), 0, 8) . '-' . $invoiceId . '-' . $ours . '-' . $amount . $currency);
if (isset($created['error'])) {
    $fail($created['error']['code'], $created['error']['message']);
}
$go($created['checkout_url']);
