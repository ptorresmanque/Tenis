import { Test, TestingModule } from '@nestjs/testing';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';

import { AppModule } from '../src/app.module';
import type { DuracionMin } from '../src/catalogo-canchas/bloques';
import { horaDeReloj, instanteEnElClub } from '../src/comun/tiempo';
import {
  ConceptoPago,
  DuracionesSocioPico,
  EstadoReserva,
  EstadoTransaccion,
  MotivoBloqueo,
  PrismaClient,
  Superficie,
} from '../src/generated/prisma/client';
import { MINUTOS_PARA_EXPIRAR } from '../src/pagos/expiracion';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  type BloqueConEstado,
  DisponibilidadPublicaService,
} from '../src/reservas/disponibilidad-publica.service';
import { EventosDeReserva } from '../src/reservas/eventos';
import { sembrarCatalogo } from '../prisma/seed-catalogo';
import { pasanLosSegundos } from './pasan-los-segundos';

/**
 * T431. El día entero se lee con una sentencia por tabla, y responde lo mismo que antes
 * (`SPEC-consentimiento-y-carga.md` § Módulo `disponibilidad`, DI1 y DI2).
 *
 * Lo esperado se capturó con el código de antes, que leía cancha por cancha: es lo que
 * delata una grilla que muestre libre una hora tomada.
 */
