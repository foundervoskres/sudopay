<?php
// SudoPay webhook receiver, PHP 8+, no dependencies.
//   SUDOPAY_WEBHOOK_SECRET=whsec_... php -S 0.0.0.0:3000 webhook.php

const TOLERANCE_SEC = 300;

/** $body must be the raw request body: parsing and re-encoding it breaks the signature. */
function verify(string $secret, string $body, string $header): bool
{
    parse_str(str_replace(',', '&', $header), $parts);
    $t = $parts['t'] ?? '';
    if (!ctype_digit($t) || abs(time() - (int) $t) > TOLERANCE_SEC) {
        return false;
    }
    return hash_equals(hash_hmac('sha256', "$t.$body", $secret), $parts['v1'] ?? '');
}

$secret = getenv('SUDOPAY_WEBHOOK_SECRET') ?: throw new Exception('Set SUDOPAY_WEBHOOK_SECRET: without it anyone could sign an event');
$body = file_get_contents('php://input');
if (!verify($secret, $body, $_SERVER['HTTP_SUDOPAY_SIGNATURE'] ?? '')) {
    http_response_code(400);
    exit;
}

$event = json_decode($body, true);
// Skip $event['id'] if you have already handled it: keep a unique column in your database.
if ($event['type'] === 'invoice.paid') {
    error_log('ship order ' . $event['data']['invoice']['order_id']);
}
if ($event['type'] === 'deposit') {
    $d = $event['data']['deposit'];
    error_log("add {$d['credited']} to {$d['customer_id']}");
}
http_response_code(200);
