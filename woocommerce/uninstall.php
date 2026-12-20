<?php
defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

// The settings hold the API key. Orders keep their notes and invoice numbers.
delete_option( 'woocommerce_sudopay_settings' );
delete_option( 'sudopay_last_webhook' );
delete_transient( 'sudopay_currencies' );
