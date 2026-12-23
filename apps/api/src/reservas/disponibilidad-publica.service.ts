import { Injectable } from '@nestjs/common';

import type { DuracionMin } from '../catalogo-canchas/bloques';
import {
  BloqueDisponible,
  CanchaPublica,
  DisponibilidadService,
} from '../catalogo-canchas/disponibilidad.service';
import {
  DuracionesSocioPico,
  EstadoReserva,
  EstadoTransaccion,
  Prisma,
} from '../generated/prisma/client';
import { limiteDeExpiracion } from '../pagos/expiracion';
import { ExpiracionService } from '../pagos/expiracion.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReservaRepository } from './reserva.repository';
import { duracionPermitidaEnPrime } from './cupo';
import { lucesDelDia, type OcupacionNueva } from './tope-de-luz';

/** Un bloque de la grilla, ya sabiendo si alguien lo tiene tomado. */
export interface BloqueConEstado extends BloqueDisponible {
  reservado: boolean;
  /**
   * La cancha está libre pero a esa hora ya no se puede encender (T207): el tope de
   * canchas con luz está lleno. Viaja con `reservado: true`, así la grilla pública la ve
   * tomada sin decir nada de la luz, y el mesón lee esto para explicar por qué.
   */
  topeDeLuz: boolean;
  /**
   * Si el socio puede tomar esta duración acá (T212): no, si toca prime y el club no le
   * permite esa duración en prime. La grilla del socio la esconde; la del visitante, no.
   */
  socioPuede: boolean;
}

/** Lo que la grilla necesita del día y no es de una cancha. */
interface LoDelDia {
  yaNoSeEnciende: (ocupacion: OcupacionNueva) => boolean;
  duracionesSocioPico: DuracionesSocioPico;
}

/** Una cancha con sus bloques del día, que es lo que dibuja la grilla. */
export interface GrillaDeCancha {
  cancha: CanchaPublica;
  bloques: BloqueConEstado[];
}

/** Estados en que una reserva ocupa la cancha. */
const ACTIVAS = [EstadoReserva.PENDIENTE_PAGO, EstadoReserva.CONFIRMADA];

/** Se está pagando, o la plata ya entró: la hora no se suelta. */
const PAGO_EN_PIE: EstadoTransaccion[] = [
  EstadoTransaccion.PENDIENTE,
  EstadoTransaccion.AUTORIZADA,
];

