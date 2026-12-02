<?php
/**
 * Semilla de la tienda local de Playground (T412). La corre blueprint.json al arrancar.
 *
 * En tienda.fedal.cl el catálogo se arma desde wp-admin (GUIA-TECNICA.txt, sección 9). Esto existe
 * solo para que las pruebas locales vean lo mismo que allá: si cambia una cosa, cambia la otra.
 *
 * @package fedal-tienda
 */

require '/wordpress/wp-load.php';

$categorias = array();
foreach ( array( 'Zapatillas', 'Raquetas', 'Ropa', 'Pelotas', 'Cuerdas', 'Accesorios' ) as $nombre ) {
	$categorias[ $nombre ] = wp_insert_term( $nombre, 'product_cat' )['term_id'];
}

// Atributos globales. La talla de zapatilla va en CL (usuario, 2026-12-01). El grip, con el número
// de la raqueta y su medida en pulgadas.
$atributos = array(
	'talla' => array( 'Talla', array( '39', '40', '41', '42' ) ),
	'color' => array( 'Color', array( 'Negro', 'Blanco', 'Azul' ) ),
	'grip'  => array( 'Grip', array( 'L0 (4")', 'L1 (4 1/8")', 'L2 (4 1/4")', 'L3 (4 3/8")', 'L4 (4 1/2")', 'L5 (4 5/8")' ) ),
);
foreach ( $atributos as $slug => $atributo ) {
	wc_create_attribute(
		array(
			'name'     => $atributo[0],
			'slug'     => $slug,
			'order_by' => 'menu_order',
		)
	);
	// La taxonomía pa_* recién existe en la próxima carga de WordPress; aquí hace falta ya.
	register_taxonomy( 'pa_' . $slug, 'product' );
	foreach ( $atributo[1] as $valor ) {
		wp_insert_term( $valor, 'pa_' . $slug );
	}
}

// El producto simple que ya creó el blueprint va a Pelotas, con control de stock: la prueba de Webpay
// (T414) mira que el stock baje con la compra aprobada y no con las otras. 99 y no 12 como en
// tienda.fedal.cl porque cada anulada deja un pedido pendiente que aparta una unidad por 60 minutos,
// y con 12 la prueba se queda sin stock a la quinta corrida.
$pelotas = get_page_by_path( 'tubo-de-pelotas-de-prueba', OBJECT, 'product' );
wp_set_object_terms( $pelotas->ID, array( $categorias['Pelotas'] ), 'product_cat' );
$tubo = wc_get_product( $pelotas->ID );
$tubo->set_manage_stock( true );
$tubo->set_stock_quantity( 99 );
$tubo->set_backorders( 'no' );
$tubo->set_short_description( 'Producto de prueba: no se vende. Se borra antes de abrir la tienda.' );
$tubo->save();

// La zapatilla, con una variante por talla y stock propio. La 41 queda sin stock: sirve para
// probar que no se puede comprar (la venta por encargo está apagada, usuario, 2026-12-01).
$tallas = array(
	'39' => 3,
	'40' => 1,
	'41' => 0,
	'42' => 5,
);

$talla = new WC_Product_Attribute();
$talla->set_id( wc_attribute_taxonomy_id_by_name( 'talla' ) );
$talla->set_name( 'pa_talla' );
$talla->set_options( array_map( static fn ( $valor ) => get_term_by( 'name', (string) $valor, 'pa_talla' )->term_id, array_keys( $tallas ) ) );
$talla->set_visible( true );
$talla->set_variation( true );

$zapatilla = new WC_Product_Variable();
$zapatilla->set_name( 'Zapatilla de tenis de prueba' );
$zapatilla->set_status( 'publish' );
$zapatilla->set_category_ids( array( $categorias['Zapatillas'] ) );
$zapatilla->set_attributes( array( $talla ) );
$zapatilla->set_short_description( 'Producto de prueba: no se vende. Se borra antes de abrir la tienda.' );
$id = $zapatilla->save();

foreach ( $tallas as $valor => $stock ) {
	$variante = new WC_Product_Variation();
	$variante->set_parent_id( $id );
	$variante->set_attributes( array( 'pa_talla' => get_term_by( 'name', (string) $valor, 'pa_talla' )->slug ) );
	$variante->set_regular_price( '64990' );
	$variante->set_manage_stock( true );
	$variante->set_stock_quantity( $stock );
	$variante->set_backorders( 'no' );
	$variante->save();
}
WC_Product_Variable::sync( $id );

// Entregas (T413). En tienda.fedal.cl se arman en WooCommerce › Ajustes › Envío (GUIA-TECNICA.txt,
// sección 10). El despacho Starken cuesta $0 porque el envío se le paga a Starken al recibir.
$chile = new WC_Shipping_Zone();
$chile->set_zone_name( 'Chile' );
$chile->add_location( 'CL', 'country' );
$chile->save();
$despacho = $chile->add_shipping_method( 'flat_rate' );
update_option(
	"woocommerce_flat_rate_{$despacho}_settings",
	array(
		'title'      => 'Despacho Starken por pagar',
		'tax_status' => 'none',
		'cost'       => '0',
	)
);

// El retiro es el "Retiro local" del pago por bloques: con él no se pide dirección de envío.
update_option(
	'woocommerce_pickup_location_settings',
	array(
		'enabled'    => 'yes',
		'title'      => 'Retiro en el club',
		'tax_status' => 'none',
		'cost'       => '',
	)
);
update_option(
	'pickup_location_pickup_locations',
	array(
		array(
			'name'    => 'FEDAL Tennis Center',
			'address' => array(
				'address_1' => 'Lircay lt 42',
				'city'      => 'Temuco',
				'state'     => 'CL-AR',
				'postcode'  => '',
				'country'   => 'CL',
			),
			'details' => 'Horario de retiro: lunes a viernes de 9:00 a 22:00; sábado y domingo de 9:00 a 20:00.',
			'enabled' => true,
		),
	)
);

// WooCommerce guarda en caché cuántos métodos de envío hay. Agregar el despacho a la zona la renueva,
// pero guardar los ajustes del retiro con update_option no: si algo la calculó antes de esta semilla,
// el pago cree que no hay métodos y esconde "Enviar / Retiro en el club" (pasó al sumar Loginizer, T417).
WC_Cache_Helper::get_transient_version( 'shipping', true );

// Cupones (T415). El de socio: 15 %, solo con un correo de la lista (en tienda.fedal.cl la lista la
// mantiene la administración). Uno abierto de prueba, del 10 %. Ninguno es de "uso individual", así
// que se suman: cada porcentaje sobre el precio (usuario, 2026-12-01).
$socios = new WC_Coupon();
$socios->set_code( 'socios15' );
$socios->set_discount_type( 'percent' );
$socios->set_amount( 15 );
$socios->set_email_restrictions( array( 'socia@ejemplo.cl' ) );
$socios->save();

$abierto = new WC_Coupon();
$abierto->set_code( 'prueba10' );
$abierto->set_discount_type( 'percent' );
$abierto->set_amount( 10 );
$abierto->save();
