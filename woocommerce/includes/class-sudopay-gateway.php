<?php
defined( 'ABSPATH' ) || exit;

/**
 * An order gets a SudoPay invoice; the customer pays on the SudoPay page.
 *
 * Nothing in a webhook is believed: it only says which invoice to look at. The status is always read
 * from SudoPay with the API key, so there is no signing secret to copy and nothing to forge.
 */
class SudoPay_Gateway extends WC_Payment_Gateway {

	/** Order meta: invoice id => what we know about it. An order can have several, if the first one expired. */
	const META = '_sudopay_invoices';

	public function __construct() {
		$this->id                 = 'sudopay';
		$this->has_fields         = false;
		$this->method_title       = 'SudoPay';
		$this->method_description = __( 'USDT (TRON, BNB Chain), Bitcoin and Litecoin through your own SudoPay.', 'sudopay-crypto-payments-for-woocommerce' );
		$this->supports           = array( 'products' );
		$this->init_form_fields();
		$this->init_settings();
		$this->title       = $this->get_option( 'title' );
		$this->description = $this->get_option( 'description' );
		add_action( 'woocommerce_update_options_payment_gateways_sudopay', array( $this, 'process_admin_options' ) );
	}

	public function init_form_fields() {
		$this->form_fields = array(
			'enabled'     => array(
				'title'   => __( 'Enable', 'sudopay-crypto-payments-for-woocommerce' ),
				'type'    => 'checkbox',
				'label'   => __( 'Accept crypto', 'sudopay-crypto-payments-for-woocommerce' ),
				'default' => 'no',
			),
			'url'         => array(
				'title'       => __( 'SudoPay address', 'sudopay-crypto-payments-for-woocommerce' ),
				'type'        => 'url',
				'placeholder' => 'https://pay.example.com',
				'description' => __( 'Where you open your SudoPay admin.', 'sudopay-crypto-payments-for-woocommerce' ),
				'default'     => '',
			),
			'api_key'     => array(
				'title'       => __( 'API key', 'sudopay-crypto-payments-for-woocommerce' ),
				'type'        => 'password',
				'description' => __( 'In SudoPay: API & webhooks → Create a new key.', 'sudopay-crypto-payments-for-woocommerce' ),
				'default'     => '',
			),
			'webhook'     => array(
				'title'       => __( 'Webhook URL', 'sudopay-crypto-payments-for-woocommerce' ),
				'type'        => 'title',
				'description' => $this->webhook_hint(),
			),
			'title'       => array(
				'title'   => __( 'Name at checkout', 'sudopay-crypto-payments-for-woocommerce' ),
				'type'    => 'text',
				'default' => __( 'Crypto (USDT, BTC, LTC)', 'sudopay-crypto-payments-for-woocommerce' ),
			),
			'description' => array(
				'title'   => __( 'Text at checkout', 'sudopay-crypto-payments-for-woocommerce' ),
				'type'    => 'textarea',
				'default' => __( 'You will choose the coin on the next page.', 'sudopay-crypto-payments-for-woocommerce' ),
			),
		);
	}

	private function webhook_hint() {
		$last = get_option( 'sudopay_last_webhook' );
		return '<code>' . esc_html( WC()->api_request_url( 'sudopay' ) ) . '</code><br>'
			. esc_html__( 'Paste it in SudoPay: API & webhooks → Webhook URL. Without it an order is marked paid only when the customer comes back to the shop.', 'sudopay-crypto-payments-for-woocommerce' ) . '<br>'
			. ( $last
				/* translators: %s: how long ago, like "5 minutes" */
				? esc_html( sprintf( __( 'Works: the last call was %s ago.', 'sudopay-crypto-payments-for-woocommerce' ), human_time_diff( $last ) ) )
				: esc_html__( 'No calls yet.', 'sudopay-crypto-payments-for-woocommerce' ) );
	}

