<?php
/**
 * Plugin Name: SudoPay – Crypto Payments for WooCommerce
 * Plugin URI: https://github.com/foundervoskres/sudopay/tree/main/woocommerce
 * Description: Accept USDT (TRON, BNB Chain), Bitcoin and Litecoin through your own SudoPay. No percentage fee.
 * Version: 1.0.0
 * Requires at least: 6.6
 * Requires PHP: 7.4
 * Requires Plugins: woocommerce
 * WC requires at least: 9.0
 * WC tested up to: 11.4
 * Author: MOWAY
 * Author URI: https://moway.dev
 * License: MIT
 * License URI: https://opensource.org/license/mit
 * Text Domain: sudopay-crypto-payments-for-woocommerce
 */

defined( 'ABSPATH' ) || exit;

const SUDOPAY_WC_VERSION = '1.0.0';

add_action(
	'before_woocommerce_init',
	function () {
		foreach ( array( 'custom_order_tables', 'cart_checkout_blocks' ) as $feature ) {
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( $feature, __FILE__, true );
		}
	}
);

add_action(
	'woocommerce_init',
	function () {
		require_once __DIR__ . '/includes/class-sudopay-gateway.php';
	}
);

add_filter(
	'woocommerce_payment_gateways',
	function ( $gateways ) {
		$gateways[] = 'SudoPay_Gateway';
		return $gateways;
	}
);

add_action(
	'woocommerce_blocks_payment_method_type_registration',
	function ( $registry ) {
		require_once __DIR__ . '/includes/class-sudopay-blocks.php';
		$registry->register( new SudoPay_Blocks() );
	}
);

add_filter(
	'plugin_action_links_' . plugin_basename( __FILE__ ),
	function ( $links ) {
		$url = admin_url( 'admin.php?page=wc-settings&tab=checkout&section=sudopay' );
		array_unshift( $links, '<a href="' . esc_url( $url ) . '">' . esc_html__( 'Settings', 'sudopay-crypto-payments-for-woocommerce' ) . '</a>' );
		return $links;
	}
);

/** SudoPay calls here when an invoice changes. */
add_action(
	'woocommerce_api_sudopay',
	function () {
		status_header( sudopay_gateway()->webhook( (string) file_get_contents( 'php://input' ) ) );
		exit;
	}
);

/** The customer came back before the webhook, or the webhook address isn't set: ask SudoPay now. */
add_action(
	'template_redirect',
	function () {
		if ( ! is_order_received_page() ) {
			return;
		}
		$order = wc_get_order( absint( get_query_var( 'order-received' ) ) );
		// phpcs:ignore WordPress.Security.NonceVerification.Recommended -- the order key is the secret here, as in WooCommerce itself.
		$key = isset( $_GET['key'] ) ? sanitize_text_field( wp_unslash( $_GET['key'] ) ) : '';
		if ( $order && 'sudopay' === $order->get_payment_method() && $order->key_is_valid( $key ) && ! $order->is_paid() ) {
			sudopay_gateway()->sync_last( $order );
		}
	}
);

/** @return SudoPay_Gateway */
function sudopay_gateway() {
	return WC()->payment_gateways()->payment_gateways()['sudopay'];
}