describe('La grilla del día: una lectura para todas las canchas', () => {
  let modulo: TestingModule;
  let prisma: PrismaClient;
  let servicio: DisponibilidadPublicaService;
  let configuracionDeAntes: {
    topeCanchasConLuz: number | null;
    topeCanchasConLuzDesde: string;
    duracionesSocioPico: DuracionesSocioPico;
  };
  /** Las sentencias que llegaron a la base desde que se vació. */
  let sentencias: string[] = [];

  const PREFIJO = 'Cancha T431';
  // Un lunes que ningún otro test usa: el tope de luz mira todas las canchas.
  const DIA = '2041-06-17';
  const a = (hora: string) => instanteEnElClub(DIA, hora);

  const borrar = async () => {
    await prisma.transaccion.deleteMany({
      where: { referencia: { startsWith: 'T431' } },
    });
    await prisma.cancha.deleteMany({
      where: { nombre: { startsWith: PREFIJO } },
    });
  };

  const cancha = async (
    letra: string,
    horario: [string, string] | null,
    iluminacion: boolean,
  ) => {
    const { id } = await prisma.cancha.create({
      data: {
        nombre: `${PREFIJO} ${letra}`,
        superficie: Superficie.CEMENTO,
        iluminacion,
        orden: 900,
        horarios: horario
          ? {
              create: {
                diaSemana: 1,
                horaApertura: horario[0],
                horaCierre: horario[1],
              },
            }
          : undefined,
        franjas: {
          create: [
            {
              horaDesde: '08:00',
              horaHasta: '19:00',
              montoClp: 12000,
              montoClp90: 16000,
              vigenteDesde: new Date('2026-01-01'),
            },
            // En prime la hora y media no se vende al no socio.
            {
              horaDesde: '19:00',
              horaHasta: '24:00',
              esPico: true,
              montoClp: 18000,
              vigenteDesde: new Date('2026-01-01'),
            },
          ],
        },
      },
      select: { id: true },
    });

    return id;
  };

  const bloqueo = (
    canchaId: number,
    desde: string,
    hasta: string,
    motivo: MotivoBloqueo,
  ) =>
    prisma.bloqueo.create({
      data: { canchaId, inicio: a(desde), fin: a(hasta), motivo },
    });

  /** Una reserva y, si espera el pago, su transacción: hace cuántos minutos y en qué estado. */
  const reserva = async (
    canchaId: number,
    desde: string,
    hasta: string,
    pago?: { hace: number; estado: EstadoTransaccion },
  ) => {
    const folio = `T4${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const { id } = await prisma.reserva.create({
      data: {
        folio,
        canchaId,
        inicio: a(desde),
        fin: a(hasta),
        estado: pago ? EstadoReserva.PENDIENTE_PAGO : EstadoReserva.CONFIRMADA,
        nombre: 'Visitante de prueba',
        email: 'visitante@ejemplo.cl',
        telefono: '56900000000',
      },
      select: { id: true },
    });

    if (pago) {
      await prisma.transaccion.create({
        data: {
          referencia: `T431${folio}`,
          concepto: ConceptoPago.RESERVA,
          conceptoId: id,
          montoClp: 12000,
          pasarela: 'doble',
          estado: pago.estado,
          creadaEn: new Date(Date.now() - pago.hace * 60_000),
        },
      });
    }

    return id;
  };

  const VENCIDO = {
    hace: MINUTOS_PARA_EXPIRAR + 1,
    estado: EstadoTransaccion.PENDIENTE,
  };

  /** El día con todo lo que puede cambiar una celda. Devuelve la reserva de las 14:00. */
  const armarElDia = async () => {
    const A = await cancha('A', ['08:00', '22:00'], true);
    const B = await cancha('B', ['09:00', '23:00'], true);
    const C = await cancha('C', ['08:00', '22:00'], true);
    const D = await cancha('D', null, false); // Con el horario general del club.
    await cancha('E', ['08:00', '08:00'], true); // Ese día no ofrece nada.

    await bloqueo(A, '10:00', '11:00', MotivoBloqueo.MANTENCION);
    const laDeLas14 = await reserva(A, '14:00', '15:00');
    await reserva(A, '16:00', '17:30', {
      hace: 1,
      estado: EstadoTransaccion.PENDIENTE,
    });
    // La expiró otra consulta, pero nadie liberó la hora.
    await reserva(A, '08:00', '09:00', {
      hace: MINUTOS_PARA_EXPIRAR + 1,
      estado: EstadoTransaccion.EXPIRADA,
    });

    await bloqueo(B, '19:00', '20:00', MotivoBloqueo.CLASE);
    await reserva(C, '19:00', '20:30');
    await reserva(C, '11:00', '12:00', VENCIDO);
    await reserva(D, '12:00', '13:00');

    return laDeLas14;
  };

  const reloj = (instante: Date) =>
    horaDeReloj((instante.getTime() - a('00:00').getTime()) / 60_000);

  /** Los bloques en una línea por tramo de inicios que dicen lo mismo. */
  const enLineas = (bloques: BloqueConEstado[]) => {
    const lineas: string[] = [];
    let anterior = '';

    for (const b of bloques) {
      const dice = [
        b.bloqueado ? `bloqueada ${b.motivoBloqueo}` : null,
        b.topeDeLuz ? 'sin luz' : b.reservado ? 'tomada' : null,
        `$${b.montoClp}`,
        b.esPico ? 'prime' : b.tocaPico ? 'toca prime' : null,
        b.socioPuede ? null : 'socio no',
      ]
        .filter(Boolean)
        .join(' · ');

      if (dice !== anterior) lineas.push(`${reloj(b.inicio)} ${dice}`);
      anterior = dice;
    }

    if (bloques.length > 0) {
      const ultimo = bloques[bloques.length - 1];
      lineas.push(`${reloj(ultimo.inicio)}–${reloj(ultimo.fin)} es el último`);
    }

    return lineas;
  };

  const elDia = async (duracionMin: DuracionMin, excluyendo?: number) =>
    Object.fromEntries(
      (await servicio.delDia(DIA, duracionMin, excluyendo))
        .filter(({ cancha }) => cancha.nombre.startsWith(PREFIJO))
        .map(({ cancha, bloques }) => [
          cancha.nombre.slice(-1),
          enLineas(bloques),
        ]),
    );

  beforeAll(async () => {
    // El mismo cliente de la API, más el registro de sentencias.
    const url = new URL(process.env.DATABASE_URL!);
    const conRegistro = new PrismaClient({
      adapter: new PrismaMariaDb({
        host: url.hostname,
        port: Number(url.port || 3306),
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        database: url.pathname.slice(1),
        connectionLimit: 5,
      }),
      log: [{ emit: 'event', level: 'query' }],
    });
    conRegistro.$on('query', (evento) => sentencias.push(evento.query));
    prisma = conRegistro;

    modulo = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    servicio = modulo.get(DisponibilidadPublicaService);

    await sembrarCatalogo(prisma);
    configuracionDeAntes = await prisma.configuracionClub.findUniqueOrThrow({
      where: { id: 1 },
      select: {
        topeCanchasConLuz: true,
        topeCanchasConLuzDesde: true,
        duracionesSocioPico: true,
      },
    });
    await prisma.configuracionClub.update({
      where: { id: 1 },
      data: {
        topeCanchasConLuz: 2,
        topeCanchasConLuzDesde: '19:00',
        duracionesSocioPico: DuracionesSocioPico.UNA_HORA,
      },
    });
  });

  beforeEach(async () => {
    await borrar();
    pasanLosSegundos();
  });

  afterAll(async () => {
    await borrar();
    await prisma.configuracionClub.update({
      where: { id: 1 },
      data: configuracionDeAntes,
    });
    await modulo.close();
    await prisma.$disconnect();
  });

  it('**1 hora: cada celda dice lo mismo que leyendo cancha por cancha**', async () => {
    await armarElDia();

    expect(await elDia(60)).toEqual({
      A: [
        '08:00 $12000',
        '09:30 bloqueada MANTENCION · $12000',
        '11:00 $12000',
        '13:30 tomada · $0',
        '15:00 $12000',
        '15:30 tomada · $0',
        '17:30 $12000',
        '18:30 sin luz · $0 · toca prime',
        '19:00 sin luz · $0 · prime',
        '20:00 $18000 · prime',
        '21:00–22:00 es el último',
      ],
      B: [
        '09:00 $12000',
        '18:30 bloqueada CLASE · $12000 · toca prime',
        '19:00 bloqueada CLASE · $18000 · prime',
        '20:00 $18000 · prime',
        '22:00–23:00 es el último',
      ],
      C: [
        '08:00 $12000',
        '18:30 tomada · $0 · toca prime',
        '19:00 tomada · $0 · prime',
        '20:30 $18000 · prime',
        '21:00–22:00 es el último',
      ],
      D: [
        '08:00 $12000',
        '11:30 tomada · $0',
        '13:00 $12000',
        '18:30 $12000 · toca prime',
        '19:00 $18000 · prime',
        '21:00–22:00 es el último',
      ],
      E: [],
    });
  });

  it('**1 hora y media: cada celda dice lo mismo que leyendo cancha por cancha**', async () => {
    await armarElDia();

    expect(await elDia(90)).toEqual({
      A: [
        '08:00 $16000',
        '09:00 bloqueada MANTENCION · $16000',
        '11:00 $16000',
        '13:00 tomada · $0',
        '17:30 $16000',
        '18:00 sin luz · $0 · toca prime · socio no',
        '19:00 sin luz · $0 · prime · socio no',
        '20:00 $null · prime · socio no',
        '20:30–22:00 es el último',
      ],
      B: [
        '09:00 $16000',
        '18:00 bloqueada CLASE · $16000 · toca prime · socio no',
        '19:00 bloqueada CLASE · $null · prime · socio no',
        '20:00 $null · prime · socio no',
        '21:30–23:00 es el último',
      ],
      C: [
        '08:00 $16000',
        '18:00 tomada · $0 · toca prime · socio no',
        '19:00 tomada · $0 · prime · socio no',
        '20:30 $null · prime · socio no',
        '20:30–22:00 es el último',
      ],
      D: [
        '08:00 $16000',
        '11:00 tomada · $0',
        '13:00 $16000',
        '18:00 $16000 · toca prime · socio no',
        '19:00 $null · prime · socio no',
        '20:30–22:00 es el último',
      ],
      E: [],
    });
  });

  it('al mover una reserva, su propia hora se ve libre y el resto no cambia', async () => {
    const laDeLas14 = await armarElDia();
    const { A: _, ...lasDemas } = await elDia(60);
    const moviendo = await elDia(60, laDeLas14);

    expect(moviendo).toEqual({
      ...lasDemas,
      A: [
        '08:00 $12000',
        '09:30 bloqueada MANTENCION · $12000',
        '11:00 $12000',
        '15:30 tomada · $0',
        '17:30 $12000',
        '18:30 sin luz · $0 · toca prime',
        '19:00 sin luz · $0 · prime',
        '20:00 $18000 · prime',
        '21:00–22:00 es el último',
      ],
    });
  });

  it('**un pago abandonado deja de contar para el tope de luz en la misma consulta que lo libera**', async () => {
    await cancha('A', ['08:00', '22:00'], true);
    const B = await cancha('B', ['08:00', '22:00'], true);
    const C = await cancha('C', ['08:00', '22:00'], true);
    await reserva(B, '20:00', '21:00');
    await reserva(C, '20:00', '21:00', VENCIDO);

    // Con la C encendida, el tope de 2 dejaría la A sin luz a las 20:00.
    expect((await elDia(60)).A.join()).not.toContain('sin luz');
  });

  it('**10 sentencias o menos, con una cancha o con seis (DI1)**', async () => {
    // Con lo más caro de un día normal: toca barrer, el tope de luz está encendido y hay
    // alguien pagando.
    const contar = async () => {
      pasanLosSegundos();
      sentencias = [];
      await servicio.delDia(DIA);
      return sentencias.length;
    };

    const id = await cancha('1', ['08:00', '22:00'], true);
    await reserva(id, '10:00', '11:00', {
      hace: 1,
      estado: EstadoTransaccion.PENDIENTE,
    });
    const conUna = await contar();
    for (let n = 2; n <= 6; n++) {
      await cancha(String(n), ['08:00', '22:00'], true);
    }

    expect(conUna).toBeGreaterThan(0);
    expect(conUna).toBeLessThanOrEqual(10);
    expect(await contar()).toBe(conUna);
  });

  it('**un pago recién vencido se libera cuando vuelve a tocar, y no antes**', async () => {
    const id = await cancha('A', ['08:00', '22:00'], true);
    await elDia(60); // Este barre.
    await reserva(id, '10:00', '11:00', VENCIDO);

    expect((await elDia(60)).A.join()).toContain('tomada');
    pasanLosSegundos();
    expect((await elDia(60)).A.join()).not.toContain('tomada');
  });

  it('**dos consultas a la vez liberan la hora una sola vez (DI5)**', async () => {
    const id = await cancha('A', ['08:00', '22:00'], true);
    const vencida = await reserva(id, '10:00', '11:00', VENCIDO);
    let avisos = 0;
    const suscripcion = modulo
      .get(EventosDeReserva)
      .flujo.subscribe(() => avisos++);

    const grillas = await Promise.all([elDia(60), elDia(60)]);
    suscripcion.unsubscribe();

    for (const { A } of grillas) expect(A.join()).not.toContain('tomada');
    expect(avisos).toBe(1);
    expect(
      await prisma.reserva.findUniqueOrThrow({ where: { id: vencida } }),
    ).toMatchObject({ estado: EstadoReserva.EXPIRADA });
  });
});
