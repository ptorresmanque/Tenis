import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { IntentosFallidos } from '../src/identidad/intentos';
import {
  registrarConsentimiento,
  TEXTOS_DE_CONSENTIMIENTO,
  VERSION_POLITICA,
} from '../src/identidad/politica';
import { PrismaService } from '../src/prisma/prisma.service';
import { CASILLA_MARCADA } from './casilla';

/**
 * T38: quién quiere asociarse, y el resto de los que escriben al club.
 *
 * La problemática 2.5 del perfil: el club **no tiene dónde mandar a un interesado**.
 * No hay sitio, no hay formulario, y quien quiere asociarse tiene que conseguir el
 * teléfono de alguien.
 *
 * Es una bandeja y no un `mailto:` por una razón medible: el club necesita saber
 * cuántos interesados llegan y cuántos terminan siendo socios. Un correo no se
 * cuenta, y el que nadie contestó no se distingue del que no llegó. Por eso el test
 * que más importa acá es el del **circuito completo**: interesado → invitación.
 */
describe('POST /api/contacto y la bandeja del club', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let envios: IntentosFallidos;
  let cookieAdmin: string;
  let cookieSocio: string;

  const DOMINIO = '@contacto.ejemplo.cl';
  const CONTRASENA = 'una-contrasena-larga-2026';

  const unaSolicitud = (extra: Record<string, unknown> = {}) => ({
    tipo: 'SOCIO',
    nombre: 'Ana Interesada',
    email: `ana${DOMINIO}`,
    telefono: '+56911112222',
    mensaje: '¿Cuánto sale la mensualidad?',
    aceptaPolitica: true,
    versionPolitica: VERSION_POLITICA,
    ...extra,
  });

  const crearCuenta = async (sufijo: string, esAdmin = false) => {
    await request(app.getHttpServer())
      .post('/api/auth/registro')
      .send({
        ...CASILLA_MARCADA,
        email: `${sufijo}${DOMINIO}`,
        contrasena: CONTRASENA,
        nombre: `Persona ${sufijo}`,
        apellido: 'Del contacto',
      });

    await prisma.usuario.update({
      where: { email: `${sufijo}${DOMINIO}` },
      data: { esAdmin },
    });
  };

  const entrar = async (sufijo: string) => {
    const respuesta = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: `${sufijo}${DOMINIO}`, contrasena: CONTRASENA });

    return (respuesta.headers['set-cookie'] as unknown as string[])[0];
  };

  const bandeja = async (consulta = '') => {
    const respuesta = await request(app.getHttpServer())
      .get(`/api/admin/solicitudes${consulta}`)
      .set('Cookie', cookieAdmin)
      .expect(200);

    return respuesta.body as {
      id: number;
      tipo: string;
      nombre: string;
      estado: string;
      invitacionId: number | null;
    }[];
  };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication();
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');

    prisma = app.get(PrismaService);
    envios = app.get(IntentosFallidos);
  });

  /** Los consentimientos de consultas sin cuenta no caen solos: `referenciaId` no es una FK. */
  const borrarConsentimientos = async () => {
    const consultas = await prisma.solicitudContacto.findMany({
      where: { email: { endsWith: DOMINIO } },
      select: { id: true },
    });
    await prisma.consentimiento.deleteMany({
      where: {
        origen: 'CONTACTO',
        referenciaId: { in: consultas.map((c) => c.id) },
      },
    });
  };

  afterAll(async () => {
    await borrarConsentimientos();
    await prisma.solicitudContacto.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });
    await prisma.invitacionSocio.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });
    await prisma.usuario.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });
    await app.close();
  });

  beforeEach(async () => {
    // El freno vive en memoria y la comparte toda la suite: sin esto, el primer test
    // que manda cinco solicitudes deja bloqueados a los siguientes. Las cuatro formas
    // en que Express puede reportar el localhost, porque depende de la pila de red.
    for (const ip of ['::ffff:127.0.0.1', '127.0.0.1', '::1', 'sin-ip']) {
      envios.perdonar(`contacto|${ip}`);
    }

    await borrarConsentimientos();
    await prisma.solicitudContacto.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });
    await prisma.invitacionSocio.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });
    await prisma.usuario.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });

    await crearCuenta('jefe', true);
    await crearCuenta('socia');
    cookieAdmin = await entrar('jefe');
    cookieSocio = await entrar('socia');
  });

  it('**cualquiera manda una solicitud, sin cuenta**', async () => {
    // Pedir registro para preguntar cómo asociarse es la barrera que esto viene a
    // sacar: quien pregunta todavía no es nadie del club.
    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud())
      .expect(201);

    const [solicitud] = await bandeja();

    expect(solicitud).toMatchObject({
      tipo: 'SOCIO',
      nombre: 'Ana Interesada',
      estado: 'NUEVA',
    });
  });

  describe('el consentimiento (T424)', () => {
    // La socia, como una cuenta de antes de T425: creada sin aceptar nada.
    beforeEach(() =>
      prisma.consentimiento.deleteMany({
        where: { usuario: { email: `socia${DOMINIO}` } },
      }),
    );

    /** La socia acepta la política la próxima vez que entra (T426). */
    const laSociaAcepto = async () => {
      const { id } = await prisma.usuario.findUniqueOrThrow({
        where: { email: `socia${DOMINIO}` },
      });
      await registrarConsentimiento(prisma, {
        origen: 'CUENTA',
        usuarioId: id,
      });
      return id;
    };

    const enviar = (extra: Record<string, unknown>, cookie?: string) => {
      const pedido = request(app.getHttpServer()).post('/api/contacto');
      if (cookie) void pedido.set('Cookie', cookie);
      return pedido.send(unaSolicitud(extra));
    };

    const sinCasilla = {
      aceptaPolitica: undefined,
      versionPolitica: undefined,
    };

    const deLaConsulta = (id: number) =>
      prisma.consentimiento.findMany({
        where: { origen: 'CONTACTO', referenciaId: id },
      });

    it('**sin la casilla responde 400 y no guarda la consulta** (CO5)', async () => {
      await enviar({ aceptaPolitica: false }).expect(400);

      expect(await bandeja()).toHaveLength(0);
    });

    it('un formulario abierto antes del cambio recibe 400, para que recargue', async () => {
      const respuesta = await enviar(sinCasilla).expect(400);

      expect(respuesta.body).toMatchObject({ motivo: 'POLITICA_CAMBIO' });
      expect(await bandeja()).toHaveLength(0);
    });

    it('con la casilla, queda lo aceptado junto a la consulta', async () => {
      const respuesta = await enviar({}).expect(201);

      expect(
        await deLaConsulta((respuesta.body as { id: number }).id),
      ).toMatchObject([
        {
          texto: TEXTOS_DE_CONSENTIMIENTO.CONTACTO,
          versionPolitica: VERSION_POLITICA,
          usuarioId: null,
        },
      ]);
    });

    it('a quien ya aceptó con su cuenta no se le pregunta, ni se le anota otra vez', async () => {
      await laSociaAcepto();

      const respuesta = await enviar(sinCasilla, cookieSocio).expect(201);

      expect(await deLaConsulta((respuesta.body as { id: number }).id)).toEqual(
        [],
      );
    });

    it('la cuenta que no aceptó la versión vigente sí tiene que marcarla', async () => {
      await enviar({ aceptaPolitica: false }, cookieSocio).expect(400);
    });

    it('aceptar un contacto no vale como aceptar la política de la cuenta', async () => {
      // La casilla del contacto no dice que es mayor de 18 ni cubre el resto del sitio.
      await enviar({}, cookieSocio).expect(201);

      await enviar({ aceptaPolitica: false }, cookieSocio).expect(400);
    });

    it('`GET /api/yo` dice si a la cuenta le falta aceptar', async () => {
      const yo = async () =>
        (
          await request(app.getHttpServer())
            .get('/api/yo')
            .set('Cookie', cookieSocio)
        ).body as { debeAceptarPolitica: boolean };

      expect((await yo()).debeAceptarPolitica).toBe(true);
      await laSociaAcepto();
      expect((await yo()).debeAceptarPolitica).toBe(false);
    });
  });

  it('los cuatro tipos entran, y un tipo inventado no', async () => {
    for (const tipo of ['SOCIO', 'CLASES', 'EMPRESA', 'OTRO']) {
      await request(app.getHttpServer())
        .post('/api/contacto')
        .send(unaSolicitud({ tipo, email: `${tipo.toLowerCase()}${DOMINIO}` }))
        .expect(201);
    }

    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud({ tipo: 'PATROCINIO' }))
      .expect(400);

    expect(await bandeja()).toHaveLength(4);
  });

  it('sin nombre o sin forma de contestar, se rechaza', async () => {
    // Una solicitud sin correo ni teléfono es una que el club no puede contestar, y
    // ocupa la bandeja como si se pudiera.
    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud({ nombre: '   ' }))
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud({ email: '', telefono: '' }))
      .expect(400);
  });

  it('un correo mal escrito se rechaza', async () => {
    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud({ email: 'no-es-un-correo' }))
      .expect(400);
  });

  it('**un teléfono que no son 9 dígitos se rechaza** (T120)', async () => {
    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud({ telefono: '12345' }))
      .expect(400);
  });

  it('**al sexto envío seguido responde 429**', async () => {
    // Un formulario público sin freno es un buzón de publicidad en una semana.
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .post('/api/contacto')
        .send(unaSolicitud({ email: `insistente${i}${DOMINIO}` }))
        .expect(201);
    }

    const sexta = await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud({ email: `insistente5${DOMINIO}` }))
      .expect(429);

    expect((sexta.body as { message: string }).message).toMatch(/minutos/);
  });

  it('atender una solicitud deja quién y cuándo', async () => {
    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud())
      .expect(201);
    const [solicitud] = await bandeja();

    await request(app.getHttpServer())
      .patch(`/api/admin/solicitudes/${solicitud.id}`)
      .set('Cookie', cookieAdmin)
      .send({ estado: 'ATENDIDA', nota: 'La llamé, viene el sábado' })
      .expect(200);

    const guardada = await prisma.solicitudContacto.findUniqueOrThrow({
      where: { id: solicitud.id },
    });

    expect(guardada.estado).toBe('ATENDIDA');
    expect(guardada.nota).toBe('La llamé, viene el sábado');
    expect(guardada.atendidaEn).not.toBeNull();
    expect(guardada.atendidaPor).not.toBeNull();
  });

  it('**la bandeja ya no da de alta: el alta es en Personas** (T297, D13)', async () => {
    // Desde T297 nadie se vuelve socio sin cuenta, y la cuenta la crea la persona. Su
    // consulta se enlaza sola cuando el admin la marca Socio (socios-invitacion.spec.ts).
    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud())
      .expect(201);
    const [solicitud] = await bandeja();

    await request(app.getHttpServer())
      .post(`/api/admin/solicitudes/${solicitud.id}/invitacion`)
      .set('Cookie', cookieAdmin)
      .send({})
      .expect(404);
  });

  it('la bandeja se filtra por estado y por tipo', async () => {
    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud())
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud({ tipo: 'EMPRESA', email: `empresa${DOMINIO}` }))
      .expect(201);

    expect(await bandeja('?tipo=EMPRESA')).toHaveLength(1);
    expect(await bandeja('?estado=NUEVA')).toHaveLength(2);
    expect(await bandeja('?estado=ATENDIDA')).toHaveLength(0);
  });

  it('**lo que llega no se expone en público**', async () => {
    // Son datos de contacto de terceros que escribieron al club, no un directorio.
    await request(app.getHttpServer())
      .post('/api/contacto')
      .send(unaSolicitud())
      .expect(201);

    await request(app.getHttpServer())
      .get('/api/admin/solicitudes')
      .expect(401);

    await request(app.getHttpServer())
      .get('/api/admin/solicitudes')
      .set('Cookie', cookieSocio)
      .expect(403);
  });
});
