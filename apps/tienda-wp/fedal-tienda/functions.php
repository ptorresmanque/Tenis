<?php
/**
 * Tienda FEDAL Tennis Center: lo que theme.json y las plantillas no alcanzan.
 *
 * @package fedal-tienda
 */

defined( 'ABSPATH' ) || exit;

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
 * US y el largo del pie en centímetros (usuario, 2026-12-01). Va como una pestaña más de la
 * ficha, solo en la categoría Zapatillas. La tabla vive en el tema (partes/tabla-de-tallas.php)
 * y no en cada producto, para que sea una sola y no se desordene al cargar productos.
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
 * muestra eso al lado de una tarifa de $0, y la descripción no. Solo en las tarifas fijas de $0,
 * para que una tarifa con costo no diga que se paga al recibir. Sin tipo en $tarifas: otro plugin
 * de envíos puede devolver false, y WooCommerce lo tolera.
 */
add_filter(
	'woocommerce_package_rates',
	static function ( $tarifas ) {
		if ( ! is_array( $tarifas ) ) {
			return $tarifas;
		}
		foreach ( $tarifas as $tarifa ) {
			if ( 'flat_rate' === $tarifa->get_method_id() && 0.0 === (float) $tarifa->get_cost() ) {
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
			'wp.hooks.addFilter( "i18n.gettext_woocommerce", "fedal-tienda/sin-gratis", ( traduccion, texto ) => ( "Free" === texto || "free" === texto ? "$0" : traduccion ) );'
		);
	}
);

/*
 * Al volver de Webpay sin pagar, el plugin de Transbank deja ?transbank_status=N en la dirección y su
 * JavaScript escribe el aviso con textos fijos, sin traducción: hablan de "orden", de usted
 * ("reintente el pago", "contacte al comercio") o en pasiva. Aquí se cambian por unos en tuteo,
 * después de que el plugin pone el suyo (el plugin se encola con prioridad 10 y solo en el pago).
 * Si el plugin cambia sus textos y no se encuentra el suyo, se deja el del plugin: mejor un aviso
 * que dos. El 12 sale de cualquier excepción al volver, incluso después de que Transbank confirmó
 * el pago, así que no invita a reintentar sin revisar antes.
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
		8: 'No se autorizó el pago y no se hizo ningún cobro. Puedes intentarlo de nuevo o pagar con otra tarjeta.',
		9: 'Anulaste el pago en Webpay. No se hizo ningún cobro: puedes intentarlo de nuevo.',
		10: 'El pago se anuló porque pasó mucho rato sin completarlo en Webpay. No se hizo ningún cobro: puedes intentarlo de nuevo.',
		11: 'El pago se anuló por un error en Webpay. Puedes intentarlo de nuevo.',
		12: 'No pudimos confirmar el pago. Antes de intentarlo de nuevo, escríbenos a tienda@fedal.cl para revisar si se hizo algún cobro.',
	};
	const estado = new URLSearchParams( location.search ).get( 'transbank_status' );
	if ( ! window.wc?.blocksCheckout || ! Object.hasOwn( textos, estado ) ) {
		return;
	}
	const avisos = wp.data.dispatch( 'core/notices' );
	const delPlugin = wp.data.select( 'core/notices' ).getNotices( 'wc/checkout' )
		.filter( ( aviso ) => /no pudo ser autorizada|reintente el pago|contacte al comercio/.test( aviso.content ) );
	if ( ! delPlugin.length ) {
		return;
	}
	delPlugin.forEach( ( aviso ) => avisos.removeNotice( aviso.id, 'wc/checkout' ) );
	avisos.createErrorNotice( textos[ estado ], { context: 'wc/checkout' } );
} )();
JS
		);
	},
	20
);

/*
 * Textos de WooCommerce que la traducción es_CL deja en inglés o traduce mal (T414 y T415):
 * - WooCommerce 11.3 corta el pago cuando otra petición cambió la sesión al mismo tiempo, y lo dice
 *   en inglés. Se vio al volver de un pago rechazado en Webpay. "Carrito", como el resto de es_CL.
 * - La línea del retiro en el pedido, en "Pedido recibido" y en los correos: es_CL dice "Colección
 *   de FEDAL Tennis Center:" (de "Collection from").
 * - Cuando el correo no está en la lista de un cupón (el de socios, T415), WooCommerce pide "ingresa
 *   una dirección de correo electrónico válida", y el correo sí es válido. Son dos textos, uno al
 *   aplicar el cupón y otro al pagar; los dos llevan el código con %s, que el nuestro no usa. El
 *   aviso no dice qué correo sirve: vale para cualquier cupón con lista de correos.
 * El arreglo es static porque el filtro corre con cada texto de WooCommerce de cada página.
 */
add_filter(
	'gettext_woocommerce',
	static function ( $traduccion, $texto ) {
		static $en_chileno = array(
			'Your cart changed during checkout. Please review it and try again.' => 'Tu carrito cambió mientras pagabas. Revísalo e inténtalo de nuevo.',
			'Collection from <strong>%s</strong>:' => 'Retiro en <strong>%s</strong>:',
			'Please enter a valid email at checkout to use coupon code "%s".' => 'Este cupón no está habilitado para tu correo. Si eres socio del club y no te funciona, escríbenos a tienda@fedal.cl.',
			'Please enter a valid email to use coupon code "%s".' => 'Este cupón no está habilitado para tu correo. Si eres socio del club y no te funciona, escríbenos a tienda@fedal.cl.',
		);
		return $en_chileno[ $texto ] ?? $traduccion;
	},
	10,
	2
);

/*
 * /wp-json/wp/v2/users le mostraba a cualquiera el nombre con que se entra al panel (T417). Quien
 * puede ver la lista de usuarios en el panel la sigue viendo por la API, que usa el editor de bloques.
 */
add_filter(
	'rest_endpoints',
	static function ( $rutas ) {
		if ( is_array( $rutas ) && ! current_user_can( 'list_users' ) ) {
			unset( $rutas['/wp/v2/users'], $rutas['/wp/v2/users/(?P<id>[\d]+)'] );
		}
		return $rutas;
	}
);

/*
 * El sitemap de usuarios y el author_url de oEmbed llevaban a /author/<nombre con que se entra al
 * panel>/, y author_name lo trae tal cual si no se cambió el nombre visible (T417). La tienda no
 * publica por autor: se sacan los tres.
 */
add_filter(
	'wp_sitemaps_add_provider',
	static fn ( $proveedor, $nombre ) => 'users' === $nombre ? false : $proveedor,
	10,
	2
);
add_filter(
	'oembed_response_data',
	static function ( $datos ) {
		unset( $datos['author_name'], $datos['author_url'] );
		return $datos;
	}
);

/*
 * Sin archivo de autor para el público (T417): ?author=1 redirigía a /author/<nombre con que se
 * entra al panel>/, y ?author_name= daba 200 o 404 según existiera. Se corta aquí y no en el
 * .htaccess porque PHP también lee ?%61uthor=1, ?+author=1 y author=1 en un POST. El panel sí
 * filtra sus listas por autor, y la API lee la variable por su cuenta.
 */
add_filter(
	'request',
	static function ( $variables ) {
		if ( ! is_admin() && ( isset( $variables['author'] ) || isset( $variables['author_name'] ) ) ) {
			unset( $variables['author'], $variables['author_name'] );
			$variables['error'] = '404';
		}
		return $variables;
	}
);

// El dc:creator de los feeds es el nombre visible del usuario, que de partida es el de entrar al panel.
add_filter( 'the_author', static fn ( $autor ) => is_feed() ? get_bloginfo( 'name' ) : $autor );

// El aviso de bloqueo de Loginizer en es_CL dice "Has superado al máximo de intentos". También lo ve
// un cliente que se equivoca de clave en Mi cuenta. Loginizer le suma " 15 minuto(s)".
add_filter(
	'gettext_loginizer',
	static fn ( $traduccion, $texto ) => 'You have exceeded maximum login retries<br /> Please try after' === $texto
		? 'Superaste el máximo de intentos de acceso.<br /> Vuelve a intentarlo en'
		: $traduccion,
	10,
	2
);
