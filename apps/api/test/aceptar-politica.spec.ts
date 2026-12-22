import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { hashear } from '../src/identidad/contrasena';
import {
  TEXTOS_DE_CONSENTIMIENTO,
  VERSION_POLITICA,
} from '../src/identidad/politica';
import { PrismaService } from '../src/prisma/prisma.service';
import { CASILLA_MARCADA } from './casilla';

/** T426: la cuenta que ya existía acepta la política (`SPEC-consentimiento-y-carga.md`, C1). */
describe('POST /api/yo/consentimiento', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cookie: string;

  const EMAIL = 'antigua@aceptar-politica.test';
  const CONTRASENA = 'raqueta lluviosa 44';

  const servidor = () => app.getHttpServer() as Parameters<typeof request>[0];
  const aceptar = (cuerpo: object = CASILLA_MARCADA) =>
    request(servidor())
      .post('/api/yo/consentimiento')
      .set('Cookie', cookie)
      .send(cuerpo);
  const debeAceptar = async () => {
    const respuesta = await request(servidor())
      .get('/api/yo')
      .set('Cookie', cookie)
      .expect(200);
    return (respuesta.body as { debeAceptarPolitica: boolean })
      .debeAceptarPolitica;
  };
  const lasSuyas = () =>
    prisma.consentimiento.findMany({ where: { usuario: { email: EMAIL } } });

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = modulo.createNestApplication();
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await prisma.usuario.deleteMany({ where: { email: EMAIL } });
    // Directo a la base y no por el registro, que ya exige la casilla (T425).
    await prisma.usuario.create({
      data: {
        email: EMAIL,
        nombre: 'Ana',
        apellido: 'Antigua',
        passwordHash: await hashear(CONTRASENA),
      },
    });
    const respuesta = await request(servidor())
      .post('/api/auth/login')
      .send({ email: EMAIL, contrasena: CONTRASENA });
    cookie = (respuesta.headers['set-cookie'] as unknown as string[])[0];
  });

  afterAll(async () => {
    await prisma.usuario.deleteMany({ where: { email: EMAIL } });
    await app.close();
  });

  it('**queda lo que aceptó, y no se le vuelve a pedir** (CO4)', async () => {
    expect(await debeAceptar()).toBe(true);

    await aceptar().expect(204);

    expect(await debeAceptar()).toBe(false);
    expect(await lasSuyas()).toMatchObject([
      {
        origen: 'CUENTA',
        texto: TEXTOS_DE_CONSENTIMIENTO.CUENTA,
        versionPolitica: VERSION_POLITICA,
      },
    ]);
  });

  it('aceptar dos veces no crea otra fila, tampoco a la vez', async () => {
    await Promise.all([
      aceptar().expect(204),
      aceptar().expect(204),
      aceptar().expect(204),
    ]);
    await aceptar().expect(204);

    expect(await lasSuyas()).toHaveLength(1);
  });

  it('haber aceptado una versión anterior no basta', async () => {
    const { id } = await prisma.usuario.findUniqueOrThrow({
      where: { email: EMAIL },
    });
    await prisma.consentimiento.create({
      data: {
        origen: 'REGISTRO',
        usuarioId: id,
        versionPolitica: '1.0',
        texto: 'La de antes.',
      },
    });

    expect(await debeAceptar()).toBe(true);
    await aceptar().expect(204);

    // La anterior se conserva: es lo que aceptó en su momento.
    expect(await lasSuyas()).toHaveLength(2);
  });

  it('sin la casilla responde 400, y con otra versión 409, sin anotar nada', async () => {
    await aceptar({ ...CASILLA_MARCADA, aceptaPolitica: false }).expect(400);
    await aceptar({ ...CASILLA_MARCADA, versionPolitica: '1.0' }).expect(409);

    expect(await lasSuyas()).toHaveLength(0);
  });

  it('sin sesión responde 401', async () => {
    await request(servidor())
      .post('/api/yo/consentimiento')
      .send(CASILLA_MARCADA)
      .expect(401);
  });
});
