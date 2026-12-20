<?php
defined( 'ABSPATH' ) || exit;

/** The same payment method for the block checkout. */
class SudoPay_Blocks extends Automattic\WooCommerce\Blocks\Payments\Integrations\AbstractPaymentMethodType {

	protected $name = 'sudopay';

	public function initialize() {}

	public function is_active() {
		return sudopay_gateway()->is_available();
	}

	public function get_payment_method_script_handles() {
		wp_register_script(
			'sudopay-blocks',
			plugins_url( 'assets/blocks.js', __DIR__ ),
			array( 'wc-blocks-registry', 'wc-settings', 'wp-element', 'wp-html-entities' ),
			SUDOPAY_WC_VERSION,
			true
		);
		return array( 'sudopay-blocks' );
	}

	public function get_payment_method_data() {
		$gateway = sudopay_gateway();
		return array(
			'title'       => $gateway->get_title(),
			'description' => $gateway->get_description(),
		);
	}
}
