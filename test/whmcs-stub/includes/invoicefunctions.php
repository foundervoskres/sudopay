<?php

/** Like WHMCS: records the payment; the invoice is paid when nothing is left. */
function addInvoicePayment($invoiceId, $transId, $amount, $fee, $gateway)
{
    stub_state(function ($s) use ($invoiceId, $transId, $amount, $fee, $gateway) {
        $id = (string) $invoiceId;
        $s['transactions'][] = array('invoice' => (int) $id, 'transid' => $transId, 'amount' => (string) $amount, 'fee' => (string) $fee, 'gateway' => $gateway);
        $left = stub_cents($s['invoices'][$id]['balance']) - stub_cents($amount);
        $s['invoices'][$id]['balance'] = max(0, $left) / 100;
        if ($left <= 0) {
            $s['invoices'][$id]['status'] = 'Paid';
        }
        return $s;
    });
    return true;
}
