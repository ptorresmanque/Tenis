import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';

import { web } from './comun/urls';

/** Lo que solo lee. CORS no deja leer la respuesta, y el preflight es OPTIONS. */
const LEEN = new Set(['GET', 'HEAD', 'OPTIONS']);

const log = new Logger('Escrituras');

/**
 * Si la petición escribe y el navegador dice que no la manda la web.
 *
 * **SameSite=Lax no protege de los hosts del mismo dominio.** tienda.fedal.cl
 * (WordPress) y qa.fedal.cl son, para el navegador, el mismo sitio que fedal.cl: un
 * `<form method="post">` en ellos llega a la API con la cookie de sesión y sin
 * preflight, y Nest parsea el urlencoded por defecto. Un plugin comprometido en la
 * tienda escribiría en la API con la sesión de quien entró.
 *
 * Se decide con lo que pone el navegador y la página no puede cambiar:
 * `Sec-Fetch-Site` primero y, en los navegadores que no lo mandan (Safari anterior a
 * 16.4), el `Origin`. Sin ninguno de los dos no es un navegador —el agente del cron,
 * curl, las pruebas— y no trae la cookie de una persona que no la mandó.
 *
 * Supone que la tienda no se sirve desde el origen de fedal.cl: lo impide la regla
 * «solo con su nombre» del .htaccess de la tienda. Los retornos de Webpay y de Google
 * son GET: no pasan por acá.
 */
function escrituraDeOtroSitio(req: Request): boolean {
  if (LEEN.has(req.method)) {
    return false;
  }

  const sitio = req.headers['sec-fetch-site'];
  const origen = req.headers.origin;

  // `same-origin` gana al Origin: con `Referrer-Policy: no-referrer`, el navegador
  // manda `Origin: null` incluso a su propio origen.
  if (sitio === 'same-origin' || origen === web()) {
    return false;
  }

  return sitio !== undefined || origen !== undefined;
}

/**
 * Rechaza con 403 las escrituras que no vienen de la web, antes de parsear el cuerpo
 * y de que multer lea una subida.
 */
export function frenarEscriturasDeOtroSitio(app: NestExpressApplication): void {
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!escrituraDeOtroSitio(req)) {
      next();
      return;
    }

    // Un WEB_ORIGIN mal escrito en el .env (con barra final, por ejemplo) solo lo
    // notarían los Safari sin Sec-Fetch-Site: sin esta línea, nadie lo vería.
    log.warn(
      `${req.method} ${req.path} rechazado: Sec-Fetch-Site ${String(req.headers['sec-fetch-site'])}, Origin ${String(req.headers.origin)}`,
    );
    res.status(403).json({
      statusCode: 403,
      message: `Esto solo se puede hacer desde ${new URL(web()).host}. Entra ahí y vuelve a intentarlo.`,
    });
  });
}
