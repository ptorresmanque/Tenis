import { Logger } from '@nestjs/common';

import { web } from '../comun/urls';
import { EstadoTransaccion } from '../generated/prisma/client';

/** Cuánto espera la persona mirando una pantalla en blanco al volver de Webpay (PR3). */
export const PLAZO_DEL_RETORNO_MS = 8_000;

const log = new Logger('Pagos');

/** Un pago que ya no se va a registrar solo, y que la persona lee en `/pagos/estado`. */
export type FinalDelPago = 'EN_REVISION' | 'VENCIDO';

/**
 * Si el pago terminó mal, cómo (T445). `null` si lo cuenta la pantalla de siempre: aprobado,
 * rechazado o devuelto.
 *
 * **La usan los retornos y `GET /pagos/estado`.** Si no dijeran lo mismo, la página volvería al
 * retorno y el retorno a la página, sin fin.
 */
export function finalDelPago(pago: {
  estado: EstadoTransaccion;
  requiereRevision: boolean;
}): FinalDelPago | null {
  const { estado, requiereRevision } = pago;
  const cobrado = estado === EstadoTransaccion.AUTORIZADA;
  const vencido = estado === EstadoTransaccion.EXPIRADA;

  if (requiereRevision && (cobrado || vencido)) return 'EN_REVISION';

  return vencido ? 'VENCIDO' : null;
}

/** A dónde lleva el retorno. Con un `final`, a su página y no a la `url`. */
export interface Vuelta {
  url: string;
  final?: FinalDelPago | null;
}

/**
 * A dónde mandar a quien vuelve de Webpay con un pago por registrar (T444).
 *
 * Si `resolver` termina a tiempo, a donde diga. **Si tarda o falla, a la página que
 * acompaña**: del otro lado hay alguien que quizás ya pagó, y un JSON de error lo invita a pagar
 * de nuevo. Lo que tarda no se corta, sigue registrando por detrás; y la página vuelve a este
 * mismo retorno, que retoma lo que quedó a medias sin cobrar otra vez.
 */
export async function volverDeWebpay(
  token: string,
  resolver: () => Promise<Vuelta>,
): Promise<{ url: string }> {
  // En el fragmento, que no viaja al servidor ni queda en su registro de visitas.
  const fragmento = `#${encodeURIComponent(token)}`;
  const laPagina = `${web()}/pagos/estado${fragmento}`;

  // La falla se atiende acá y no en la carrera: una que llega después del plazo también tiene que
  // quedar en el registro.
  const resuelta = resolver().then(({ url, final }) => {
    if (final === 'EN_REVISION') return laPagina;
    // Llega acá solo después de preguntarle a Webpay: es lo que deja decir «no te cobramos».
    if (final === 'VENCIDO')
      return `${web()}/pagos/estado?cobro=no${fragmento}`;

    return url;
  });
  const url = resuelta.catch((error: unknown) => {
    log.error(
      'Un pago volvió de Webpay y no se pudo registrar.',
      error instanceof Error ? error.stack : String(error),
    );

    return laPagina;
  });

  let reloj: NodeJS.Timeout | undefined;
  const plazo = new Promise<string>((vencer) => {
    reloj = setTimeout(() => vencer(laPagina), PLAZO_DEL_RETORNO_MS);
  });

  return {
    url: await Promise.race([url, plazo]).finally(() => clearTimeout(reloj)),
  };
}