@Injectable()
export class DisponibilidadPublicaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogo: DisponibilidadService,
    private readonly expiracion: ExpiracionService,
    private readonly reservas: ReservaRepository,
  ) {}

  /**
   * El día entero: cada cancha activa con sus bloques.
   *
   * **Existe para ahorrar viajes, no para responder otra cosa.** La portada pedía
   * el catálogo y después una consulta por cancha: con ocho canchas eran nueve
   * viajes para pintar seis horas libres. Pasa por el mismo `conLasReservas()` que la
   * consulta suelta, así que las dos respuestas no pueden divergir: hay un test que lo
   * comprueba comparándolas.
   */
  async delDia(
    fecha: string,
    duracionMin: DuracionMin = 60,
    /** La reserva que se está moviendo: su hora no le ocupa la grilla a ella misma (T87). */
    excluyendo?: number,
  ): Promise<GrillaDeCancha[]> {
    const canchas = await this.catalogo.canchas();
    const bloques = await this.conLasReservas(
      await this.catalogo.deVarias(canchas, fecha, duracionMin),
      new Set(canchas.filter((c) => c.iluminacion).map((c) => c.id)),
      fecha,
      duracionMin,
      excluyendo,
    );

    return canchas.map((cancha) => ({
      cancha,
      bloques: bloques.get(cancha.id) ?? [],
    }));
  }

  /** Los bloques de una cancha en un día, con las reservas superpuestas. */
  async de(
    canchaId: number,
    fecha: string,
    duracionMin: DuracionMin = 60,
  ): Promise<BloqueConEstado[]> {
    const delCatalogo = await this.catalogo.de(canchaId, fecha, duracionMin);
    const conLuz = await this.prisma.cancha.findMany({
      where: { id: canchaId, iluminacion: true },
      select: { id: true },
    });
    const bloques = await this.conLasReservas(
      new Map([[canchaId, delCatalogo]]),
      new Set(conLuz.map((c) => c.id)),
      fecha,
      duracionMin,
    );

    return bloques.get(canchaId) ?? [];
  }

  /**
   * Superpone las reservas del día sobre los bloques de cada cancha.
   *
   * `catalogo-canchas` no sabe de reservas a propósito: calcula qué bloques existen y
   * cuánto valen. Juntarlos es de `reservas`, que es el único módulo que lee esa
   * tabla (`SPEC-reservas.md` § Contrato).
   *
   * Lee una vez para todas las canchas (T431), y en este orden: primero libera las horas
   * de los pagos abandonados y después mira qué está tomado y qué canchas tienen la luz
   * encendida. Al revés, una hora recién liberada seguiría contando.
   */
  private async conLasReservas(
    porCancha: Map<number, BloqueDisponible[]>,
    conLuz: ReadonlySet<number>,
    fecha: string,
    duracionMin: DuracionMin,
    excluyendo?: number,
  ): Promise<Map<number, BloqueConEstado[]>> {
    const abiertas = [...porCancha].filter(([, bloques]) => bloques.length > 0);

    if (abiertas.length === 0) return new Map();

    const canchaId = { in: abiertas.map(([id]) => id) };
    // De la primera apertura al último cierre, entre todas.
    const desde = new Date(
      Math.min(...abiertas.map(([, b]) => b[0].inicio.getTime())),
    );
    const hasta = new Date(
      Math.max(...abiertas.map(([, b]) => b[b.length - 1].fin.getTime())),
    );
    const delDia = { canchaId, inicio: { lt: hasta }, fin: { gt: desde } };

    // El barrido va acá, al consultar disponibilidad, y no en un job programado
    // (`SPEC-pagos.md` § Expiración). Un cron es una pieza más que instalar y que
    // falla en silencio; acá corre justo cuando su resultado se va a usar.
    await this.expiracion.barrerSiToca();

    const tomadas = (await this.reservasVivas(delDia)).filter(
      (reserva) => reserva.id !== excluyendo,
    );
    const { yaNoSeEnciende, duracionesSocioPico } = await this.loDelDia(
      fecha,
      conLuz,
      excluyendo,
    );

    const conEstado = (bloque: BloqueDisponible): BloqueConEstado => {
      const tomado = tomadas.some(
        (reserva) =>
          reserva.canchaId === bloque.canchaId &&
          bloque.inicio < reserva.fin &&
          bloque.fin > reserva.inicio,
      );
      const topeDeLuz = !tomado && !bloque.bloqueado && yaNoSeEnciende(bloque);
      const reservado = tomado || topeDeLuz;

      return {
        ...bloque,
        reservado,
        topeDeLuz,
        socioPuede:
          !bloque.tocaPico ||
          duracionPermitidaEnPrime(duracionMin, duracionesSocioPico),
        // Sin precio si no se puede tomar, igual que el bloqueado en T12: un monto al
        // lado de "reservado" invita a intentar pagarlo.
        montoClp: reservado ? 0 : bloque.montoClp,
      };
    };

    return new Map(
      [...porCancha].map(([id, bloques]) => [id, bloques.map(conEstado)]),
    );
  }

  /** El tope de luz del día y las duraciones del socio en prime. */
  private async loDelDia(
    fecha: string,
    conLuz: ReadonlySet<number>,
    excluyendo?: number,
  ): Promise<LoDelDia> {
    const {
      topeCanchasConLuz: tope,
      topeCanchasConLuzDesde: desde,
      duracionesSocioPico,
    } = await this.prisma.configuracionClub.findFirstOrThrow({
      select: {
        topeCanchasConLuz: true,
        topeCanchasConLuzDesde: true,
        duracionesSocioPico: true,
      },
    });

    return {
      duracionesSocioPico,
      yaNoSeEnciende:
        tope === null
          ? () => false
          : await lucesDelDia(this.prisma, fecha, { tope, desde }, conLuz, {
              ignorarReservaId: excluyendo,
            }),
    };
  }

  /**
   * Las reservas que ocupan las canchas ese día, después de liberar las que esperaban un
   * pago que ya no va a llegar.
   *
   * `pagos` no sabe qué es una reserva: expira lo suyo y devuelve el control. Acá se
   * traduce a bloques libres, que es lo que la grilla muestra.
   *
   * **Se mira solo el día y las canchas que se están consultando.** La primera versión
   * traía todas las transacciones expiradas del sistema en cada carga de la grilla, y
   * esa lista solo crece: al año de funcionar, cada persona que abre la pantalla se
   * llevaría miles de filas para liberar, a lo sumo, una hora.
   *
   * **Lo que decide es el estado de la transacción, no si este barrido la expiró.** El
   * barrido es global y casi siempre es de otra consulta: cortar cuando el propio no
   * expiró nada dejaba la reserva PENDIENTE_PAGO y la hora tomada para siempre.
   */
  private async reservasVivas(delDia: Prisma.ReservaWhereInput) {
    const leer = () =>
      this.prisma.reserva.findMany({
        where: { ...delDia, estado: { in: ACTIVAS } },
        // Nada de quién reservó: la grilla es pública, y decirlo sería publicar quién
        // juega y cuándo, que no le importa a nadie más.
        select: {
          id: true,
          canchaId: true,
          inicio: true,
          fin: true,
          estado: true,
          creadaEn: true,
        },
      });

    const reservas = await leer();
    const enEspera = reservas.filter(
      (r) => r.estado === EstadoReserva.PENDIENTE_PAGO,
    );

    if (enEspera.length === 0) return reservas;

    const pagos = await this.prisma.transaccion.findMany({
      where: {
        concepto: 'RESERVA',
        conceptoId: { in: enEspera.map((r) => r.id) },
      },
      select: { conceptoId: true, estado: true },
    });
    const conPago = new Set(pagos.map((p) => p.conceptoId));
    // Rechazado también suelta la hora: la vuelta de Webpay la libera, pero después de
    // anotar el rechazo, y con la base saturada puede no alcanzar (T435).
    const enPie = new Set(
      pagos
        .filter((p) => PAGO_EN_PIE.includes(p.estado))
        .map((p) => p.conceptoId),
    );
    // Sin ninguna transacción: la API se cayó o se saturó entre crear la reserva y el pago
    // (T433). Nada la expiraría nunca, así que se cuenta la misma ventana desde que nació.
    const limite = limiteDeExpiracion();
    const sinPago = enEspera.filter(
      (r) => !enPie.has(r.id) && (conPago.has(r.id) || r.creadaEn < limite),
    );

    if (sinPago.length === 0) return reservas;

    // Una por una y por el repositorio, no con un `updateMany` propio: es el único
    // lugar que escribe `reserva` y así el aviso al panel del admin sale sin que haya
    // que acordarse acá. Con un `updateMany` suelto, el bloque volvía a la grilla
    // pública mientras el panel seguía mostrando "Esperando el pago" para siempre.
    // Son las pendientes vencidas de un día: casi siempre ninguna o una.
    for (const { id } of sinPago) {
      await this.reservas.expirar(id);
    }

    // Se vuelve a leer en vez de descontarlas: si una se confirmó entre medio, `expirar`
    // no la tocó y sigue ocupando su hora.
    return leer();
  }
}
