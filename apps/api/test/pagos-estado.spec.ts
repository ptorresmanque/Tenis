import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AppModule } from '../src/app.module';
import {
  ConceptoPago,
  EstadoTransaccion,
} from '../src/generated/prisma/client';
import { PasarelaFake } from '../src/pagos/adaptadores/pasarela.fake';
import { PagosService } from '../src/pagos/pagos.service';
import { PasarelaPago } from '../src/pagos/pasarela.port';
import { PrismaService } from '../src/prisma/prisma.service';

/** T443. Lo que lee `/pagos/estado` mientras un pago se termina de registrar (PR4, PR5, PR9). */
describe('GET /pagos/estado', () => {
  let app: INestApplication<App>;
  let pagos: PagosService;
  let pasarela: PasarelaFake;
  let prisma: PrismaService;

  const CONCEPTO_ID = 443_443;

  const limpiar = () =>
    prisma.transaccion.deleteMany({ where: { conceptoId: CONCEPTO_ID } });

  const unPago = (concepto: ConceptoPago) =>
    pagos.iniciar({
      concepto,
      conceptoId: CONCEPTO_ID,
      montoClp: 12000,
      urlRetorno: 'https://club.local/retorno',
    });

  const estado = (token?: string) =>
    request(app.getHttpServer())
      .get('/api/pagos/estado')
      .query(token === undefined ? {} : { token });

  beforeAll(async () => {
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
  });

  beforeEach(async () => {
    pasarela.reiniciar();
    await limpiar();
  });

  afterAll(async () => {
    await limpiar();
    await app.close();
  });

  it.each([
    [ConceptoPago.RESERVA, 'RESERVA', '/api/reservas/retorno'],
    [ConceptoPago.CUOTA, 'CUOTA', '/api/cuotas/retorno'],
    [
      ConceptoPago.INSCRIPCION_TORNEO,
      'INSCRIPCION_TORNEO',
      '/api/torneos/inscripciones/retorno',
    ],
  ])(
    '**%s: qué se pagó, cuánto, el código y a dónde volver, y nada más**',
    async (concepto, pagado, retorno) => {
      const { referencia, tokenPasarela } = await unPago(concepto);

      const respuesta = await estado(tokenPasarela).expect(200);

      // `toEqual` a propósito: un campo de más sería un dato de otra persona a la vista de
      // cualquiera con el enlace (PR9).
      expect(respuesta.body).toEqual({
        estado: 'POR_REGISTRAR',
        pagado,
        montoClp: 12000,
        codigo: referencia,
        retorno: `${retorno}?token_ws=${encodeURIComponent(tokenPasarela)}`,
      });
      expect(respuesta.headers['cache-control']).toBe('no-store');
    },
  );

  it('**el segundo pago de una reserva es la diferencia de un cambio, con su propio retorno**', async () => {
    const compra = await unPago(ConceptoPago.RESERVA);
    const diferencia = await unPago(ConceptoPago.RESERVA);

    expect(
      (await estado(diferencia.tokenPasarela).expect(200)).body,
    ).toMatchObject({
      pagado: 'CAMBIO_DE_RESERVA',
      retorno: `/api/reservas/retorno-diferencia?token_ws=${encodeURIComponent(diferencia.tokenPasarela)}`,
    });
    expect((await estado(compra.tokenPasarela).expect(200)).body).toMatchObject(
      { pagado: 'RESERVA' },
    );
  });

  it.each([
    [EstadoTransaccion.PENDIENTE, false, 'POR_REGISTRAR'],
    // Ya resueltos: su pantalla de siempre los cuenta, aunque haya pasado el minuto.
    [EstadoTransaccion.AUTORIZADA, false, 'REGISTRADO'],
    [EstadoTransaccion.ANULADA, false, 'REGISTRADO'],
    [EstadoTransaccion.AUTORIZADA, true, 'EN_REVISION'],
    [EstadoTransaccion.EXPIRADA, true, 'EN_REVISION'],
    // Vencido y sin marca no alcanza para decir «no te cobramos»: puede que falte consultarlo.
    [EstadoTransaccion.EXPIRADA, false, 'VENCIDO'],
    // Un rechazo sigue siendo un rechazo, con su pantalla de siempre.
    [EstadoTransaccion.RECHAZADA, true, 'REGISTRADO'],
  ])(
    '**%s, por revisar %s: %s** (T445)',
    async (guardado, requiereRevision, esperado) => {
      const { transaccionId, tokenPasarela } = await unPago(ConceptoPago.CUOTA);
      await prisma.transaccion.update({
        where: { id: transaccionId },
        data: { estado: guardado, requiereRevision },
      });

      const respuesta = await estado(tokenPasarela).expect(200);

      expect(respuesta.body).toMatchObject({ estado: esperado });
    },
  );

  it('**solo lee la base: no le pregunta nada a Webpay ni cambia el pago**', async () => {
    const { transaccionId, tokenPasarela } = await unPago(ConceptoPago.CUOTA);
    const antes = await prisma.transaccion.findUniqueOrThrow({
      where: { id: transaccionId },
    });

    await estado(tokenPasarela).expect(200);

    expect(pasarela.confirmaciones).toHaveLength(0);
    expect(pasarela.consultas).toHaveLength(0);
    expect(
      await prisma.transaccion.findUniqueOrThrow({
        where: { id: transaccionId },
      }),
    ).toEqual(antes);
  });

  it.each([['inventado'], [''], [undefined]])(
    '**un token que no existe (%s) responde 404**',
    async (token) => {
      // Un pago sin token no puede salir por preguntar sin token.
      await prisma.transaccion.create({
        data: {
          referencia: `T443-${Math.random().toString(36).slice(2, 12)}`,
          concepto: ConceptoPago.CUOTA,
          conceptoId: CONCEPTO_ID,
          montoClp: 1,
          pasarela: 'doble',
        },
      });

      const respuesta = await estado(token).expect(404);

      expect(respuesta.body).toMatchObject({ motivo: 'PAGO_DESCONOCIDO' });
    },
  );

  it('un token repetido en la dirección no rompe la consulta', async () => {
    await request(app.getHttpServer())
      .get('/api/pagos/estado?token=a&token=b')
      .expect(404);
  });
});