	/** Saving also checks the address and the key, so a typo shows up here and not at a customer's checkout. */
	public function process_admin_options() {
		$saved = parent::process_admin_options();
		if ( '' !== $this->get_option( 'url' ) && '' !== $this->get_option( 'api_key' ) ) {
			delete_transient( 'sudopay_currencies' );
			$answer   = $this->api( 'GET', '/v1/networks' );
			$currency = get_woocommerce_currency();
			if ( is_wp_error( $answer ) ) {
				/* translators: %s: the reason */
				WC_Admin_Settings::add_error( sprintf( __( "Can't connect to SudoPay: %s", 'sudopay-crypto-payments-for-woocommerce' ), $answer->get_error_message() ) );
			} elseif ( ! $this->converts( $currency ) ) {
				/* translators: %s: the shop's currency, like EUR */
				WC_Admin_Settings::add_error( sprintf( __( 'Connected, but SudoPay has no exchange rate for %s, so crypto is hidden at checkout. Other currencies than USD need SudoPay 1.3.0 or newer.', 'sudopay-crypto-payments-for-woocommerce' ), $currency ) );
			} else {
				WC_Admin_Settings::add_message( __( 'Connected to SudoPay.', 'sudopay-crypto-payments-for-woocommerce' ) );
			}
		}
		return $saved;
	}

	public function is_available() {
		return parent::is_available() && '' !== $this->get_option( 'url' ) && '' !== $this->get_option( 'api_key' ) && $this->converts( get_woocommerce_currency() );
	}

	/**
	 * Whether SudoPay can convert prices in this currency: it keeps the rates, the plugin only sends the price.
	 * Asked once an hour; a server that didn't answer is asked again in a minute.
	 */
	private function converts( $currency ) {
		if ( 'USD' === $currency ) {
			return true;
		}
		$list = get_transient( 'sudopay_currencies' );
		if ( ! is_array( $list ) ) {
			$answer = $this->api( 'GET', '/v1/currencies' );
			$list   = is_wp_error( $answer ) ? array() : wp_list_pluck( $answer['data'], 'currency' );
			set_transient( 'sudopay_currencies', $list, $list ? HOUR_IN_SECONDS : MINUTE_IN_SECONDS );
		}
		return in_array( $currency, $list, true );
	}

	public function process_payment( $order_id ) {
		$order    = wc_get_order( $order_id );
		$currency = $order->get_currency();
		$amount   = number_format( $order->get_total(), 'USD' === $currency ? 2 : min( 3, wc_get_price_decimals() ), '.', '' );
		$known    = $this->invoices( $order );

		// A live invoice is used again, at the rate it was made with.
		foreach ( $known as $inv ) {
			// Invoices made before 1.0.2 don't say their currency; sync() checks it anyway.
			if ( $inv['total'] === $order->get_total() && ( $inv['currency'] ?? $currency ) === $currency && in_array( $inv['status'], array( 'new', 'pending' ), true ) && $inv['expires'] > time() + 2 * MINUTE_IN_SECONDS ) {
				return $this->go( $inv['url'] );
			}
		}

		$body = array(
			'amount'      => $amount,
			'order_id'    => (string) $order->get_order_number(),
			'description' => wp_specialchars_decode( get_bloginfo( 'name' ), ENT_QUOTES ),
			'metadata'    => array( 'woocommerce_order' => $order->get_id() ),
			'success_url' => $this->get_return_url( $order ),
			'cancel_url'  => $order->get_checkout_payment_url(),
		);
		if ( 'USD' !== $currency ) {
			$body['currency'] = $currency;
		}
		$inv = $this->api(
			'POST',
			'/v1/invoices',
			$body,
			// A lost answer must not make a second invoice.
			$order->get_order_key() . '-' . count( $known ) . '-' . $amount . $currency
		);
		if ( is_wp_error( $inv ) ) {
			wc_get_logger()->error( 'Order ' . $order->get_id() . ': ' . $inv->get_error_message(), array( 'source' => 'sudopay' ) );
			// A customer can do something about the amount, and nothing about a wrong key.
			$text = 'amount_too_small' === $inv->get_error_code()
				? $inv->get_error_message()
				: __( 'Crypto payment is not available right now. Please choose another way to pay.', 'sudopay-crypto-payments-for-woocommerce' );
			wc_add_notice( $text, 'error' );
			return array( 'result' => 'failure' );
		}

		$known[ $inv['id'] ] = array(
			'status'   => $inv['status'],
			'total'    => $order->get_total(),
			'currency' => $currency,
			'url'      => $inv['checkout_url'],
			'expires'  => strtotime( $inv['expires_at'] ),
		);
		$order->update_meta_data( self::META, $known );
		$order->save();
		return $this->go( $inv['checkout_url'] );
	}

