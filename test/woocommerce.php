<?php
/**
 * What the WooCommerce plugin does with an order. SudoPay is played by a filter; everything else is a real shop.
 * In any test shop with WooCommerce and the plugin on (it creates orders and changes settings):
 *
 *   wp eval-file test/woocommerce.php
 *
 * or test/woocommerce.sh, which makes such a shop in Docker.
 */

$sudopay = array();  // invoices by id, as SudoPay would return them
$asked   = array();  // requests the plugin made
$down    = false;
$converts = null;    // currencies SudoPay has rates for; null: it doesn't know the question

update_option( 'woocommerce_currency', 'USD' );
$gateway = WC()->payment_gateways()->payment_gateways()['sudopay'];
$gateway->init_settings(); // a fresh shop has none yet
$gateway->settings = array_merge( $gateway->settings, array( 'enabled' => 'yes', 'url' => 'https://pay.test/', 'api_key' => 'sk_test' ) );
$gateway->enabled  = 'yes';

add_filter( 'pre_wp_mail', '__return_true' );
add_filter( 'woocommerce_payment_complete_order_status', fn() => 'processing' ); // an order without goods would be "completed"
add_filter(
	'pre_http_request',
	function ( $pre, $args, $url ) use ( &$sudopay, &$asked, &$down, &$converts ) {
		if ( 0 !== strpos( $url, 'https://pay.test/v1/' ) ) {
			return $pre;
		}
		$asked[] = array( $args['method'], $url, json_decode( $args['body'] ?? '', true ), $args['headers'] );
		if ( $down ) {
			return new WP_Error( 'http_request_failed', 'timeout' );
		}
		$reply = fn( $code, $data ) => array( 'response' => array( 'code' => $code, 'message' => '' ), 'headers' => array(), 'cookies' => array(), 'body' => wp_json_encode( $data ) );
		if ( strpos( $url, '/v1/currencies' ) && null !== $converts ) {
			return $reply( 200, array( 'data' => array_map( fn( $c ) => array( 'currency' => $c, 'usd_rate' => '1.1' ), $converts ) ) );
		}
		if ( 'POST' === $args['method'] ) {
			$b = json_decode( $args['body'], true );
			if ( (float) $b['amount'] < 1 ) {
				return $reply( 422, array( 'error' => array( 'code' => 'amount_too_small', 'message' => 'Minimum amount is $1.00' ) ) );
			}
			$id             = 'inv_' . wp_generate_password( 12, false );
			// Like SudoPay: everything in USD, the price as it was sent in "price".
			$price          = isset( $b['currency'] ) ? array( 'amount' => $b['amount'], 'currency' => $b['currency'], 'rate' => '1.1' ) : null;
			$sudopay[ $id ] = array( 'price' => $price, 'sent' => $b ) + $b + array( 'id' => $id, 'status' => 'new', 'checkout_url' => "https://pay.test/pay/$id", 'expires_at' => gmdate( 'c', time() + 1800 ) );
			return $reply( 201, $sudopay[ $id ] );
		}
		$id = basename( $url );
		return isset( $sudopay[ $id ] ) ? $reply( 200, $sudopay[ $id ] ) : $reply( 404, array( 'error' => array( 'code' => 'not_found', 'message' => 'No such invoice' ) ) );
	},
	10,
	3
);

$order = function ( $total = '20.00' ) {
	$o = wc_create_order();
	$o->set_payment_method( 'sudopay' );
	$o->set_total( $total );
	$o->save();
	return $o->get_id();
};
$invoice = function ( $order_id ) use ( $gateway, &$sudopay ) {
	$r = $gateway->process_payment( $order_id );
	return 'success' === $r['result'] ? basename( $r['redirect'] ) : null;
};
$hook = function ( $id, $status = null, $told = null ) use ( $gateway, &$sudopay ) {
	if ( $status ) {
		$sudopay[ $id ]['status'] = $status;
	}
	return $gateway->webhook( wp_json_encode( array( 'type' => 'invoice.x', 'data' => array( 'invoice' => array( 'status' => $told ?? $sudopay[ $id ]['status'] ) + $sudopay[ $id ] ) ) ) );
};
$status = fn( $order_id ) => wc_get_order( $order_id )->get_status();
$notes  = fn( $order_id ) => implode( ' | ', array_map( fn( $n ) => wp_strip_all_tags( $n->content ), wc_get_order_notes( array( 'order_id' => $order_id ) ) ) );
$failed = 0;
$is     = function ( $what, $got, $want ) use ( &$failed ) {
	$ok      = $got === $want;
	$failed += $ok ? 0 : 1;
	echo $ok ? 'ok   ' : 'FAIL ', $what, $ok ? '' : ' got ' . wp_json_encode( $got ) . ', want ' . wp_json_encode( $want ), "\n";
};
$has = fn( $what, $text, $part ) => $is( $what, false !== strpos( $text, $part ), true );

$o = $order();
$i = $invoice( $o );
$is( 'the invoice is for the order total', $sudopay[ $i ]['amount'], '20.00' );
$is( 'pressing Pay again gives the same invoice', $invoice( $o ), $i );
$is( 'a webhook that lies is checked', array( $hook( $i, null, 'paid' ), $status( $o ) ), array( 200, 'pending' ) );
$hook( $i, 'detected' );
$is( 'seen: on hold, so WooCommerce does not cancel it', $status( $o ), 'on-hold' );
$hook( $i, 'paid' );
$is( 'paid', array( $status( $o ), wc_get_order( $o )->get_transaction_id() ), array( 'processing', $i ) );
$before = $notes( $o );
$hook( $i );
$is( 'a repeated webhook changes nothing', $notes( $o ), $before );

