<?php
/**
 * What the Paymenter extension does with an invoice when SudoPay calls. Paymenter is real, SudoPay is played
 * by signed bodies. In a throwaway container with an empty database (it creates the tables):
 *
 *   docker run --rm --entrypoint php -e DB_CONNECTION=sqlite -e DB_DATABASE=/tmp/p.sqlite \
 *     -v $PWD/paymenter/extensions/Gateways/SudoPay:/app/extensions/Gateways/SudoPay:ro -v $PWD/test:/t:ro \
 *     ghcr.io/paymenter/paymenter:latest /t/paymenter.php
 */

use App\Models\Gateway;
use App\Models\Invoice;
use App\Models\InvoiceTransaction;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Paymenter\Extensions\Gateways\SudoPay\SudoPay;

foreach (['APP_KEY' => 'base64:' . base64_encode(random_bytes(32)), 'CACHE_STORE' => 'array', 'QUEUE_CONNECTION' => 'sync', 'SESSION_DRIVER' => 'array', 'MAIL_MAILER' => 'array'] as $k => $v) {
    putenv("$k=$v");
    $_ENV[$k] = $_SERVER[$k] = $v;
}
touch(getenv('DB_DATABASE'));
require '/app/vendor/autoload.php';
$app = require '/app/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
Artisan::call('migrate', ['--force' => true]);
require_once '/app/extensions/Gateways/SudoPay/SudoPay.php';

$secret = 'whsec_test';
$gateway = new SudoPay(['server_url' => 'https://pay.test', 'api_key' => 'sk_test', 'signing_secret' => $secret]);
Gateway::create(['name' => 'SudoPay', 'extension' => 'SudoPay', 'type' => 'gateway', 'enabled' => true]);
DB::table('currencies')->insertOrIgnore(['code' => 'USD', 'name' => 'US Dollar', 'prefix' => '$', 'suffix' => '', 'format' => '1,000.00']);
$user = User::create(['first_name' => 'A', 'last_name' => 'B', 'email' => 'a@shop.test', 'password' => 'x']);

$said = [];
Log::listen(function ($m) use (&$said) {
    $said[] = $m->level . ' ' . $m->message;
});
$invoice = function (string $status = Invoice::STATUS_PENDING) use ($user) {
    $i = Invoice::create(['user_id' => $user->id, 'currency_code' => 'USD', 'due_at' => now()->addDay(), 'status' => Invoice::STATUS_PENDING]);
    $i->items()->create(['price' => '20.00', 'quantity' => 1, 'description' => 'Hosting']);
    if ($status !== $i->status) {
        $i->update(['status' => $status]);
    }
    return $i->id;
};
$returnTo = fn (int $id) => route('invoices.show', Invoice::find($id)) . '?checkPayment=true';
$hook = function (int $id, array $more = [], string $type = 'invoice.paid') use ($gateway, $secret, $returnTo) {
    $sp = $more + ['id' => 'inv_' . $id, 'amount' => '20.00', 'price' => null, 'metadata' => ['paymenter_invoice' => $id], 'payments' => [], 'success_url' => $returnTo($id)];
    $body = json_encode(['id' => 'evt_' . $id, 'type' => $type, 'data' => ['invoice' => $sp]]);
    $t = time();
    $r = Request::create('/extensions/sudopay/webhook', 'POST', [], [], [], ['HTTP_SUDOPAY_SIGNATURE' => "t=$t,v1=" . hash_hmac('sha256', "$t.$body", $secret)], $body);
    return $gateway->webhook($r)->getStatusCode();
};
$after = fn (int $id) => [Invoice::find($id)->status, InvoiceTransaction::where('invoice_id', $id)->count()];
$failed = 0;
$is = function ($what, $got, $want) use (&$failed) {
    $ok = $got === $want;
    $failed += $ok ? 0 : 1;
    echo $ok ? 'ok   ' : 'FAIL ', $what, $ok ? '' : ' got ' . json_encode($got) . ', want ' . json_encode($want), "\n";
};

