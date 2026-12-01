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