$o = $order();
$i = $invoice( $o );
$other = $invoice( $order( '5.00' ) );
$sudopay[ $other ]['metadata']['woocommerce_order'] = $o;
$hook( $other, 'paid' );
$is( 'an invoice of another order pays nothing', $status( $o ), 'pending' );
$is( 'invoices that are not ours: 200', $gateway->webhook( '{"data":{"invoice":{"id":"inv_x","metadata":null}}}' ), 200 );
$is( 'garbage: 200', array( $gateway->webhook( '' ), $gateway->webhook( '[1]' ), $gateway->webhook( '{"data":"x"}' ), $gateway->webhook( '{"data":{"invoice":"x"}}' ), $gateway->webhook( '{"data":{"invoice":{"id":["a"],"metadata":"x"}}}' ) ), array( 200, 200, 200, 200, 200 ) );
$down = true;
$is( 'SudoPay does not answer: it will call again', $hook( $i, 'paid' ), 503 );
$down = false;
$is( 'and then it is paid', array( $hook( $i ), $status( $o ) ), array( 200, 'processing' ) );

$o = $order();
$i = $invoice( $o );
$hook( $i, 'underpaid' );
$is( 'underpaid: on hold', $status( $o ), 'on-hold' );
$hook( $i, 'paid' );
$is( 'accepted by the owner: paid', $status( $o ), 'processing' );

$o = $order();
$i = $invoice( $o );
wc_get_order( $o )->update_status( 'cancelled' );
$hook( $i, 'expired' );
$hook( $i, 'paid' );
$is( 'late money for a cancelled order: paid', $status( $o ), 'processing' );

$o = $order();
$i = $invoice( $o );
$x = wc_get_order( $o );
$x->set_total( '500.00' );
$x->save();
$second = $invoice( $o );
$is( 'the total changed: a new invoice', array( $second !== $i, $sudopay[ $second ]['amount'] ), array( true, '500.00' ) );
$hook( $i, 'paid' );
$is( 'the old, cheaper invoice does not close the order', $status( $o ), 'on-hold' );
$hook( $second, 'paid' );
$is( 'the right one does', $status( $o ), 'processing' );

$o = $order();
$i = $invoice( $o );
$hook( $i, 'expired' );
$second = $invoice( $o );
$is( 'expired: a new invoice', $second !== $i, true );
$hook( $second, 'paid' );
$hook( $i, 'paid' );
$has( 'both paid: the owner is told', $notes( $o ), 'one more payment' );

$o = $order();
$i = $invoice( $o );
$sudopay[ $i ]['status'] = 'paid';
$gateway->sync_last( wc_get_order( $o ) );
$is( 'no webhook: paid when the customer comes back', $status( $o ), 'processing' );

$o = $order();
$i = $invoice( $o );
$sudopay[ $i ]['testnet'] = true;
$hook( $i, 'detected' );
$hook( $i, 'paid' );
$is( 'test coins: the order stays unpaid', array( $status( $o ), wc_get_order( $o )->get_transaction_id() ), array( 'pending', '' ) );
$has( 'and the owner sees that it works', $notes( $o ), 'The connection works' );
$hook( $i, 'cancelled' );
$is( 'real money again: a new invoice', $invoice( $o ) !== $i, true );

$o = $order();
$down = true;
$n = count( $asked );
$is( 'SudoPay is down: no redirect', $invoice( $o ), null );
$down = false;
$invoice( $o );
$is( 'a retry uses the same idempotency key', $asked[ $n ][3]['Idempotency-Key'], $asked[ $n + 1 ][3]['Idempotency-Key'] );
wc_clear_notices();
$invoice( $order( '0.50' ) );
$is( 'too small: the customer sees why', wc_get_notices( 'error' )[0]['notice'], 'Minimum amount is $1.00' );
wc_clear_notices();

update_option( 'woocommerce_currency', 'EUR' );
$offered = function ( $list ) use ( $gateway, &$converts ) {
	delete_transient( 'sudopay_currencies' );
	$converts = $list;
	return $gateway->is_available();
};
$is( 'EUR, SudoPay is older than 1.3.0: not offered', $offered( null ), false );
$is( 'EUR, no rate for it: not offered', $offered( array( 'USD', 'UAH' ) ), false );
$is( 'EUR, there is a rate: offered', $offered( array( 'USD', 'EUR' ) ), true );
$n = count( $asked );
$gateway->is_available();
$is( 'and not asked again on every page', count( $asked ), $n );
$o = $order( '19.99' );
$i = $invoice( $o );
$is( 'the price goes as it is, with its currency', array( $sudopay[ $i ]['amount'], $sudopay[ $i ]['currency'] ), array( '19.99', 'EUR' ) );
$is( 'pressing Pay again gives the same invoice', $invoice( $o ), $i );
$hook( $i, 'paid' );
$is( 'paid', $status( $o ), 'processing' );

$recoin = function ( $order_id, $currency ) {
	$x = wc_get_order( $order_id );
	$x->set_currency( $currency );
	$x->save();
};
$o = $order( '100.00' );
$recoin( $o, 'EUR' );
$i = $invoice( $o );
$recoin( $o, 'USD' );
$second = $invoice( $o );
$is( 'the same number in another currency: a new invoice', array( $second !== $i, isset( $sudopay[ $second ]['sent']['currency'] ) ), array( true, false ) );
$hook( $i, 'paid' );
$is( 'paid in the old currency: does not close the order', array( $status( $o ), wc_get_order( $o )->get_transaction_id() ), array( 'on-hold', '' ) );
$hook( $second, 'paid' );
$is( 'paid in the right one: does', $status( $o ), 'processing' );
delete_transient( 'sudopay_currencies' );
update_option( 'woocommerce_currency', 'USD' );

echo $failed ? "$failed failed\n" : "all passed\n";
exit( $failed ? 1 : 0 );