$i = $invoice();
$is('seen: not paid yet', [$hook($i, [], 'invoice.detected'), $after($i)], [200, ['pending', 0]]);
$is('paid', [$hook($i, ['testnet' => false]), $after($i)], [200, ['paid', 1]]);
$is('the same call again: recorded once', [$hook($i), $after($i)], [200, ['paid', 1]]);

$i = $invoice();
$is('a SudoPay older than 1.3.1 does not say "testnet": real money', [$hook($i), $after($i)], [200, ['paid', 1]]);

$i = $invoice();
$is('test coins: nothing is recorded', [$hook($i, ['testnet' => true]), $after($i)], [200, ['pending', 0]]);
$is('and the log says why', end($said), 'warning SudoPay: test coins, the connection works, no payment recorded');

$i = $invoice(Invoice::STATUS_CANCELLED);
$is('money for a cancelled invoice is recorded', [$hook($i), $after($i)], [200, ['cancelled', 1]]);
$is('and the owner is warned', end($said), 'warning SudoPay: paid, but the invoice is cancelled: reopen it or return the money');

$i = $invoice();
$other = $invoice();
$is('made for another Paymenter, another invoice or nobody knows whom: not recorded', [
    $hook($i, ['success_url' => str_replace(parse_url($returnTo($i), PHP_URL_HOST), 'other.example.com', $returnTo($i))]),
    $hook($i, ['success_url' => $returnTo($other)]),
    $hook($i, ['success_url' => null]),
    $after($i),
], [200, 200, 200, ['pending', 0]]);
$is('and the log says why', str_contains(end($said), 'made for another Paymenter'), true);
$is('in another currency: not recorded', [$hook($i, ['price' => ['amount' => '20.00', 'currency' => 'EUR', 'rate' => '1.1']]), $after($i)], [200, ['pending', 0]]);
$is('moved to https meanwhile: still its own', [$hook($i, ['success_url' => preg_replace('~^http:~', 'https:', $returnTo($i))]), $after($i)], [200, ['paid', 1]]);

// "Pay", with money already on its way.
$there = [];
Http::fake(function ($r) use (&$there) {
    return $r->method() === 'POST'
        ? Http::response(['id' => 'inv_new', 'status' => 'new', 'checkout_url' => 'https://pay.test/pay/inv_new'], 201)
        : Http::response(['data' => $there]);
});
$i = $invoice();
$pay = function (string $status, array $more = []) use (&$there, $gateway, $returnTo, $i) {
    $there = [$more + ['id' => 'inv_old', 'status' => $status, 'testnet' => false, 'amount' => '20.00', 'price' => null, 'metadata' => ['paymenter_invoice' => $i], 'payments' => [],
        'success_url' => $returnTo($i), 'checkout_url' => 'https://pay.test/pay/inv_old', 'expires_at' => date('c', time() + 1800)]];
    return basename((string) $gateway->pay(Invoice::find($i), 20));
};
$over = ['expires_at' => date('c', time() - 60)];
$part = [['status' => 'confirmed']];
$is('Pay again while nothing came: the same page', $pay('pending'), 'inv_old');
$is('money seen, being checked or too little: the same page, not a second invoice', [$pay('detected'), $pay('detected', $over), $pay('review', $over), $pay('underpaid', $over)], array_fill(0, 4, 'inv_old'));
$is('a part came: the rest goes there too', $pay('pending', $over + ['payments' => $part]), 'inv_old');
$is('that transfer was dropped by the network: a new invoice', $pay('pending', $over + ['payments' => [['status' => 'dropped']]]), 'inv_new');
$is('paid, but the call has not come yet: the same page', $pay('paid', $over), 'inv_old');
$is('expired, cancelled, refunded, or test coins: a new invoice', [$pay('expired', $over), $pay('cancelled'), $pay('refunded', $over), $pay('detected', ['testnet' => true])], array_fill(0, 4, 'inv_new'));
$hook($i, ['id' => 'inv_old', 'amount' => '5.00']);
$is('paid and recorded, the invoice has grown since: a new one for the rest', $pay('paid', $over + ['amount' => '5.00']), 'inv_new');

echo $failed ? "$failed failed\n" : "all passed\n";
exit($failed ? 1 : 0);
