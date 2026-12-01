<?php
/**
 * FEDAL Tienda: lo que theme.json y las plantillas no alcanzan.
 *
 * @package fedal-tienda
 */

/*
 * La ficha de producto de WooCommerce trae "Category: " y "Tags: " escritos en inglés en su
 * plantilla de bloques (blockified/single-product.html), y la traducción es_CL no los alcanza.
 * Se cambian al dibujar el bloque, en vez de copiar la plantilla entera al tema y tener que
 * seguirle los cambios a WooCommerce.
 */
add_filter(
	'render_block_data',
	static function ( array $block ): array {
		if ( 'core/post-terms' !== $block['blockName'] ) {
			return $block;
		}
		$en_espanol = array(
			'Category: ' => 'Categoría: ',
			'Tags: '     => 'Etiquetas: ',
		);
		$prefijo    = $block['attrs']['prefix'] ?? '';
		if ( isset( $en_espanol[ $prefijo ] ) ) {
			$block['attrs']['prefix'] = $en_espanol[ $prefijo ];
		}
		return $block;
	}
);

/*
 * Las zapatillas se cargan en talla chilena (CL) y la ficha trae la tabla de equivalencias con
 * US y el largo del pie en centímetros (usuario, 2026-12-01). Va como una pestaña más de la ficha, solo en la
 * categoría Zapatillas. La tabla vive en el tema (partes/tabla-de-tallas.php) y no en cada
 * producto, para que sea una sola y no se desordene al cargar productos.
 */
add_filter(
	'woocommerce_product_tabs',
	static function ( array $pestanas ): array {
		if ( has_term( 'zapatillas', 'product_cat' ) ) {
			$pestanas['tabla_de_tallas'] = array(
				'title'    => 'Tabla de tallas',
				'priority' => 15,
				'callback' => static function (): void {
					require get_theme_file_path( 'partes/tabla-de-tallas.php' );
				},
			);
		}
		return $pestanas;
	}
);

/*
 * La traducción es_CL de "%s in stock" es "%s disponibles", también con una sola unidad: la ficha
 * decía "1 disponibles".
 */
add_filter(
	'woocommerce_get_availability_text',
	static function ( string $texto, WC_Product $producto ): string {
		return 1 === $producto->get_stock_quantity() ? str_replace( '1 disponibles', '1 disponible', $texto ) : $texto;
	},
	10,
	2
);

/*
 * El despacho Starken cuesta $0 en la tienda porque el envío se le paga a Starken al recibir
 * (SPEC-tienda.md, D4). El aviso va como plazo de entrega de la tarifa: el pago por bloques
 * muestra eso al lado de una tarifa de $0, y la descripción no. Es la única tarifa fija de la tienda.
 */
add_filter(
	'woocommerce_package_rates',
	static function ( array $tarifas ): array {
		foreach ( $tarifas as $tarifa ) {
			if ( 'flat_rate' === $tarifa->get_method_id() ) {
				$tarifa->set_delivery_time( 'El envío lo pagas al recibir, directo a Starken.' );
			}
		}
		return $tarifas;
	}
);

/*
 * El pago por bloques escribe "Gratis" ("Free", y "free" en el retiro) en todo envío de $0. En el
 * despacho por pagar diría lo contrario de lo que pasa, así que dice "$0". Es una traducción de su
 * JavaScript, que no pasa por los filtros de PHP.
 */
add_action(
	'wp_enqueue_scripts',
	static function (): void {
		wp_add_inline_script(
			'wp-hooks',
			'wp.hooks.addFilter( "i18n.gettext_woocommerce", "fedal-tienda/sin-gratis", ( traduccion, texto ) => ( "free" === texto.toLowerCase() ? "$0" : traduccion ) );'
		);
	}
);

/*
 * Al volver de Webpay sin pagar, el plugin de Transbank deja ?transbank_status=N en la dirección y su
 * JavaScript escribe el aviso con textos fijos, sin traducción. Los de anulación hablan de "orden" y
 * de usted ("reintente el pago", "contacte al comercio"); aquí se cambian por unos en tuteo, después
 * de que el plugin pone el suyo. El de rechazo (8) ya está bien y no se toca.
 */
add_action(
	'wp_enqueue_scripts',
	static function (): void {
		if ( ! wp_script_is( 'tbk-front-notice-handler', 'enqueued' ) ) {
			return;
		}
		wp_add_inline_script(
			'tbk-front-notice-handler',
			<<<'JS'
( () => {
	const textos = {
		9: 'Anulaste el pago en Webpay. No se hizo ningún cobro: puedes intentarlo de nuevo.',
		10: 'El pago se anuló porque el formulario de Webpay estuvo mucho rato sin uso. Puedes intentarlo de nuevo.',
		11: 'El pago se anuló por un error en el formulario de Webpay. Puedes intentarlo de nuevo.',
		12: 'No pudimos procesar el pago. Si vuelve a pasar, escríbenos a tienda@fedal.cl.',
	};
	const texto = textos[ new URLSearchParams( location.search ).get( 'transbank_status' ) ];
	if ( ! texto ) {
		return;
	}
	const avisos = wp.data.dispatch( 'core/notices' );
	wp.data.select( 'core/notices' ).getNotices( 'wc/checkout' )
		.filter( ( aviso ) => /reintente el pago|contacte al comercio/.test( aviso.content ) )
		.forEach( ( aviso ) => avisos.removeNotice( aviso.id, 'wc/checkout' ) );
	avisos.createErrorNotice( texto, { context: 'wc/checkout' } );
} )();
JS
		);
	},
	20
);

/*
 * Textos de WooCommerce que la traducción es_CL deja en inglés o traduce mal (T414 y T415):
 * - WooCommerce 11.3 corta el pago cuando otra petición cambió la sesión al mismo tiempo, y lo dice
 *   en inglés. Se vio al volver de un pago rechazado en Webpay.
 * - La línea del retiro en el pedido, en "Pedido recibido" y en los correos: es_CL dice "Colección
 *   de FEDAL Tennis Center:" (de "Collection from").
 * - Cuando el correo no está en la lista de un cupón (el de socios, T415), WooCommerce pide "ingresa
 *   una dirección de correo electrónico válida", y el correo sí es válido. Son dos textos, uno al
 *   aplicar el cupón y otro al pagar; los dos llevan el código con %s, que el nuestro no usa.
 */
add_filter(
	'gettext_woocommerce',
	static function ( string $traduccion, string $texto ): string {
		$en_chileno = array(
			'Your cart changed during checkout. Please review it and try again.' => 'Tu carro cambió mientras pagabas. Revísalo e inténtalo de nuevo.',
			'Collection from <strong>%s</strong>:' => 'Retiro en <strong>%s</strong>:',
			'Please enter a valid email at checkout to use coupon code "%s".' => 'Este cupón es solo para socios del club. Usa el correo con que estás inscrito en el club, o escríbenos a tienda@fedal.cl.',
			'Please enter a valid email to use coupon code "%s".' => 'Este cupón es solo para socios del club. Usa el correo con que estás inscrito en el club, o escríbenos a tienda@fedal.cl.',
		);
		return $en_chileno[ $texto ] ?? $traduccion;
	},
	10,
	2
);