	private function go( $url ) {
		return array(
			'result'   => 'success',
			'redirect' => $url,
		);
	}

	/**
	 * Returns the HTTP status: SudoPay repeats everything that is not 2xx for 24 hours.
	 * Invoices that are not from this shop (made by hand, reusable links) are none of our business: 200.
	 */
	public function webhook( $body ) {
		$event = json_decode( $body, true );
		$inv   = isset( $event['data']['invoice'] ) ? $event['data']['invoice'] : null;
		if ( ! is_array( $inv ) || empty( $inv['id'] ) || ! is_string( $inv['id'] ) || empty( $inv['metadata']['woocommerce_order'] ) ) {
			return 200;
		}
		$order = wc_get_order( absint( $inv['metadata']['woocommerce_order'] ) );
		if ( ! $order || ! isset( $this->invoices( $order )[ $inv['id'] ] ) ) {
			return 200;
		}
		if ( ! $this->sync( $order->get_id(), $inv['id'] ) ) {
			return 503;
		}
		update_option( 'sudopay_last_webhook', time(), false );
		return 200;
	}

	public function sync_last( $order ) {
		$ids = array_keys( $this->invoices( $order ) );
		if ( $ids ) {
			$this->sync( $order->get_id(), end( $ids ) );
		}
	}

