import type { NestExpressApplication } from '@nestjs/platform-express';

import { web } from './comun/urls';
import { frenarEscriturasDeOtroSitio } from './escrituras-de-otro-sitio';
import { configurarLaIpDelCliente } from './ip-del-cliente';

/**
 * Lo que main.ts le hace a la app antes de escuchar. Vive aparte para que las pruebas
 * la levanten igual que producción: importar main.ts levanta la API, y un freno que se
 * perdiera de main.ts en un conflicto no lo notaría ninguna prueba.
 *
 * El freno va antes que los parsers de Nest, que se registran recién en `listen`.
 */
export function configurarLaApp(app: NestExpressApplication): void {
  app.setGlobalPrefix('api');
  app.enableCors({ origin: web(), credentials: true });
  frenarEscriturasDeOtroSitio(app);
  configurarLaIpDelCliente(app);
}
