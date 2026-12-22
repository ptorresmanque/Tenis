import { BadRequestException } from '@nestjs/common';

import { entero } from '../catalogo-canchas/admin.dto';
import { type Franja, leerFranjas } from './restricciones';
import { leerTelefono } from '../comun/telefono';
import { exigirConsentimiento } from '../identidad/politica';
import { leerCorreo } from '../identidad/registro.dto';

/**
 * Cómo dice que va a pagar.
 *
 * No es un enum de Prisma porque no se guarda: decide qué exige el servidor en este
 * envío —una imagen adjunta o nada— y a dónde va la persona después. Lo que queda
 * escrito es el `estadoPago` de la inscripción y su `comprobanteRuta`.
 */
export type MedioPago = 'WEBPAY' | 'TRANSFERENCIA';

const MEDIOS: MedioPago[] = ['WEBPAY', 'TRANSFERENCIA'];

/** Lo que escribe quien se inscribe solo, ya validado y normalizado. */
export interface InscripcionPublica {
  nombre: string;
  apellido: string;
  telefono: string;
  procedencia: string;
  /** A dónde se le escriben la confirmación, el pago, el cuadro y sus partidos. */
  email: string;
  categoriaJuegoId: number;
  /**
   * Cómo va a pagar, o nada si el cuadro es gratis.
   *
   * **Se lee acá pero se exige en el servicio**, que es el único que sabe cuánto cobra
   * ese cuadro. Un DTO que lo exigiera siempre rechazaría el torneo de aniversario que
   * el club regala.
   */
  medioPago: MedioPago | null;
  /** Cuándo **no** puede jugar. Vacío es válido: no todos tienen restricciones. */
  restricciones: Franja[];
}

/**
 * Lee el formulario público de inscripción.
 *
 * **Todo lo que llega acá es dato hostil hasta que se valide.** Es un endpoint sin
 * sesión: lo llena un desconocido, y la validación del navegador es una cortesía para
 * quien usa un navegador. Lo que no se compruebe en este archivo no se comprueba.
 *
 * Lo que **no** está acá y es deliberado: el estado del torneo, su fecha de cierre y si
 * la categoría es una de las que corre. Esos tres se leen de la base y nunca del
 * cuerpo, en `InscripcionesATorneo`; un lector de DTO que los aceptara del cliente
 * sería el agujero, no la defensa.
 */
export function leerInscripcionPublica(cuerpo: unknown): InscripcionPublica {
  const datos = (cuerpo ?? {}) as Record<string, unknown>;
  exigirLaCasilla(datos);

  // El mensaje dice qué se espera y no solo que está mal: quien se equivoca acá es
  // alguien que quiere jugar el torneo, no un atacante.
  const telefono = leerTelefono(datos.telefono, { obligatorio: true });

  return {
    nombre: exigir(datos.nombre, 'nombre', 80),
    apellido: exigir(datos.apellido, 'apellido', 80),
    telefono,
    procedencia: exigir(datos.procedencia, 'club o lugar de dónde vienes', 120),
    // El mismo lector del registro: recortado, en minúsculas y con forma de correo.
    email: leerCorreo(datos),
    categoriaJuegoId: entero(numero(datos.categoriaJuegoId), 'La categoría', 1),
    medioPago: leerMedioPago(datos.medioPago),
    restricciones: leerFranjas(comoLista(datos.restricciones)),
  };
}

/**
 * Lo que manda el socio que se inscribe sin el formulario (T129): la categoría, el pago
 * y cuándo no puede jugar. Nada más se lee del cuerpo: el jugador y el correo salen de
 * su sesión.
 */
export type InscripcionDeSocio = Pick<
  InscripcionPublica,
  'categoriaJuegoId' | 'medioPago' | 'restricciones'
>;

/** Lee el envío del socio, con las mismas reglas que el formulario público. */
export function leerInscripcionDeSocio(cuerpo: unknown): InscripcionDeSocio {
  const datos = (cuerpo ?? {}) as Record<string, unknown>;
  exigirLaCasilla(datos);

  return {
    categoriaJuegoId: entero(numero(datos.categoriaJuegoId), 'La categoría', 1),
    medioPago: leerMedioPago(datos.medioPago),
    restricciones: leerFranjas(comoLista(datos.restricciones)),
  };
}

/**
 * La casilla del consentimiento (T429). **Se exige siempre, también a quien ya aceptó la
 * política con su cuenta**: acá se publican su nombre, sus resultados y sus fotos.
 *
 * Con el comprobante adjunto, la casilla marcada llega como el texto `"true"` (ver `numero`).
 */
function exigirLaCasilla(datos: Record<string, unknown>): void {
  exigirConsentimiento({
    ...datos,
    aceptaPolitica:
      datos.aceptaPolitica === 'true' ? true : datos.aceptaPolitica,
  });
}

/**
 * El formulario llega en dos formas y esta función es la costura.
 *
 * Cuando trae el comprobante adjunto viaja como `multipart/form-data`, y ahí **todo
 * campo es texto**: el `7` del selector de categoría llega como `"7"` y las franjas
 * como una cadena JSON. Sin esto, elegir transferencia rechazaría la categoría por no
 * ser un número, que es un mensaje que no le dice nada a quien se está inscribiendo.
 */
function numero(valor: unknown): unknown {
  return typeof valor === 'string' && valor.trim() !== ''
    ? Number(valor)
    : valor;
}

/** Igual que `numero`, para la lista de franjas. Un JSON ilegible es una lista vacía. */
function comoLista(valor: unknown): unknown {
  if (typeof valor !== 'string') return valor;

  try {
    return JSON.parse(valor);
  } catch {
    throw new BadRequestException(
      'No se entendieron los horarios en que no puedes jugar.',
    );
  }
}

/** Nada es válido —el cuadro puede ser gratis—; un valor inventado no. */
function leerMedioPago(valor: unknown): MedioPago | null {
  if (valor === undefined || valor === null || valor === '') return null;

  if (!MEDIOS.includes(valor as MedioPago)) {
    throw new BadRequestException(
      'Elige cómo vas a pagar: con Webpay o transfiriendo.',
    );
  }

  return valor as MedioPago;
}

/**
 * Texto obligatorio, recortado y con un mínimo de dos caracteres.
 *
 * El mínimo importa: sin él, un espacio o una letra suelta pasan como nombre y el club
 * termina con una lista de inscritos que no puede leer ni llamar.
 */
function exigir(valor: unknown, campo: string, largo: number): string {
  const limpio = typeof valor === 'string' ? valor.trim().slice(0, largo) : '';

  if (limpio.length < 2) {
    throw new BadRequestException(`Falta tu ${campo}.`);
  }

  return limpio;
}
