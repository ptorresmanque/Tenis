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
