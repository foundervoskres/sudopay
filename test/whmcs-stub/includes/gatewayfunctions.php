<?php

function getGatewayVariables($gatewayName, $invoiceId = '')
{
    $s = stub_state();
    if (empty($s['gateway']['active'])) {
        return array('type' => '');
    }
    return array_merge($s['gateway'], array('type' => 'Invoices', 'name' => 'SudoPay', 'paymentmethod' => $gatewayName));
}

function logTransaction($gatewayName, $debugData, $status)
{
    stub_state(function ($s) use ($gatewayName, $debugData, $status) {
        $s['log'][] = array('gateway' => $gatewayName, 'status' => $status, 'data' => $debugData);
        return $s;
    });
}

/** Like WHMCS: dies on an unknown invoice. */
function checkCbInvoiceID($invoiceId, $gatewayName)
{
    $s = stub_state();
    if (!isset($s['invoices'][(string) $invoiceId])) {
        logTransaction($gatewayName, array('invoiceid' => $invoiceId), 'Invoice ID Not Found');
        exit;
    }
    return (int) $invoiceId;
}

/** Like WHMCS: dies when a transaction with this id is already recorded. */
function checkCbTransID($transId)
{
    foreach (stub_state()['transactions'] as $t) {
        if ($t['transid'] === $transId) {
            exit;
        }
    }
}
