import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AppModule } from '../src/app.module';
import { sembrarCategoriasDeJuego } from '../src/arranque';
import {
  ConceptoPago,
  EstadoPagoInscripcion,
  EstadoReserva,
  EstadoTransaccion,
  Prisma,
  Superficie,
} from '../src/generated/prisma/client';
import { PasarelaFake } from '../src/pagos/adaptadores/pasarela.fake';
import { ConfirmacionService } from '../src/pagos/confirmacion.service';
import { PagosService } from '../src/pagos/pagos.service';
import { PasarelaPago } from '../src/pagos/pasarela.port';
import { PLAZO_DEL_RETORNO_MS } from '../src/pagos/retorno';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * T444 (SPEC-pagos.md, PR3). Quien vuelve de Webpay llega siempre a una página del sitio: a la de
 * siempre si el pago se alcanzó a registrar, y si no, a la que lo acompaña mientras se registra.
 */
describe('Los cuatro retornos de Webpay', () => {
  let app: INestApplication<App>;
  let pagos: PagosService;
  let pasarela: PasarelaFake;
  let prisma: PrismaService;

  const NOMBRE_CANCHA = 'Cancha T444';
  const CORREO = 'socia@t444.test';
  let reservaId: number;
  let cuotaId: number;
  let inscripcionId: number;

  const RETORNOS = [
    ['la reserva', '/api/reservas/retorno', /\/reservas\/confirmacion\?/],
    ['la diferencia', '/api/reservas/retorno-diferencia', /\/r\/.+cambio=/],
    ['la cuota', '/api/cuotas/retorno', /\/mi-cuenta\/cuota\?pago=listo/],
    [
      'el torneo',
      '/api/torneos/inscripciones/retorno',
      /\/torneos\?pago=listo/,
    ],
  ] as const;

  /** Un pago esperando su vuelta por ese retorno. */
  const unPagoPara = async (ruta: string) => {
    const deReserva = ruta.startsWith('/api/reservas');
    // La diferencia siempre viene después de la compra, que es el primer pago de la reserva.
    if (ruta.endsWith('diferencia')) {
      await prisma.transaccion.create({
        data: {
          concepto: ConceptoPago.RESERVA,
          conceptoId: reservaId,
          montoClp: 12000,
          pasarela: 'doble',
          referencia: `T444-${randomUUID().slice(0, 8)}`,
          estado: EstadoTransaccion.AUTORIZADA,
        },
      });
    }
    const pago = await pagos.iniciar({
      concepto: deReserva
        ? ConceptoPago.RESERVA
        : ruta.startsWith('/api/cuotas')
          ? ConceptoPago.CUOTA
          : ConceptoPago.INSCRIPCION_TORNEO,
      conceptoId: deReserva
        ? reservaId
        : ruta.startsWith('/api/cuotas')
          ? cuotaId
          : inscripcionId,
      montoClp: 4000,
      urlRetorno: 'https://club.local/retorno',
    });

    if (ruta.endsWith('diferencia')) {
      const { canchaId, inicio, fin } = await prisma.reserva.update({
        where: { id: reservaId },
        data: { estado: EstadoReserva.CONFIRMADA },
      });
      await prisma.reserva.update({
        where: { id: reservaId },
        data: {
          cambioCanchaId: canchaId,
          cambioInicio: inicio,
          cambioFin: new Date(fin.getTime() + 30 * 60 * 1000),
          cambioEsPico: false,
          cambioTransaccionId: pago.transaccionId,
        },
      });
    }

    return pago;
  };

  const volver = (ruta: string, token: string) =>
    request(app.getHttpServer())
      .get(ruta)
      .query({ token_ws: token })
      .expect(302)
      .then((r) => r.headers.location);

  const laPagina = (token: string) =>
    `http://localhost:4200/pagos/estado#${token}`;

  const estadoDe = async (id: number) =>
    (await prisma.transaccion.findUniqueOrThrow({ where: { id } })).estado;

  /** Si el pago tuvo su efecto de verdad: la reserva, el cambio, la cuota o el cupo. */
  const loPagado = async (ruta: string) => {
    if (ruta.startsWith('/api/cuotas')) {
      const { estado } = await prisma.cuota.findUniqueOrThrow({
        where: { id: cuotaId },
      });
      return estado === 'PAGADA';
    }
    if (ruta.startsWith('/api/torneos')) {
      const { estadoPago } = await prisma.inscripcionTorneo.findUniqueOrThrow({
        where: { id: inscripcionId },
      });
      return estadoPago === EstadoPagoInscripcion.PAGADA;
    }
    const reserva = await prisma.reserva.findUniqueOrThrow({
      where: { id: reservaId },
    });
    return ruta.endsWith('diferencia')
      ? reserva.fin.getTime() - reserva.inicio.getTime() === 90 * 60 * 1000
      : reserva.estado === EstadoReserva.CONFIRMADA;
  };

  /** Suelta la respuesta que Webpay está demorando. */
  let responder = () => {};

  /** El plazo de 8 segundos pasa en 50 milisegundos; los demás relojes siguen igual. */
  const acortarElPlazo = () => {
    const real = global.setTimeout;
    jest
      .spyOn(global, 'setTimeout')
      .mockImplementation((fn: () => void, ms?: number, ...resto: []) =>
        real(fn, ms === PLAZO_DEL_RETORNO_MS ? 50 : ms, ...resto),
      );
  };

  const limpiar = async () => {
    await prisma.transaccion.deleteMany({
      where: {
        OR: [
          { concepto: ConceptoPago.RESERVA, conceptoId: reservaId ?? -1 },
          { concepto: ConceptoPago.CUOTA, conceptoId: cuotaId ?? -1 },
          {
            concepto: ConceptoPago.INSCRIPCION_TORNEO,
            conceptoId: inscripcionId ?? -1,
          },
        ],
      },
    });
    await prisma.cancha.deleteMany({ where: { nombre: NOMBRE_CANCHA } });
    await prisma.usuario.deleteMany({ where: { email: CORREO } });
    await prisma.torneo.deleteMany({ where: { nombre: 'Torneo T444' } });
    await prisma.jugador.deleteMany({ where: { apellido: 'T444' } });
  };

  beforeAll(async () => {
    delete process.env.WEB_ORIGIN;
    const modulo = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PasarelaPago)
      .useClass(PasarelaFake)
      .compile();

    app = modulo.createNestApplication();
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');

    pagos = app.get(PagosService);
    pasarela = app.get(PasarelaPago);
    prisma = app.get(PrismaService);
    await sembrarCategoriasDeJuego(prisma);
  });

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    pasarela.reiniciar();
    pasarela.fallarEnConfirmacionRepetida = true;
    await limpiar();

    const cancha = await prisma.cancha.create({
      data: { nombre: NOMBRE_CANCHA, superficie: Superficie.ARCILLA },
    });
    ({ id: reservaId } = await prisma.reserva.create({
      data: {
        folio: `T444${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
        canchaId: cancha.id,
        inicio: new Date('2041-08-05T14:00:00.000Z'),
        fin: new Date('2041-08-05T15:00:00.000Z'),
        estado: EstadoReserva.PENDIENTE_PAGO,
        nombre: 'Camila Visitante',
        email: 'camila@ejemplo.cl',
        telefono: '+56955556666',
      },
    }));

    const usuario = await prisma.usuario.create({
      data: {
        email: CORREO,
        nombre: 'Socia',
        apellido: 'T444',
        socio: {
          create: {
            numeroSocio: 'T444',
            fechaIngreso: new Date('2026-01-01'),
            alDiaHasta: new Date('2026-01-31'),
            cuotas: { create: { periodo: '2026-02', montoClp: 4000 } },
          },
        },
      },
      select: { socio: { select: { cuotas: { select: { id: true } } } } },
    });
    cuotaId = usuario.socio!.cuotas[0].id;

    const cuarta = await prisma.categoriaJuego.findUniqueOrThrow({
      where: { nombre: '4ª' },
    });
    const torneo = await prisma.torneo.create({
      data: {
        nombre: 'Torneo T444',
        fechaInicio: new Date('2041-08-10'),
        fechaFin: new Date('2041-08-12'),
        cierreInscripcion: new Date('2041-08-08'),
        cuadros: {
          create: {
            categoriaJuegoId: cuarta.id,
            cupo: 8,
            montoInscripcionClp: 4000,
          },
        },
      },
      select: { id: true, cuadros: { select: { id: true } } },
    });
    ({ id: inscripcionId } = await prisma.inscripcionTorneo.create({
      data: {
        torneo: { connect: { id: torneo.id } },
        torneoCategoria: { connect: { id: torneo.cuadros[0].id } },
        jugador: { create: { nombre: 'Beto', apellido: 'T444' } },
        estadoPago: EstadoPagoInscripcion.PENDIENTE,
      },
    }));
  });

  afterEach(() => {
    // También si la prueba falló: una espera sin soltar no deja cerrar la aplicación.
    responder();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await limpiar();
    await app.close();
  });

  it.each(RETORNOS)(
    '**%s: con la base caída después de cobrar, llega a la página; al volver, queda registrado** (C2, C3, C4)',
    async (_, ruta, deSiempre) => {
      const { transaccionId, tokenPasarela } = await unPagoPara(ruta);
      const base = jest.spyOn(prisma, '$transaction').mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Transaction API error', {
          code: 'P2028',
          clientVersion: 'prueba',
        }),
      );

      expect(await volver(ruta, tokenPasarela)).toBe(laPagina(tokenPasarela));
      expect(pasarela.confirmaciones).toEqual([tokenPasarela]);
      expect(await estadoDe(transaccionId)).toBe(EstadoTransaccion.PENDIENTE);

      base.mockRestore();
      expect(await volver(ruta, tokenPasarela)).toMatch(deSiempre);
      expect(await estadoDe(transaccionId)).toBe(EstadoTransaccion.AUTORIZADA);
      expect(await loPagado(ruta)).toBe(true);
      // Un solo `commit` en total.
      expect(pasarela.confirmaciones).toEqual([tokenPasarela]);
    },
  );

  it.each(RETORNOS)(
    '**%s: si Webpay tarda más de 8 segundos, llega a la página y el pago se registra igual** (C5)',
    async (_, ruta, deSiempre) => {
      const { transaccionId, tokenPasarela } = await unPagoPara(ruta);
      const confirmar = pasarela.confirmar.bind(
        pasarela,
      ) as PasarelaFake['confirmar'];
      const espera = new Promise<void>((listo) => (responder = listo));
      jest.spyOn(pasarela, 'confirmar').mockImplementation(async (token) => {
        await espera;
        return confirmar(token);
      });
      acortarElPlazo();

      expect(await volver(ruta, tokenPasarela)).toBe(laPagina(tokenPasarela));
      expect(await estadoDe(transaccionId)).toBe(EstadoTransaccion.PENDIENTE);

      // Webpay responde al fin, sin que nadie haya vuelto.
      responder();
      for (let i = 0; i < 50; i++) {
        if ((await estadoDe(transaccionId)) !== EstadoTransaccion.PENDIENTE)
          break;
        await new Promise((sigue) => setTimeout(sigue, 20));
      }
      expect(await estadoDe(transaccionId)).toBe(EstadoTransaccion.AUTORIZADA);
      expect(pasarela.confirmaciones).toEqual([tokenPasarela]);
      expect(await volver(ruta, tokenPasarela)).toMatch(deSiempre);
    },
  );

  /** T445 (C8). Volver tarde, con otro monto o sin nada que pagar: la verdad, y en los cuatro. */
  describe.each(RETORNOS)('%s, sin final feliz', (_, ruta) => {
    const vencer = (id: number) =>
      prisma.transaccion.update({
        where: { id },
        data: { estado: EstadoTransaccion.EXPIRADA },
      });

    it('**volvió tarde y está cobrado: en revisión, y no «rechazado»**', async () => {
      const { transaccionId, tokenPasarela } = await unPagoPara(ruta);
      await pasarela.confirmar(tokenPasarela);
      await vencer(transaccionId);

      expect(await volver(ruta, tokenPasarela)).toBe(laPagina(tokenPasarela));
      expect(
        await prisma.transaccion.findUniqueOrThrow({
          where: { id: transaccionId },
        }),
      ).toMatchObject({
        estado: EstadoTransaccion.EXPIRADA,
        requiereRevision: true,
      });
    });

    it('**volvió tarde y Webpay confirma que no cobró: se acabó el tiempo**', async () => {
      const { transaccionId, tokenPasarela } = await unPagoPara(ruta);
      await vencer(transaccionId);

      const deUna = `http://localhost:4200/pagos/estado?cobro=no#${tokenPasarela}`;
      expect(await volver(ruta, tokenPasarela)).toBe(deUna);
      // Recargar dice lo mismo.
      expect(await volver(ruta, tokenPasarela)).toBe(deUna);
    });

    it('**el monto no cuadra: en revisión, y no «confirmada»**', async () => {
      pasarela.montoReportado = 1;
      const { tokenPasarela } = await unPagoPara(ruta);

      expect(await volver(ruta, tokenPasarela)).toBe(laPagina(tokenPasarela));
      expect(await volver(ruta, tokenPasarela)).toBe(laPagina(tokenPasarela));
    });

    it('**se cobró y ya no había nada que pagar: en revisión**', async () => {
      const { tokenPasarela } = await unPagoPara(ruta);
      const confirmacion = app.get(ConfirmacionService);
      const confirmar = confirmacion.confirmar.bind(
        confirmacion,
      ) as ConfirmacionService['confirmar'];
      jest
        .spyOn(confirmacion, 'confirmar')
        .mockImplementation((token) =>
          confirmar(token, () => Promise.resolve(false)),
        );

      expect(await volver(ruta, tokenPasarela)).toBe(laPagina(tokenPasarela));
    });

    it('un rechazo de verdad sigue en su pantalla de siempre', async () => {
      pasarela.respuesta = 'RECHAZADA';
      const { tokenPasarela } = await unPagoPara(ruta);

      expect(await volver(ruta, tokenPasarela)).not.toContain('/pagos/estado');
    });
  });

  it.each(['/api/cuotas/retorno', '/api/torneos/inscripciones/retorno'])(
    'un token que no es nuestro no es un JSON: %s',
    async (ruta) => {
      expect(await volver(ruta, 'inventado')).toBe(laPagina('inventado'));
    },
  );

  it('lo que falló queda en el registro, y sin el token', async () => {
    const registro = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const { tokenPasarela } = await unPagoPara('/api/cuotas/retorno');
    jest
      .spyOn(prisma, '$transaction')
      .mockRejectedValue(new Error('la base se cayó'));

    await volver('/api/cuotas/retorno', tokenPasarela);

    const dicho = JSON.stringify(registro.mock.calls);
    expect(dicho).toContain('la base se cayó');
    expect(dicho).not.toContain(tokenPasarela);
  });

  it('un token con signos viaja codificado en el fragmento', async () => {
    expect(await volver('/api/cuotas/retorno', 'a b#c')).toBe(
      laPagina('a%20b%23c'),
    );
  });
});
