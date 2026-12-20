( function () {
	const data = window.wc.wcSettings.getPaymentMethodData( 'sudopay', {} );
	const text = window.wp.htmlEntities.decodeEntities;
	const el = window.wp.element.createElement;
	const content = el( 'div', null, text( data.description || '' ) );
	window.wc.wcBlocksRegistry.registerPaymentMethod( {
		name: 'sudopay',
		label: el( 'span', null, text( data.title ) ),
		ariaLabel: text( data.title ),
		content,
		edit: content,
		canMakePayment: () => true,
		supports: { features: [ 'products' ] },
	} );
} )();
