import { BadRequestException, ConflictException } from '@nestjs/common';

import { OrigenConsentimiento, Prisma } from '../generated/prisma/client';

/**
 * La versión vigente de la política de privacidad (`SPEC-consentimiento-y-carga.md`).
 *
 * La página muestra la suya, en `apps/web/src/app/club/privacidad.ts`, y una prueba falla
 * si no coinciden. **Subirla vuelve a pedir la aceptación a todas las cuentas:** por una
 * coma no se sube.
 */
export const VERSION_POLITICA = '1.5';

const DE_LA_CUENTA =
  'Soy mayor de 18 años y acepto la política de privacidad del club.';

/**
 * Las palabras de cada casilla, que quedan guardadas con la aceptación. Las pone el
 * servidor y no el navegador: si no, cada uno podría dejar escrito que aceptó otra cosa.
 */
export const TEXTOS_DE_CONSENTIMIENTO: Record<OrigenConsentimiento, string> = {
  REGISTRO: DE_LA_CUENTA,
  GOOGLE: DE_LA_CUENTA,
  CUENTA: DE_LA_CUENTA,
  RESERVA:
    'Acepto que el club use mis datos para gestionar esta reserva, según su política de privacidad.',
  TORNEO:
    'Acepto la política de privacidad y que se publiquen el nombre, los resultados, las fotos y las transmisiones de los partidos. Si inscribo a un menor de edad, soy su madre, padre o tutor.',
  CONTACTO:
    'Acepto que el club use mis datos para responderme, según su política de privacidad.',
};

/**
 * La casilla marcada y con la versión vigente, o un error.
 *
 * La versión se mira primero: una pestaña abierta antes del despliegue no manda ninguna, y
 * pedirle que marque una casilla que no tiene en pantalla la dejaría sin salida. A esa se le
 * responde 400 y no 409, porque el registro de antes solo muestra el mensaje de los 400.
 */
export function exigirConsentimiento(cuerpo: unknown): void {
  const datos = (cuerpo ?? {}) as Record<string, unknown>;

  if (datos.versionPolitica !== VERSION_POLITICA) {
    const respuesta = {
      motivo: 'POLITICA_CAMBIO',
      message:
        'La política de privacidad cambió. Recarga la página y léela de nuevo.',
    };
    throw datos.versionPolitica === undefined
      ? new BadRequestException(respuesta)
      : new ConflictException(respuesta);
  }

  if (datos.aceptaPolitica !== true) {
    throw new BadRequestException('Para seguir, marca la casilla.');
  }
}

/** Los que valen por la cuenta entera: su casilla dice que es mayor de 18 y acepta la política. */
const DE_CUENTA: OrigenConsentimiento[] = ['REGISTRO', 'GOOGLE', 'CUENTA'];

/** Si la cuenta aceptó la versión vigente. Haber aceptado un contacto o una reserva no basta. */
export async function aceptoLaPolitica(
  db: Prisma.TransactionClient,
  usuarioId: number,
): Promise<boolean> {
  const fila = await db.consentimiento.findFirst({
    where: {
      usuarioId,
      versionPolitica: VERSION_POLITICA,
      origen: { in: DE_CUENTA },
    },
    select: { id: true },
  });

  return fila !== null;
}

/** Una aceptación por anotar: de una cuenta, o de alguien sin cuenta. */
export interface AceptacionNueva {
  usuarioId?: number;
}

/**
 * Para los formularios que se abren también sin cuenta. Exige la casilla y devuelve la
 * aceptación por anotar, o null si la cuenta ya aceptó la versión vigente: a ella no se le
 * pregunta de nuevo, y tampoco se anota una aceptación que no dio.
 *
 * @param cuerpo El pedido tal como llegó, de donde sale la casilla.
 */
export async function pedirConsentimiento(
  db: Prisma.TransactionClient,
  cuerpo: unknown,
  yo: { id: number } | null,
): Promise<AceptacionNueva | null> {
  if (yo && (await aceptoLaPolitica(db, yo.id))) return null;

  exigirConsentimiento(cuerpo);

  return { usuarioId: yo?.id };
}

/** Deja la aceptación en la transacción de quien llama: una no puede quedar sin la otra. */
export async function registrarConsentimiento(
  tx: Prisma.TransactionClient,
  datos: {
    origen: OrigenConsentimiento;
    usuarioId?: number;
    /** La reserva, la inscripción o la consulta. */
    referenciaId?: number;
  },
): Promise<void> {
  await tx.consentimiento.create({
    data: {
      ...datos,
      versionPolitica: VERSION_POLITICA,
      texto: TEXTOS_DE_CONSENTIMIENTO[datos.origen],
    },
  });
}

/**
 * Olvida lo aceptado con la cuenta cuando pasa a manos de quien probó que el correo es suyo:
 * la casilla la marcó otra persona, y a la dueña hay que preguntarle. Lo de una reserva o un
 * torneo se queda, porque respalda lo que se hizo en ese momento.
 */
export async function olvidarAceptacionDeLaCuenta(
  tx: Prisma.TransactionClient,
  usuarioId: number,
): Promise<void> {
  await tx.consentimiento.deleteMany({
    where: { usuarioId, origen: { in: DE_CUENTA } },
  });
}

/**
 * Lo aceptado al inscribirse se guarda mientras exista la inscripción. Va en la transacción que
 * las borra, porque `referenciaId` no tiene clave foránea que lo haga sola.
 */
export async function borrarAceptacionDeInscripciones(
  tx: Prisma.TransactionClient,
  inscripciones: number[],
): Promise<void> {
  await tx.consentimiento.deleteMany({
    where: { origen: 'TORNEO', referenciaId: { in: inscripciones } },
  });
}

/**
 * La cuenta que ya existía acepta la versión vigente (T426). Con un doble clic, o con dos
 * pestañas, queda una sola fila: la segunda espera a la primera y ve que ya está.
 */
export async function aceptarConLaCuenta(
  tx: Prisma.TransactionClient,
  usuarioId: number,
): Promise<void> {
  // SQL crudo porque Prisma no expone `FOR UPDATE`; el id viaja parametrizado.
  await tx.$queryRaw`SELECT id FROM usuario WHERE id = ${usuarioId} FOR UPDATE`;
  if (await aceptoLaPolitica(tx, usuarioId)) return;

  await registrarConsentimiento(tx, { origen: 'CUENTA', usuarioId });
}
