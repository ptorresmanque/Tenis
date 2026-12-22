import { Prisma } from '../generated/prisma/client';

/** Prisma reporta toda violación de constraint único con este código. */
const CODIGO_UNICIDAD = 'P2002';

/**
 * Distingue "alguien se te adelantó" de cualquier otra falla de base de datos.
 *
 * Es la diferencia entre decirle al usuario "ese bloque lo tomaron recién,
 * elige otro" y devolverle un 500. Todo el módulo de reservas se apoya acá.
 */
export function esViolacionDeUnicidad(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === CODIGO_UNICIDAD
  );
}

/** "Write conflict or deadlock": la base abortó la transacción y pide repetirla. */
const CODIGO_CONFLICTO = 'P2034';

/**
 * Medido en T76 con ocho canchas disputadas a la vez: 640 escrituras pidieron 183
 * reintentos en total y ninguna agotó los cinco.
 */
const INTENTOS_ANTE_DEADLOCK = 5;

/** Lo que el driver dijo de un error de la base. */
function delDriver(
  error: Prisma.PrismaClientKnownRequestError,
): { kind?: unknown; code?: unknown; cause?: unknown } | undefined {
  return (
    error.meta?.driverAdapterError as
      | { cause?: { kind?: unknown; code?: unknown; cause?: unknown } }
      | undefined
  )?.cause;
}

/** En una sentencia a mano, Prisma no usa su código: el deadlock queda en lo del driver. */
function esDeadlock(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === CODIGO_CONFLICTO ||
      delDriver(error)?.kind === 'TransactionWriteConflict')
  );
}

/**
 * Repite el trabajo si la base lo abortó por un deadlock. Cualquier otro error pasa.
 *
 * Existe por el único `WITHOUT OVERLAPS` de `reserva` (T76): para saber si un rango se
 * cruza con otro, MariaDB bloquea un tramo del índice, y dos escrituras simultáneas
 * —aunque sean de canchas distintas— pueden quedar esperándose una a la otra. Bajo
 * carga le pasó a un tercio de los intentos. El deadlock no deja nada escrito, así que
 * repetir es seguro; y la segunda vez el intento termina bien o choca de verdad con un
 * duplicado, que es la respuesta que corresponde.
 *
 * **El trabajo tiene que ser la transacción entera**, no una consulta suelta dentro de
 * ella: MariaDB revierte la transacción completa, y repetir solo el último paso sobre
 * una transacción abortada no tiene sentido.
 */
export async function reintentarSiHayDeadlock<T>(
  trabajo: () => Promise<T>,
): Promise<T> {
  for (let intento = 1; ; intento++) {
    try {
      return await trabajo();
    } catch (error) {
      if (!esDeadlock(error) || intento >= INTENTOS_ANTE_DEADLOCK) throw error;

      // Unos milisegundos al azar: los dos que chocaron reintentarían a la vez y
      // volverían a chocar.
      await new Promise((listo) => setTimeout(listo, Math.random() * 20));
    }
  }
}

/** El driver esperó 10 segundos y no consiguió una conexión. */
const SIN_CONEXION = 45028;

/** La base se cansó de esperar un candado que tiene otra transacción. */
const CANDADO_OCUPADO = 1205;

/** La transacción no alcanzó a empezar, o empezó y se pasó de su plazo. */
const CODIGO_PLAZO = 'P2028';

/**
 * Si la base no respondió a tiempo, por lo que sea: saturada, apagada o con la transacción
 * esperando a otra. Más amplio que `esSaturacion`: es para insistir con algo que se puede
 * repetir sin riesgo (T437), no para explicárselo a la persona.
 */
export function noRespondioATiempo(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;

  const codigo = delDriver(error)?.code;

  return (
    error.code === CODIGO_PLAZO ||
    codigo === SIN_CONEXION ||
    codigo === CANDADO_OCUPADO
  );
}

/**
 * Si la base no alcanzó a atender porque todas las conexiones estaban ocupadas (T433).
 *
 * Son dos esperas distintas: Prisma espera 2 segundos para empezar una transacción, y el
 * driver, 10 para cualquier sentencia. En las dos **no se ejecutó nada**: es lo que permite
 * decirle a la persona que su reserva no quedó hecha.
 *
 * El primer caso se reconoce por el texto porque `P2028` es también el código de una
 * transacción que sí empezó y se pasó de su plazo. Hay una prueba contra la base de verdad:
 * si Prisma cambia la frase, falla ahí.
 *
 * El segundo trae una causa cuando el driver no pudo abrir ninguna conexión: la base está
 * apagada o no acepta la clave. Eso no es saturación, y tiene que verse como la falla que es.
 */
export function esSaturacion(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;

  if (error.code === CODIGO_PLAZO) {
    return error.message.includes('Unable to start a transaction');
  }

  const causa = delDriver(error);

  return causa?.code === SIN_CONEXION && causa.cause === undefined;
}
