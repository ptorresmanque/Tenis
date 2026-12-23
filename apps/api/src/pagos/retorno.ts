import { Logger } from '@nestjs/common';

import { web } from '../comun/urls';

/** Cuánto espera la persona mirando una pantalla en blanco al volver de Webpay (PR3). */
export const PLAZO_DEL_RETORNO_MS = 8_000;

const log = new Logger('Pagos');

/**
 * A dónde mandar a quien vuelve de Webpay con un pago por registrar (T444).
 *
 * Si `resolver` termina a tiempo, a la dirección que diga. **Si tarda o falla, a la página que
 * acompaña**: del otro lado hay alguien que quizás ya pagó, y un JSON de error lo invita a pagar
 * de nuevo. Lo que tarda no se corta, sigue registrando por detrás; y la página vuelve a este
 * mismo retorno, que retoma lo que quedó a medias sin cobrar otra vez.
 */
export async function volverDeWebpay(
  token: string,
  resolver: () => Promise<string>,
): Promise<{ url: string }> {
  // En el fragmento, que no viaja al servidor ni queda en su registro de visitas.
  const laPagina = `${web()}/pagos/estado#${encodeURIComponent(token)}`;

  // La falla se atiende acá y no en la carrera: una que llega después del plazo también tiene que
  // quedar en el registro.
  const url = resolver().catch((error: unknown) => {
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
