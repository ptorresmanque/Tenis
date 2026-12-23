import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import {
  ConceptoPago,
  EstadoReserva,
  EstadoSocio,
  EstadoTransaccion,
  MotivoBloqueo,
  Superficie,
} from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { EventosDeReserva } from '../src/reservas/eventos';
import { ReservaRepository } from '../src/reservas/reserva.repository';
import { CASILLA_MARCADA } from './casilla';

/**
 * T26. El día del club, como lo mira quien atiende el mesón.
 *
 * Acá sí van los datos de contacto: es el único lugar del sistema donde el teléfono
 * de quien reservó tiene que verse, porque el club llama cuando se suspende una hora
 * por lluvia. La grilla pública, en cambio, no dice ni quién reservó.
 */
describe('GET /api/admin/reservas', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let canchaId: number;
  let cookieAdmin: string;
  let cookieSocio: string;

  const NOMBRE_CANCHA = 'Cancha T26';
  const DOMINIO = '@t26.ejemplo.cl';
  const CONTRASENA = 'una-contrasena-larga-2026';
  // Lunes de agosto, club en UTC-4: las 10:00 y las 11:00 del reloj del club.
  const DIA = '2026-08-17';
  const A_LAS_10 = '2026-08-17T14:00:00.000Z';
  const A_LAS_11 = '2026-08-17T15:00:00.000Z';

  const crearCuenta = async (sufijo: string, esAdmin: boolean) => {
    await request(app.getHttpServer())
      .post('/api/auth/registro')
      .send({
        ...CASILLA_MARCADA,
        email: `${sufijo}${DOMINIO}`,
        contrasena: CONTRASENA,
        nombre: `Persona ${sufijo}`,
        apellido: 'De prueba',
      });

    const usuario = await prisma.usuario.update({
      where: { email: `${sufijo}${DOMINIO}` },
      data: { esAdmin },
      select: { id: true },
    });

    const respuesta = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: `${sufijo}${DOMINIO}`, contrasena: CONTRASENA });

    return {
      usuarioId: usuario.id,
      cookie: (respuesta.headers['set-cookie'] as unknown as string[])[0],
    };
  };

  const pedirElDia = (fecha = DIA, cookie = cookieAdmin) =>
    request(app.getHttpServer())
      .get('/api/admin/reservas')
      .query({ fecha })
      .set('Cookie', cookie);

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication();
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.cancha.deleteMany({
      where: { nombre: { startsWith: NOMBRE_CANCHA } },
    });
    await prisma.usuario.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });
    await app.close();
  });

  beforeEach(async () => {
    await prisma.cancha.deleteMany({
      where: { nombre: { startsWith: NOMBRE_CANCHA } },
    });
    await prisma.usuario.deleteMany({
      where: { email: { endsWith: DOMINIO } },
    });

    const cancha = await prisma.cancha.create({
      data: { nombre: NOMBRE_CANCHA, superficie: Superficie.ARCILLA },
      select: { id: true },
    });
    canchaId = cancha.id;

    cookieAdmin = (await crearCuenta('admin', true)).cookie;
    cookieSocio = (await crearCuenta('socio', false)).cookie;
  });

  it('lista las reservas del día con a quién llamar', async () => {
    await prisma.reserva.create({
      data: {
        folio: 'T26AAA1',
        canchaId,
        inicio: new Date(A_LAS_10),
        fin: new Date(A_LAS_11),
        estado: EstadoReserva.CONFIRMADA,
        nombre: 'Visitante Uno',
        email: `visitante${DOMINIO}`,
        telefono: '+56911112222',
      },
    });

    const respuesta = await pedirElDia();

    expect(respuesta.status).toBe(200);
    expect(respuesta.body).toHaveLength(1);
    expect((respuesta.body as unknown[])[0]).toMatchObject({
      folio: 'T26AAA1',
      cancha: NOMBRE_CANCHA,
      // El tablero de la agenda ubica la reserva por el id de su cancha (T269).
      canchaId,
      nombre: 'Visitante Uno',
      // El teléfono es el punto del panel: por lluvia o mantención, el club llama.
      telefono: '+56911112222',
      estado: EstadoReserva.CONFIRMADA,
      esSocio: false,
    });
  });

  it('trae con quién juega cada socio', async () => {
    // Lo que el club mira en el mesón: quién viene y con quién. Sin esto, el panel
    // muestra una hora a nombre de alguien y cuatro personas entrando a la cancha.
    const usuario = await prisma.usuario.findUniqueOrThrow({
      where: { email: `socio${DOMINIO}` },
      select: { id: true },
    });
    const socio = await prisma.socio.create({
      data: {
        usuarioId: usuario.id,
        numeroSocio: 'T26-001',
        estado: EstadoSocio.ACTIVO,
        fechaIngreso: new Date('2026-01-01'),
        alDiaHasta: new Date('2027-01-01'),
      },
      select: { id: true },
    });

    await prisma.reserva.create({
      data: {
        folio: 'T26BBB2',
        canchaId,
        inicio: new Date(A_LAS_10),
        fin: new Date(A_LAS_11),
        estado: EstadoReserva.CONFIRMADA,
        socioId: socio.id,
        nombre: 'Persona socio',
        email: `socio${DOMINIO}`,
        telefono: '',
        acompanantes: { create: { nombre: 'Ana Invitada' } },
      },
    });

    const respuesta = await pedirElDia();

    expect((respuesta.body as { esSocio: boolean }[])[0]).toMatchObject({
      esSocio: true,
      acompanantes: ['Ana Invitada'],
    });
  });

  it('ordena por hora de inicio', async () => {
    // El panel se lee de arriba abajo mientras la gente llega.
    for (const [folio, inicio] of [
      ['T26TARDE', A_LAS_11],
      ['T26TEMPR', A_LAS_10],
    ]) {
      await prisma.reserva.create({
        data: {
          folio,
          canchaId,
          inicio: new Date(inicio),
          fin: new Date(new Date(inicio).getTime() + 3_600_000),
          estado: EstadoReserva.CONFIRMADA,
          nombre: 'Alguien',
          email: `visitante${DOMINIO}`,
          telefono: '',
        },
      });
    }

    const respuesta = await pedirElDia();

    expect((respuesta.body as { folio: string }[]).map((r) => r.folio)).toEqual(
      ['T26TEMPR', 'T26TARDE'],
    );
  });

  it('no muestra las canceladas ni las de otro día', async () => {
    await prisma.reserva.create({
      data: {
        folio: 'T26CANC',
        canchaId,
        inicio: new Date(A_LAS_10),
        fin: new Date(A_LAS_11),
        estado: EstadoReserva.CANCELADA,
        nombre: 'Se arrepintió',
        email: `visitante${DOMINIO}`,
        telefono: '',
      },
    });
    await prisma.reserva.create({
      data: {
        folio: 'T26OTRO',
        canchaId,
        inicio: new Date('2026-08-18T14:00:00.000Z'),
        fin: new Date('2026-08-18T15:00:00.000Z'),
        estado: EstadoReserva.CONFIRMADA,
        nombre: 'Mañana',
        email: `visitante${DOMINIO}`,
        telefono: '',
      },
    });

    expect((await pedirElDia()).body).toEqual([]);
  });

  it('muestra la que está esperando el pago, marcada como tal', async () => {
    // El bloque está tomado y el club tiene que saberlo, pero también que puede
    // caerse: es la diferencia entre una cancha vendida y una en veremos.
    await prisma.reserva.create({
      data: {
        folio: 'T26PEND',
        canchaId,
        inicio: new Date(A_LAS_10),
        fin: new Date(A_LAS_11),
        estado: EstadoReserva.PENDIENTE_PAGO,
        nombre: 'Pagando',
        email: `visitante${DOMINIO}`,
        telefono: '',
      },
    });

    expect((await pedirElDia()).body).toMatchObject([
      { estado: EstadoReserva.PENDIENTE_PAGO },
    ]);
  });

  it('el día se lee en la hora del club, no en UTC', async () => {
    // Las 22:00 del lunes en Santiago son las 02:00Z del martes. Cortando el día por
    // UTC, la hora de la noche —la más disputada— desaparece del panel del lunes y
    // aparece en el del martes, cuando ya se jugó.
    await prisma.reserva.create({
      data: {
        folio: 'T26NOCHE',
        canchaId,
        inicio: new Date('2026-08-18T02:00:00.000Z'),
        fin: new Date('2026-08-18T03:00:00.000Z'),
        estado: EstadoReserva.CONFIRMADA,
        nombre: 'De noche',
        email: `visitante${DOMINIO}`,
        telefono: '',
      },
    });

    expect((await pedirElDia()).body).toMatchObject([{ folio: 'T26NOCHE' }]);
  });

  describe('avisos en vivo', () => {
    /** El primer aviso que llegue, o null si no llega ninguno en medio segundo. */
    const esperarAviso = (): Promise<{ fecha: string } | null> =>
      new Promise((resolver) => {
        const suscripcion = app
          .get(EventosDeReserva)
          .flujo.subscribe((cambio) => {
            clearTimeout(reloj);
            suscripcion.unsubscribe();
            resolver(cambio);
          });

        const reloj = setTimeout(() => {
          suscripcion.unsubscribe();
          resolver(null);
        }, 500);
      });

    it('crear una reserva avisa, con el día del club al que pertenece', async () => {
      // Sin esto el panel muestra el día de ayer hasta que alguien recarga, que es
      // justo lo que el criterio 2 de `SPEC.md` pide que no pase.
      const aviso = esperarAviso();

      await app.get(ReservaRepository).crear({
        canchaId,
        inicio: new Date(A_LAS_10),
        fin: new Date(A_LAS_11),
        esPico: false,
        estado: EstadoReserva.CONFIRMADA,
        nombre: 'Visitante',
        email: `visitante${DOMINIO}`,
        telefono: '',
      });

      expect(await aviso).toEqual({ fecha: DIA });
    });

    it('cancelar también avisa: la hora vuelve a estar libre', async () => {
      const reserva = await app.get(ReservaRepository).crear({
        canchaId,
        inicio: new Date(A_LAS_10),
        fin: new Date(A_LAS_11),
        esPico: false,
        estado: EstadoReserva.CONFIRMADA,
        nombre: 'Visitante',
        email: `visitante${DOMINIO}`,
        telefono: '',
      });

      const aviso = esperarAviso();
      await app.get(ReservaRepository).cancelar(reserva.id);

      expect(await aviso).toEqual({ fecha: DIA });
    });

    // El aviso al confirmarse un pago se prueba en `reservas-no-socio.spec.ts`, que es
    // donde el flujo con la pasarela ya está montado de punta a punta.

    it('la hora de la noche avisa por su día del club, no por el UTC', async () => {
      // Las 22:00 del lunes son las 02:00Z del martes. Con el día en UTC, el panel
      // abierto en el lunes no se enteraría de la reserva que acaba de entrar.
      const aviso = esperarAviso();

      await app.get(ReservaRepository).crear({
        canchaId,
        inicio: new Date('2026-08-18T02:00:00.000Z'),
        fin: new Date('2026-08-18T03:00:00.000Z'),
        esPico: false,
        estado: EstadoReserva.CONFIRMADA,
        nombre: 'De noche',
        email: `visitante${DOMINIO}`,
        telefono: '',
      });

      expect(await aviso).toEqual({ fecha: DIA });
    });
  });

  it('un socio no entra al panel', async () => {
    expect((await pedirElDia(DIA, cookieSocio)).status).toBe(403);
  });

  it('sin sesión tampoco', async () => {
    const respuesta = await request(app.getHttpServer())
      .get('/api/admin/reservas')
      .query({ fecha: DIA });

    expect(respuesta.status).toBe(401);
  });

  it('una fecha ilegible se rechaza con 400 y no con 500', async () => {
    expect((await pedirElDia('30-02-2026')).status).toBe(400);
  });

  /**
   * T270. El tablero de la agenda dibuja lo cerrado con su rango exacto: deducirlo de los
   * bloques de una hora que empiezan cada media hora marcaría cerrada la media hora de
   * antes. Las clases no vienen: la agenda ya las trae con su profesor.
   */
  /**
   * T387 (`SPEC-panel.md` § Reservas del panel, RD1 y asunción 6). Cada reserva dice cómo
   * se paga, con palabras en el tablero; lo que dijo Webpay va solo en la ficha, al admin.
   */
  describe('el pago de cada reserva (T387)', () => {
    /** Una reserva a las 10:00 del día, con lo que cada caso necesite. */
    const unaReserva = (
      folio: string,
      parche: { estado?: EstadoReserva; socioId?: number } = {},
      inicio = new Date(A_LAS_10),
    ) =>
      prisma.reserva.create({
        data: {
          folio,
          canchaId,
          inicio,
          fin: new Date(inicio.getTime() + 60 * 60 * 1000),
          estado: parche.estado ?? EstadoReserva.CONFIRMADA,
          socioId: parche.socioId,
          nombre: `Titular ${folio}`,
          email: `visitante${DOMINIO}`,
          telefono: '',
        },
        select: { id: true, inicio: true },
      });

    const suPago = (
      reserva: { id: number; inicio: Date },
      estado: EstadoTransaccion,
    ) =>
      prisma.transaccion.create({
        data: {
          referencia: `T387-${reserva.id}-${estado}-${Date.now()}`,
          concepto: ConceptoPago.RESERVA,
          conceptoId: reserva.id,
          montoClp: 12000,
          pasarela: 'webpay',
          estado,
          tokenPasarela: `token-t387-${reserva.id}-${estado}`,
          codigoAutorizacion:
            estado === EstadoTransaccion.AUTORIZADA ? '1213' : null,
          ultimosDigitos: '6623',
          inicioBloqueOriginal: reserva.inicio,
          confirmadaEn: new Date(),
        },
      });

    const pagoDe = async (folio: string) =>
      ((await pedirElDia()).body as { folio: string; pago: string }[]).find(
        (fila) => fila.folio === folio,
      )?.pago;

    it('**la del socio no se cobra**', async () => {
      const usuario = await prisma.usuario.findUniqueOrThrow({
        where: { email: `socio${DOMINIO}` },
        select: { id: true },
      });
      const socio = await prisma.socio.create({
        data: {
          usuarioId: usuario.id,
          numeroSocio: 'T387-001',
          estado: EstadoSocio.ACTIVO,
          fechaIngreso: new Date('2026-01-01'),
          alDiaHasta: new Date('2027-01-01'),
        },
        select: { id: true },
      });
      await unaReserva('T387SOC', { socioId: socio.id });

      expect(await pagoDe('T387SOC')).toBe('SIN_COBRO');
    });

    it('**la que espera la vuelta de Webpay dice que espera**', async () => {
      const reserva = await unaReserva('T387ESP', {
        estado: EstadoReserva.PENDIENTE_PAGO,
      });
      await suPago(reserva, EstadoTransaccion.PENDIENTE);

      expect(await pagoDe('T387ESP')).toBe('ESPERANDO');
    });

    it('**la pagada en línea lo dice**', async () => {
      const reserva = await unaReserva('T387LIN');
      await suPago(reserva, EstadoTransaccion.AUTORIZADA);

      expect(await pagoDe('T387LIN')).toBe('EN_LINEA');
    });

    it('**la del visitante sin ningún pago autorizado se paga en el mesón**', async () => {
      await unaReserva('T387MES');
      // Un intento rechazado no la hace «pagada en línea».
      const otra = await unaReserva('T387REC', {}, new Date(A_LAS_11));
      await suPago(otra, EstadoTransaccion.RECHAZADA);

      expect(await pagoDe('T387MES')).toBe('EN_EL_MESON');
      expect(await pagoDe('T387REC')).toBe('EN_EL_MESON');
    });

    describe('GET /api/admin/reservas/:id/pagos', () => {
      const pedirSusPagos = (id: number, cookie = cookieAdmin) =>
        request(app.getHttpServer())
          .get(`/api/admin/reservas/${id}/pagos`)
          .set('Cookie', cookie);

      // En 2037: para que cancelar todavía devuelva, faltan más de 24 horas.
      const MAS_ADELANTE = new Date('2037-09-14T21:00:00.000Z');

      it('**trae lo que dijo Webpay de cada pago, y si cancelar lo devolvería**', async () => {
        const reserva = await unaReserva('T387FIC', {}, MAS_ADELANTE);
        await suPago(reserva, EstadoTransaccion.AUTORIZADA);

        const respuesta = await pedirSusPagos(reserva.id);

        expect(respuesta.status).toBe(200);
        expect(respuesta.body).toMatchObject({
          devolucionAlCancelar: true,
          pagos: [
            {
              montoClp: 12000,
              estado: EstadoTransaccion.AUTORIZADA,
              codigoAutorizacion: '1213',
              ultimosDigitos: '6623',
              requiereRevision: false,
            },
          ],
        });
      });

      it('**el token de la pasarela no sale nunca**', async () => {
        const reserva = await unaReserva('T387TOK', {}, MAS_ADELANTE);
        await suPago(reserva, EstadoTransaccion.AUTORIZADA);

        const respuesta = await pedirSusPagos(reserva.id);

        expect(respuesta.text).not.toContain('token-t387');
        expect(respuesta.text).not.toContain('tokenPasarela');
      });

      it('una reserva del día que ya pasó no se devolvería', async () => {
        const reserva = await unaReserva('T387PAS');
        await suPago(reserva, EstadoTransaccion.AUTORIZADA);

        expect((await pedirSusPagos(reserva.id)).body).toMatchObject({
          devolucionAlCancelar: false,
        });
      });

      it('sin pagos, la lista viene vacía y no hay nada que devolver', async () => {
        const reserva = await unaReserva('T387NAD', {}, MAS_ADELANTE);

        expect((await pedirSusPagos(reserva.id)).body).toEqual({
          pagos: [],
          devolucionAlCancelar: false,
        });
      });

      it('una reserva que no existe es 404, y un socio no entra: 403', async () => {
        await pedirSusPagos(999_999_999).expect(404);

        const reserva = await unaReserva('T387SOC2', {}, MAS_ADELANTE);
        await pedirSusPagos(reserva.id, cookieSocio).expect(403);
      });
    });
  });

  describe('los bloqueos del día (T270)', () => {
    const pedirBloqueos = (fecha = DIA, cookie = cookieAdmin) =>
      request(app.getHttpServer())
        .get('/api/admin/reservas/bloqueos')
        .query({ fecha })
        .set('Cookie', cookie);
    /** Los de la cancha de esta prueba: el endpoint trae los de todas, y otras dejan los suyos. */
    const deEstaCancha = (cuerpo: unknown) =>
      (cuerpo as { canchaId: number }[]).filter(
        (uno) => uno.canchaId === canchaId,
      );

    it('trae los del día con su rango exacto, y no los de clase', async () => {
      await prisma.bloqueo.createMany({
        data: [
          {
            canchaId,
            inicio: new Date(A_LAS_10),
            fin: new Date(A_LAS_11),
            motivo: MotivoBloqueo.MANTENCION,
          },
          {
            canchaId,
            inicio: new Date(A_LAS_11),
            fin: new Date('2026-08-17T16:00:00.000Z'),
            motivo: MotivoBloqueo.CLASE,
          },
          {
            canchaId,
            inicio: new Date('2026-08-18T14:00:00.000Z'),
            fin: new Date('2026-08-18T15:00:00.000Z'),
            motivo: MotivoBloqueo.TORNEO,
          },
        ],
      });

      const respuesta = await pedirBloqueos();

      expect(respuesta.status).toBe(200);
      expect(deEstaCancha(respuesta.body)).toEqual([
        {
          canchaId,
          inicio: A_LAS_10,
          fin: A_LAS_11,
          motivo: MotivoBloqueo.MANTENCION,
          descripcion: null,
        },
      ]);
    });

    it('uno de varios días también cuenta ese día', async () => {
      await prisma.bloqueo.create({
        data: {
          canchaId,
          inicio: new Date('2026-08-16T12:00:00.000Z'),
          fin: new Date('2026-08-19T02:00:00.000Z'),
          motivo: MotivoBloqueo.MANTENCION,
          descripcion: 'Cambio de carpeta',
        },
      });

      const respuesta = await pedirBloqueos();

      expect(deEstaCancha(respuesta.body)).toEqual([
        expect.objectContaining({ descripcion: 'Cambio de carpeta' }),
      ]);
    });

    it('un socio no los ve, y una fecha ilegible es 400', async () => {
      expect((await pedirBloqueos(DIA, cookieSocio)).status).toBe(403);
      expect((await pedirBloqueos('30-02-2026')).status).toBe(400);
    });
  });
});
