import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AppModule } from '../src/app.module';
import {
  EstadoReserva,
  EstadoTransaccion,
  Prisma,
  PrismaClient,
  Superficie,
} from '../src/generated/prisma/client';
import { PasarelaFake } from '../src/pagos/adaptadores/pasarela.fake';
import { MINUTOS_PARA_EXPIRAR } from '../src/pagos/expiracion';
import { PasarelaPago } from '../src/pagos/pasarela.port';
import {
  esSaturacion,
  noRespondioATiempo,
  reintentarSiHayDeadlock,
} from '../src/prisma/errores';
import { conexionesDesde, PrismaService } from '../src/prisma/prisma.service';
import { ReservaRepository } from '../src/reservas/reserva.repository';
import { CASILLA_MARCADA } from './casilla';

/**
 * T433. Cuando se agotan las conexiones a la base, la persona lee qué pasó y no un error
 * interno (`SPEC-consentimiento-y-carga.md` § Módulo `saturacion`).
 */
describe('Saturación de la base', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let canchaId: number;

  const NOMBRE_CANCHA = 'Cancha T433';
  // Un lunes que ningún otro test usa.
  const DIA = '2041-07-15';
  const A_LAS_10 = '2041-07-15T14:00:00.000Z';

  /** El error que Prisma lanza si no alcanza a empezar una transacción en 2 segundos. */
  const sinTurno = () =>
    new Prisma.PrismaClientKnownRequestError(
      'Transaction API error: Unable to start a transaction in the given time.',
      { code: 'P2028', clientVersion: '7.10.0' },
    );

  /** Lo que estos tests leen. supertest entrega el cuerpo como `any`. */
  type Respuesta = {
    status: number;
    headers: Record<string, string>;
    body: { motivo?: string; message?: string; tokenPasarela?: string };
  };

  const reservar = (
    api: App = app.getHttpServer() as App,
  ): Promise<Respuesta> =>
    request(api)
      .post('/api/reservas/no-socio')
      .send({
        ...CASILLA_MARCADA,
        canchaId,
        inicio: A_LAS_10,
        nombre: 'Camila Visitante',
        email: 'camila@ejemplo.cl',
        telefono: '+56955556666',
        acompanantes: [{ nombre: 'Beto Rival' }],
      })
      .then((r) => r as Respuesta);

  const elDia = (): Promise<Respuesta> =>
    request(app.getHttpServer() as App)
      .get(`/api/disponibilidad?fecha=${DIA}`)
      .then((r) => r as Respuesta);

  const volverDeWebpay = (token: string) =>
    request(app.getHttpServer() as App).get(
      `/api/reservas/retorno?token_ws=${token}`,
    );

  const estaTomada = async () => {
    const respuesta = await request(app.getHttpServer() as App).get(
      `/api/disponibilidad?cancha=${canchaId}&fecha=${DIA}`,
    );

    return (respuesta.body as { inicio: string; reservado: boolean }[]).find(
      (b) => b.inicio === A_LAS_10,
    )!.reservado;
  };

  const borrar = () =>
    prisma.cancha.deleteMany({ where: { nombre: NOMBRE_CANCHA } });

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PasarelaPago)
      .useClass(PasarelaFake)
      .compile();

    app = modulo.createNestApplication();
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await borrar();
    await app.close();
  });

  beforeEach(async () => {
    await borrar();
    ({ id: canchaId } = await prisma.cancha.create({
      data: {
        nombre: NOMBRE_CANCHA,
        superficie: Superficie.ARCILLA,
        horarios: {
          create: { diaSemana: 1, horaApertura: '08:00', horaCierre: '22:00' },
        },
        franjas: {
          create: {
            horaDesde: '08:00',
            horaHasta: '22:00',
            montoClp: 12000,
            vigenteDesde: new Date('2026-01-01'),
          },
        },
      },
      select: { id: true },
    }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('**200 reservas de la misma hora a la vez: una queda, y ninguna es un 500 (SA1)**', async () => {
    // Cada una con su propio puerto —supertest abre uno por solicitud si recibe la
    // aplicación y no el servidor—: en uno solo, macOS corta las que pasan de 128 a la vez.
    const api = app.getHttpAdapter().getInstance() as App;
    const respuestas = await Promise.all(
      Array.from({ length: 200 }, () => reservar(api)),
    );
    const cuantas = (estado: number) =>
      respuestas.filter((r) => r.status === estado).length;

    expect(cuantas(201)).toBe(1);
    expect(cuantas(409) + cuantas(503)).toBe(199);
    expect(
      await prisma.reserva.count({
        where: { canchaId, estado: EstadoReserva.PENDIENTE_PAGO },
      }),
    ).toBe(1);
  });

  it('**sin conexiones libres, reservar responde 503, dice que no quedó hecha y no escribe nada**', async () => {
    // Las conexiones se ocupan recién cuando la reserva ya leyó la grilla.
    const crear = jest.spyOn(app.get(ReservaRepository), 'crear');
    let ocupadas: Promise<unknown> = Promise.resolve();
    crear.mockImplementation(async (datos) => {
      ocupadas = Promise.all(
        Array.from({ length: conexionesDesde(process.env.DB_CONEXIONES) }, () =>
          prisma.$queryRaw`SELECT SLEEP(3)`.then(() => undefined),
        ),
      );
      await new Promise((listo) => setTimeout(listo, 100));
      crear.mockRestore();
      return app.get(ReservaRepository).crear(datos);
    });

    const respuesta = await reservar();
    await ocupadas;

    expect(respuesta.status).toBe(503);
    expect(respuesta.headers['retry-after']).toBe('5');
    expect(respuesta.body).toEqual({
      motivo: 'SATURADO',
      message:
        'No alcanzamos a hacer tu reserva: hay muchas personas usando el sitio. Espera unos segundos y prueba de nuevo.',
    });
    expect(await prisma.reserva.count({ where: { canchaId } })).toBe(0);
  });

  it('**si no alcanza a liberar la hora, no promete que la reserva no quedó**', async () => {
    jest.spyOn(prisma.transaccion, 'create').mockRejectedValue(sinTurno());
    jest
      .spyOn(app.get(ReservaRepository), 'expirar')
      .mockRejectedValue(sinTurno());

    const { status, body } = await reservar();

    expect(status).toBe(503);
    expect(body).toEqual({
      motivo: 'SATURADO',
      message:
        'No pudimos llevarte al pago: hay muchas personas usando el sitio. La hora puede quedar tomada unos 15 minutos: elige otra o prueba de nuevo más tarde.',
    });
  });

  it('**esa reserva sin pago detrás no deja la hora tomada para siempre**', async () => {
    const { id } = await prisma.reserva.create({
      data: {
        folio: `T433${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
        canchaId,
        inicio: new Date(A_LAS_10),
        fin: new Date('2041-07-15T15:00:00.000Z'),
        estado: EstadoReserva.PENDIENTE_PAGO,
        nombre: 'Camila Visitante',
        email: 'camila@ejemplo.cl',
        telefono: '+56955556666',
      },
      select: { id: true },
    });
    expect(await estaTomada()).toBe(true);

    await prisma.reserva.update({
      where: { id },
      data: {
        creadaEn: new Date(Date.now() - (MINUTOS_PARA_EXPIRAR + 1) * 60_000),
      },
    });
    expect(await estaTomada()).toBe(false);
  });

  it('**ni la que Webpay rechazó y no se alcanzó a liberar**', async () => {
    const { body } = await reservar();
    await prisma.transaccion.update({
      where: { tokenPasarela: body.tokenPasarela! },
      data: { estado: EstadoTransaccion.RECHAZADA },
    });

    expect(await estaTomada()).toBe(false);
  });

  describe('Webpay ya cobró y la base está saturada', () => {
    const estadoDelPago = async (tokenPasarela: string) => {
      const { estado, conceptoId } = await prisma.transaccion.findUniqueOrThrow(
        { where: { tokenPasarela } },
      );
      const reserva = await prisma.reserva.findUniqueOrThrow({
        where: { id: conceptoId },
      });

      return { pago: estado, reserva: reserva.estado };
    };

    const PAGADA = {
      pago: EstadoTransaccion.AUTORIZADA,
      reserva: EstadoReserva.CONFIRMADA,
    };

    it('**espera su turno y lo registra, sin volver a preguntarle a Webpay**', async () => {
      const { body } = await reservar();
      const pasarela: PasarelaFake = app.get(PasarelaPago);
      pasarela.confirmaciones.length = 0;
      const confirmar = pasarela.confirmar.bind(
        pasarela,
      ) as PasarelaFake['confirmar'];
      let ocupadas: Promise<unknown> = Promise.resolve();
      jest.spyOn(pasarela, 'confirmar').mockImplementation(async (token) => {
        const cobrado = await confirmar(token);
        // Más de los 2 segundos que Prisma espera por defecto.
        ocupadas = Promise.all(
          Array.from(
            { length: conexionesDesde(process.env.DB_CONEXIONES) },
            () => prisma.$queryRaw`SELECT SLEEP(3)`.then(() => undefined),
          ),
        );
        await new Promise((listo) => setTimeout(listo, 100));
        return cobrado;
      });

      const vuelta = await volverDeWebpay(body.tokenPasarela!);
      await ocupadas;

      expect(vuelta.status).toBe(302);
      expect(vuelta.headers.location).not.toContain('error=');
      expect(await estadoDelPago(body.tokenPasarela!)).toEqual(PAGADA);
      expect(pasarela.confirmaciones).toHaveLength(1);
    });

    type EnTransaccion = (
      trabajo: (tx: Prisma.TransactionClient) => Promise<unknown>,
      opciones?: { maxWait?: number; timeout?: number },
    ) => Promise<unknown>;

    /** La transacción de verdad, para envolverla. */
    const enLaBase = () => prisma.$transaction.bind(prisma) as EnTransaccion;

    it.each([
      ['no alcanza a empezar', sinTurno],
      [
        'choca con otra escritura',
        () =>
          new Prisma.PrismaClientKnownRequestError('deadlock', {
            code: 'P2034',
            clientVersion: '7.10.0',
          }),
      ],
      [
        'se pasa de su plazo',
        () =>
          new Prisma.PrismaClientKnownRequestError(
            'Transaction already closed: the timeout for this transaction was 5000 ms.',
            { code: 'P2028', clientVersion: '7.10.0' },
          ),
      ],
    ])('si %s dos veces, insiste y queda registrado', async (_, falla) => {
      const { body } = await reservar();
      const transaccion = enLaBase();
      // Falla después de escribir: la base deshace todo y hay que repetirlo entero.
      const escribeYFalla: EnTransaccion = (trabajo, opciones) =>
        transaccion(async (tx) => {
          await trabajo(tx);
          throw falla();
        }, opciones);
      jest
        .spyOn(prisma, '$transaction')
        .mockImplementationOnce(escribeYFalla)
        .mockImplementationOnce(escribeYFalla);

      const vuelta = await volverDeWebpay(body.tokenPasarela!);

      expect(vuelta.status).toBe(302);
      expect(await estadoDelPago(body.tokenPasarela!)).toEqual(PAGADA);
    });

    it('**quien recarga mientras se registra espera ese mismo registro**', async () => {
      const { body } = await reservar();
      const pasarela: PasarelaFake = app.get(PasarelaPago);
      pasarela.confirmaciones.length = 0;
      // Como Webpay: la segunda confirmación del mismo token es un error.
      pasarela.fallarEnConfirmacionRepetida = true;
      const transaccion = enLaBase();
      const lenta: EnTransaccion = async (trabajo, opciones) => {
        // Más del medio segundo que se espera a otro proceso.
        await new Promise((listo) => setTimeout(listo, 1_500));
        return transaccion(trabajo, opciones);
      };
      jest.spyOn(prisma, '$transaction').mockImplementationOnce(lenta);

      try {
        const primera = volverDeWebpay(body.tokenPasarela!).then((r) => r);
        await new Promise((listo) => setTimeout(listo, 200));
        const vueltas = await Promise.all([
          primera,
          volverDeWebpay(body.tokenPasarela!).then((r) => r),
        ]);

        for (const vuelta of vueltas) {
          expect(vuelta.status).toBe(302);
          expect(vuelta.headers.location).not.toContain('error=');
        }
        expect(pasarela.confirmaciones).toHaveLength(1);
      } finally {
        pasarela.fallarEnConfirmacionRepetida = false;
      }
    });

    it('**si no hay caso, no invita a probar de nuevo: sería pagar dos veces**', async () => {
      const { body } = await reservar();
      const registrar = jest
        .spyOn(prisma, '$transaction')
        .mockRejectedValue(sinTurno());

      const vuelta = await volverDeWebpay(body.tokenPasarela!);

      expect(registrar).toHaveBeenCalledTimes(3);
      // A la página que dice que no pague de nuevo, y no a un JSON (T444).
      expect(vuelta.status).toBe(302);
      expect(vuelta.headers.location).toContain('/pagos/estado#');
      expect(await estadoDelPago(body.tokenPasarela!)).toEqual({
        pago: EstadoTransaccion.PENDIENTE,
        reserva: EstadoReserva.PENDIENTE_PAGO,
      });
    });
  });

  it('una lectura saturada responde 503 y queda en el registro', async () => {
    const aviso = jest.spyOn(Logger.prototype, 'warn');
    jest.spyOn(prisma.cancha, 'findMany').mockRejectedValue(sinTurno());

    const { status, body } = await elDia();

    expect(status).toBe(503);
    expect(body.motivo).toBe('SATURADO');
    expect(aviso).toHaveBeenCalledWith(
      'Sin conexiones libres: GET /api/disponibilidad',
    );
  });

  it('**otro error de la base sigue siendo un 500 (SA4)**', async () => {
    jest.spyOn(prisma.cancha, 'findMany').mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('No existe la columna', {
        code: 'P2022',
        clientVersion: '7.10.0',
      }),
    );

    const { status, body } = await elDia();

    expect(status).toBe(500);
    expect(body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
  });

  describe('reconoce los errores de verdad, con la base ocupada', () => {
    let cliente: PrismaClient;

    beforeAll(() => {
      const url = new URL(process.env.DATABASE_URL!);
      // Una conexión y una espera corta: la de producción son 10 segundos.
      cliente = new PrismaClient({
        adapter: new PrismaMariaDb({
          host: url.hostname,
          port: Number(url.port || 3306),
          user: decodeURIComponent(url.username),
          password: decodeURIComponent(url.password),
          database: url.pathname.slice(1),
          connectionLimit: 1,
          acquireTimeout: 300,
        }),
      });
    });

    afterAll(() => cliente.$disconnect());

    const conLaBaseOcupada = async (trabajo: () => Promise<unknown>) => {
      const ocupada = cliente.$queryRaw`SELECT SLEEP(1)`.then(() => undefined);
      await new Promise((listo) => setTimeout(listo, 100));
      const error: unknown = await trabajo().then(
        () => null,
        (e: unknown) => e,
      );
      await ocupada;

      return error;
    };

    beforeEach(() => cliente.$connect());

    it('una lectura, una sentencia a mano y una transacción', async () => {
      for (const trabajo of [
        () => cliente.cancha.count(),
        () => cliente.$queryRaw`SELECT 1`,
        () => cliente.$transaction((tx) => tx.cancha.count(), { maxWait: 100 }),
      ]) {
        expect(esSaturacion(await conLaBaseOcupada(trabajo))).toBe(true);
      }
    });

    it('**una base apagada no es saturación: tiene que verse como la falla que es**', async () => {
      const apagada = new PrismaClient({
        adapter: new PrismaMariaDb({
          host: '127.0.0.1',
          port: 1,
          user: 'nadie',
          connectionLimit: 1,
          acquireTimeout: 300,
        }),
      });
      const error: unknown = await apagada.cancha
        .count()
        .catch((e: unknown) => e);
      await apagada.$disconnect();

      expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
      expect(esSaturacion(error)).toBe(false);
    });

    it('una transacción que empezó y se pasó de su plazo no es saturación', async () => {
      const error: unknown = await cliente
        .$transaction(
          async (tx) => {
            await new Promise((listo) => setTimeout(listo, 200));
            await tx.cancha.count();
          },
          { timeout: 50 },
        )
        .catch((e: unknown) => e);

      expect(error).toMatchObject({ code: 'P2028' });
      expect(esSaturacion(error)).toBe(false);
    });
  });

  it('**un deadlock en una sentencia a mano también se repite**', async () => {
    const otra = await prisma.cancha.create({
      data: { nombre: `${NOMBRE_CANCHA} bis`, superficie: Superficie.ARCILLA },
      select: { id: true },
    });
    let intentos = 0;
    const bloquear = (primera: number, segunda: number) =>
      reintentarSiHayDeadlock(() => {
        intentos += 1;
        return prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM cancha WHERE id = ${primera} FOR UPDATE`;
          await new Promise((listo) => setTimeout(listo, 200));
          await tx.$queryRaw`SELECT id FROM cancha WHERE id = ${segunda} FOR UPDATE`;
        });
      });

    try {
      await Promise.all([
        bloquear(canchaId, otra.id),
        bloquear(otra.id, canchaId),
      ]);
    } finally {
      await prisma.cancha.delete({ where: { id: otra.id } });
    }

    expect(intentos).toBeGreaterThan(2);
  });

  it('**esperar un candado hasta que la base se cansa también es no responder a tiempo**', async () => {
    let soltar = () => {};
    const sueltan = new Promise<void>((listo) => (soltar = listo));
    const duena = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM cancha WHERE id = ${canchaId} FOR UPDATE`;
      await sueltan;
    });
    await new Promise((listo) => setTimeout(listo, 200));

    try {
      for (const escribir of [
        (tx: Prisma.TransactionClient) =>
          tx.cancha.update({ where: { id: canchaId }, data: { activa: true } }),
        (tx: Prisma.TransactionClient) =>
          tx.$queryRaw`SELECT id FROM cancha WHERE id = ${canchaId} FOR UPDATE`,
      ]) {
        const error: unknown = await prisma
          .$transaction(async (tx) => {
            await tx.$executeRaw`SET SESSION innodb_lock_wait_timeout = 1`;
            try {
              await escribir(tx);
            } finally {
              await tx.$executeRaw`SET SESSION innodb_lock_wait_timeout = DEFAULT`;
            }
          })
          .catch((e: unknown) => e);

        expect(noRespondioATiempo(error)).toBe(true);
        expect(esSaturacion(error)).toBe(false);
      }
    } finally {
      soltar();
      await duena;
    }
  });
});
