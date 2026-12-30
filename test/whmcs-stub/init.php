<?php
/**
 * Stands in for WHMCS in test/whmcs.ts: only what the module calls, with the data in state.json.
 * WHMCS is commercial and can't be installed without a licence.
 */

define('WHMCS', true);

/** Inside the container, not on the shared folder: a file shared with the Mac shows changes late. */
function stub_state($change = null)
{
    $h = fopen(sys_get_temp_dir() . '/whmcs-state.json', 'c+');
    flock($h, LOCK_EX);
    $state = json_decode(stream_get_contents($h), true);
    if ($change) {
        $state = $change($state);
        ftruncate($h, 0);
        rewind($h);
        fwrite($h, json_encode($state, JSON_PRETTY_PRINT));
    }
    flock($h, LOCK_UN);
    fclose($h);
    return $state;
}

/** Money as cents, the way WHMCS keeps it in decimal(16,2) columns. */
function stub_cents($amount)
{
    return (int) round(((float) $amount) * 100);
}

function localAPI($command, $values = array(), $adminUser = '')
{
    $s = stub_state();
    switch ($command) {
        case 'GetConfigurationValue':
            return array('result' => 'success', 'setting' => $values['setting'], 'value' => $s['config'][$values['setting']]);
        case 'GetInvoice':
            $id = (string) $values['invoiceid'];
            if (!isset($s['invoices'][$id])) {
                return array('result' => 'error', 'message' => 'Invoice ID Not Found');
            }
            $i = $s['invoices'][$id];
            // WHMCS answers amounts as strings with two decimals.
            $tx = array();
            foreach ($s['transactions'] as $t) {
                if ((string) $t['invoice'] === $id) {
                    $tx[] = array('transid' => $t['transid'], 'amountin' => $t['amount'], 'gateway' => $t['gateway']);
                }
            }
            return array(
                'transactions' => $tx ? array('transaction' => $tx) : '',
                'result' => 'success', 'invoiceid' => (int) $id, 'invoicenum' => isset($i['invoicenum']) ? $i['invoicenum'] : '',
                'userid' => $i['userid'], 'status' => $i['status'],
                'total' => number_format($i['total'], 2, '.', ''), 'balance' => number_format($i['balance'], 2, '.', ''),
            );
        case 'GetClientsDetails':
            if (!isset($s['clients'][(string) $values['clientid']])) {
                return array('result' => 'error', 'message' => 'Client Not Found');
            }
            return array('result' => 'success', 'client' => array('id' => $values['clientid'], 'currency_code' => $s['clients'][(string) $values['clientid']]['currency_code']));
    }
    return array('result' => 'error', 'message' => 'Unknown command ' . $command);
}
