<?php
/**
 * La tabla de equivalencias de tallas de zapatillas: la pestaña "Tabla de tallas" de la ficha
 * (functions.php).
 *
 * Fuente: las guías oficiales de nike.cl, leídas el 2026-12-01:
 *   https://www.nike.cl/size-guide/calzado-hombre
 *   https://www.nike.cl/size-guide/calzado-mujer
 * Se eligió como referencia general porque es la más amplia y coincide fila por fila con las de
 * Wilson y New Balance Chile. Asics se separa en las tallas altas; Head y Joma llaman "Nacional" a
 * otra escala; Babolat y Adidas venden por talla US. Los números van tal como los publica Nike,
 * también el 24 cm repetido de hombre (CL 37,5 y 38).
 *
 * @package fedal-tienda
 */

defined( 'ABSPATH' ) || exit;

$tablas = array(
	'Hombre' => array(
		array( '36', '4', '22,5' ),
		array( '36,5', '4,5', '23' ),
		array( '37', '5', '23,5' ),
		array( '37,5', '5,5', '24' ),
		array( '38', '6', '24' ),
		array( '38,5', '6,5', '24,5' ),
		array( '39', '7', '25' ),
		array( '39,5', '7,5', '25,5' ),
		array( '40', '8', '26' ),
		array( '40,5', '8,5', '26,5' ),
		array( '41', '9', '27' ),
		array( '41,5', '9,5', '27,5' ),
		array( '42', '10', '28' ),
		array( '42,5', '10,5', '28,5' ),
		array( '43', '11', '29' ),
		array( '43,5', '11,5', '29,5' ),
		array( '44', '12', '30' ),
		array( '44,5', '12,5', '30,5' ),
		array( '45', '13', '31' ),
		array( '45,5', '13,5', '31,5' ),
		array( '46', '14', '32' ),
		array( '46,5', '14,5', '32,5' ),
	),
	'Mujer'  => array(
		array( '35,5', '5,5', '22,5' ),
		array( '36', '6', '23' ),
		array( '36,5', '6,5', '23,5' ),
		array( '37', '7', '24' ),
		array( '37,5', '7,5', '24,5' ),
		array( '38', '8', '25' ),
		array( '38,5', '8,5', '25,5' ),
		array( '39', '9', '26' ),
		array( '39,5', '9,5', '26,5' ),
		array( '40', '10', '27' ),
		array( '40,5', '10,5', '27,5' ),
		array( '41', '11', '28' ),
		array( '41,5', '11,5', '28,5' ),
		array( '42', '12', '29' ),
		array( '42,5', '12,5', '29,5' ),
		array( '43', '13', '30' ),
		array( '43,5', '13,5', '30,5' ),
		array( '44', '14', '31' ),
		array( '44,5', '14,5', '31,5' ),
		array( '45', '15', '32' ),
		array( '45,5', '15,5', '32,5' ),
		array( '46', '16', '33' ),
	),
);
?>
<h2>Tabla de tallas</h2>
<p>Las zapatillas están en talla chilena (CL). La tabla es referencial: según la marca y el modelo, la talla puede variar medio número. Si tienes dudas, mide el largo de tu pie en centímetros y búscalo en la tabla, o escríbenos a <a href="mailto:tienda@fedal.cl">tienda@fedal.cl</a>.</p>
<?php foreach ( $tablas as $publico => $filas ) : ?>
<table class="fedal-tabla-de-tallas">
	<caption><?php echo esc_html( $publico ); ?></caption>
	<thead>
		<tr><th scope="col">CL</th><th scope="col">US</th><th scope="col">Largo del pie (cm)</th></tr>
	</thead>
	<tbody>
		<?php foreach ( $filas as $fila ) : ?>
		<tr><th scope="row"><?php echo esc_html( $fila[0] ); ?></th><td><?php echo esc_html( $fila[1] ); ?></td><td><?php echo esc_html( $fila[2] ); ?></td></tr>
		<?php endforeach; ?>
	</tbody>
</table>
<?php endforeach; ?>
<p><small>Fuente: guías de tallas de Nike Chile (nike.cl), diciembre de 2026.</small></p>
