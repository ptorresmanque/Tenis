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