	/** Brings the order to what SudoPay says about the invoice. False if SudoPay didn't answer. */
	private function sync( $order_id, $id ) {
		$inv = $this->api( 'GET', '/v1/invoices/' . rawurlencode( $id ) );
		if ( is_wp_error( $inv ) ) {
			wc_get_logger()->error( 'Invoice ' . $id . ': ' . $inv->get_error_message(), array( 'source' => 'sudopay' ) );
			return false;
		}
		// Read the order after the request: the webhook and the returning customer can come at the same moment.
		// WooCommerce remembers the order for the whole request, so without this it is the copy from before it, and saving
		// that one would erase an invoice made meanwhile.
		clean_post_cache( $order_id );
		if ( \Automattic\WooCommerce\Utilities\OrderUtil::orders_cache_usage_is_enabled() ) {
			wc_get_container()->get( \Automattic\WooCommerce\Caches\OrderCache::class )->remove( $order_id );
			// The "HPOS Data Caching" option keeps the rows and the meta in a cache of their own.
			$store = WC_Data_Store::load( 'order' );
			if ( $store->has_callable( 'clear_cached_data' ) ) {
				$store->clear_cached_data( array( $order_id ) );
			}
		}
		$order = wc_get_order( $order_id );
		if ( ! $order ) {
			return true; // deleted meanwhile
		}
		$order->read_meta_data( true );
		$known = $this->invoices( $order );
		if ( $known[ $id ]['status'] === $inv['status'] ) {
			return true;
		}
		$total                  = $known[ $id ]['total'];
		$known[ $id ]['status'] = $inv['status'];
		// Saved together with the order's new status: a crash in between must not leave a paid order looking handled.
		$order->update_meta_data( self::META, $known );

		$link = sprintf( '<a href="%s" target="_blank">%s</a>', esc_url( $this->base() . '/admin/invoices/' . $id ), esc_html( $id ) );
		if ( ! empty( $inv['testnet'] ) ) {
			// SudoPay is in test mode: these coins are free for anyone, so nothing in the order changes.
			/* translators: 1: invoice id, 2: status */
			$order->add_order_note( sprintf( __( 'SudoPay, test mode: invoice %1$s is %2$s. The connection works. The order stays unpaid: test coins are not money.', 'sudopay-crypto-payments-for-woocommerce' ), $link, $inv['status'] ) );
			$order->save();
			return true;
		}
		switch ( $inv['status'] ) {
			case 'paid':
				if ( $order->is_paid() || $order->get_transaction_id() ) {
					/* translators: %s: invoice id */
					$order->add_order_note( sprintf( __( 'SudoPay: one more payment came for this order, invoice %s. Check whether to return it.', 'sudopay-crypto-payments-for-woocommerce' ), $link ) );
				} elseif ( $total !== $order->get_total() || ( $inv['price']['currency'] ?? 'USD' ) !== $order->get_currency() ) {
					/* translators: 1: amount, 2: invoice id */
					$order->update_status( 'on-hold', sprintf( __( 'SudoPay: $%1$s is paid, but the order total or currency has changed since. Invoice %2$s.', 'sudopay-crypto-payments-for-woocommerce' ), $inv['amount'], $link ) );
				} else {
					/* translators: 1: amount, 2: invoice id */
					$order->add_order_note( sprintf( __( 'SudoPay: $%1$s is paid, invoice %2$s.', 'sudopay-crypto-payments-for-woocommerce' ), $inv['amount'], $link ) );
					$order->payment_complete( $id );
				}
				break;
			case 'detected':
				// On hold: WooCommerce cancels unpaid "pending" orders by itself, and the money is already on its way.
				/* translators: %s: invoice id */
				$this->hold( $order, sprintf( __( 'SudoPay: the payment is seen, waiting for confirmations. Invoice %s.', 'sudopay-crypto-payments-for-woocommerce' ), $link ) );
				break;
			case 'underpaid':
			case 'review':
				/* translators: %s: invoice id */
				$this->hold( $order, sprintf( __( 'SudoPay: the payment needs your decision. Invoice %s.', 'sudopay-crypto-payments-for-woocommerce' ), $link ) );
				break;
			case 'refunded':
				/* translators: %s: invoice id */
				$order->add_order_note( sprintf( __( 'SudoPay: a refund is recorded, invoice %s.', 'sudopay-crypto-payments-for-woocommerce' ), $link ) );
				break;
			case 'expired':
			case 'cancelled':
				/* translators: 1: invoice id, 2: status */
				$order->add_order_note( sprintf( __( 'SudoPay: invoice %1$s is %2$s without a payment.', 'sudopay-crypto-payments-for-woocommerce' ), $link, $inv['status'] ) );
				break;
		}
		$order->save();
		return true;
	}

	private function hold( $order, $note ) {
		if ( $order->needs_payment() ) {
			$order->update_status( 'on-hold', $note );
		} else {
			$order->add_order_note( $note );
		}
	}

	private function invoices( $order ) {
		$known = $order->get_meta( self::META );
		return is_array( $known ) ? $known : array();
	}

	private function base() {
		return untrailingslashit( $this->get_option( 'url' ) );
	}

	/** @return array|WP_Error */
	private function api( $method, $path, $body = null, $idempotency = '' ) {
		$args = array(
			'method'  => $method,
			'timeout' => 8,
			'headers' => array( 'Authorization' => 'Bearer ' . $this->get_option( 'api_key' ) ),
		);
		if ( null !== $body ) {
			$args['body']                       = wp_json_encode( $body );
			$args['headers']['Content-Type']    = 'application/json';
			$args['headers']['Idempotency-Key'] = $idempotency;
		}
		$res = wp_remote_request( $this->base() . $path, $args );
		if ( is_wp_error( $res ) ) {
			return $res;
		}
		$code = wp_remote_retrieve_response_code( $res );
		$data = json_decode( wp_remote_retrieve_body( $res ), true );
		if ( $code >= 200 && $code < 300 && is_array( $data ) ) {
			return $data;
		}
		return new WP_Error(
			isset( $data['error']['code'] ) ? $data['error']['code'] : 'sudopay_http',
			isset( $data['error']['message'] ) ? $data['error']['message'] : 'HTTP ' . $code
		);
	}
}
