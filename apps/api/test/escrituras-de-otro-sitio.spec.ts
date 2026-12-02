import {
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { configurarLaApp } from '../src/configurar-la-app';

/** Cuenta las veces que una petición llegó a cambiar algo. */
let escrituras = 0;

@Controller()
class CuentaController {
  @Get('cuenta')
  leer(): { escrituras: number } {
    return { escrituras };
  }

  @Post('cuenta')
  crear(@Body() body: unknown): { body: unknown } {
    escrituras++;
    return { body };
  }

  @Put('cuenta')
  reemplazar(): void {
    escrituras++;
  }

  @Patch('cuenta')
  cambiar(): void {
    escrituras++;
  }

  @Delete('cuenta')
  borrar(): void {
    escrituras++;
  }
}

/**
 * El freno al CSRF desde otro host del mismo dominio. tienda.fedal.cl (WordPress) y
 * qa.fedal.cl son, para el navegador, el mismo sitio que fedal.cl: la cookie de sesión
 * viaja con `SameSite=Lax` en un POST de formulario que manden ellos. Si uno de esos
 * hosts queda comprometido, podría escribir en la API con la sesión de quien entró.
 *
 * La app se arma con `configurarLaApp`, la misma de main.ts: prefijo, CORS y freno en
 * el orden de producción. Los encabezados son los que pone el navegador y la página no
 * puede cambiar: `Sec-Fetch-Site` y `Origin`.
 */
describe('frenarEscriturasDeOtroSitio', () => {
  const FEDAL = 'https://fedal.cl';
  const TIENDA = 'https://tienda.fedal.cl';
  const COOKIE = 'sesion=un-token-de-socio';

  let app: NestExpressApplication;
  let servidor: Parameters<typeof request>[0];
  let webOrigin: string | undefined;

  beforeAll(async () => {
    webOrigin = process.env.WEB_ORIGIN;
    process.env.WEB_ORIGIN = FEDAL;

    const modulo = await Test.createTestingModule({
      controllers: [CuentaController],
    }).compile();
    app = modulo.createNestApplication<NestExpressApplication>();
    configurarLaApp(app);
    await app.listen(0, '127.0.0.1');
    servidor = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
    if (webOrigin === undefined) {
      delete process.env.WEB_ORIGIN;
    } else {
      process.env.WEB_ORIGIN = webOrigin;
    }
  });

  beforeEach(() => {
    escrituras = 0;
  });

  it('rechaza el formulario que la tienda manda con la sesión de quien entró, sin llegar a la ruta', async () => {
    // El ataque tal cual: un <form method="post"> en tienda.fedal.cl. Sin preflight,
    // con la cookie, y Nest parsea el urlencoded por defecto.
    const respuesta = await request(servidor)
      .post('/api/cuenta')
      .set('Cookie', COOKIE)
      .set('Sec-Fetch-Site', 'same-site')
      .set('Origin', TIENDA)
      .type('form')
      .send({ correo: 'atacante@example.com' })
      .expect(403);

    expect(escrituras).toBe(0);
    expect((respuesta.body as { message: string }).message).toBe(
      'Esto solo se puede hacer desde fedal.cl. Entra ahí y vuelve a intentarlo.',
    );
  });

  it('rechaza antes de leer el cuerpo', async () => {
    // Si el freno corriera después de los parsers, este JSON roto daría 400.
    await request(servidor)
      .post('/api/cuenta')
      .set('Cookie', COOKIE)
      .set('Sec-Fetch-Site', 'same-site')
      .set('Origin', TIENDA)
      .set('Content-Type', 'application/json')
      .send('{')
      .expect(403);
  });

  it.each(['PUT', 'PATCH', 'DELETE'])(
    'rechaza también un %s del mismo sitio',
    async (metodo) => {
      // CORS ya los detiene en el preflight; el freno no depende de eso.
      await request(servidor)
        [metodo.toLowerCase() as 'put' | 'patch' | 'delete']('/api/cuenta')
        .set('Cookie', COOKIE)
        .set('Sec-Fetch-Site', 'same-site')
        .set('Origin', TIENDA)
        .expect(403);

      expect(escrituras).toBe(0);
    },
  );

  it('rechaza que qa.fedal.cl escriba en producción', async () => {
    await request(servidor)
      .post('/api/cuenta')
      .set('Cookie', COOKIE)
      .set('Sec-Fetch-Site', 'same-site')
      .set('Origin', 'https://qa.fedal.cl')
      .expect(403);
  });

  it('rechaza un same-site aunque no traiga Origin', async () => {
    await request(servidor)
      .post('/api/cuenta')
      .set('Cookie', COOKIE)
      .set('Sec-Fetch-Site', 'same-site')
      .expect(403);
  });

  it('rechaza un POST de otro sitio', async () => {
    // La cookie Lax no viaja, pero sí un login forzado: la respuesta deja la sesión
    // de quien ataca en el navegador de la víctima.
    await request(servidor)
      .post('/api/cuenta')
      .set('Sec-Fetch-Site', 'cross-site')
      .set('Origin', 'https://otro.example')
      .type('form')
      .send({ correo: 'atacante@example.com', clave: 'x' })
      .expect(403);
  });

  describe('con un navegador que no manda Sec-Fetch-Site (Safari anterior a 16.4)', () => {
    it('rechaza el Origin de la tienda', async () => {
      await request(servidor)
        .post('/api/cuenta')
        .set('Cookie', COOKIE)
        .set('Origin', TIENDA)
        .expect(403);
    });

    it('rechaza Origin: null, el de un iframe con sandbox', async () => {
      await request(servidor)
        .post('/api/cuenta')
        .set('Cookie', COOKIE)
        .set('Origin', 'null')
        .expect(403);
    });

    it('deja pasar el Origin de la web', async () => {
      await request(servidor)
        .post('/api/cuenta')
        .set('Cookie', COOKIE)
        .set('Origin', FEDAL)
        .expect(201);
    });
  });

  it('deja pasar lo que manda la web desde su propio origen', async () => {
    await request(servidor)
      .post('/api/cuenta')
      .set('Cookie', COOKIE)
      .set('Sec-Fetch-Site', 'same-origin')
      .set('Origin', FEDAL)
      .send({ nombre: 'Ana' })
      .expect(201, { body: { nombre: 'Ana' } });
  });

  it('deja pasar el mismo origen aunque el Origin llegue como null', async () => {
    // Con `Referrer-Policy: no-referrer`, el navegador manda `Origin: null` incluso a
    // su propio origen. Sec-Fetch-Site es lo que manda.
    await request(servidor)
      .post('/api/cuenta')
      .set('Cookie', COOKIE)
      .set('Sec-Fetch-Site', 'same-origin')
      .set('Origin', 'null')
      .expect(201);
  });

  it('deja pasar a WEB_ORIGIN aunque el navegador lo vea como otro origen', async () => {
    // La web en localhost:4200 contra la API en localhost:3001, sin el proxy.
    await request(servidor)
      .post('/api/cuenta')
      .set('Cookie', COOKIE)
      .set('Sec-Fetch-Site', 'same-site')
      .set('Origin', FEDAL)
      .expect(201);
  });

  it('deja pasar lo que no viene de un navegador: el agente, curl, las pruebas', async () => {
    await request(servidor)
      .post('/api/cuenta')
      .set('Cookie', COOKIE)
      .expect(201);
  });

  it('no toca las lecturas: un enlace desde la tienda sigue llegando', async () => {
    await request(servidor)
      .get('/api/cuenta')
      .set('Cookie', COOKIE)
      .set('Sec-Fetch-Site', 'same-site')
      .set('Origin', TIENDA)
      .expect(200);
  });
});
