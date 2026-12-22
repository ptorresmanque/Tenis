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
    const bloques = await this.conLasReservas(
      new Map([
        [canchaId, await this.catalogo.de(canchaId, fecha, duracionMin)],
      ]),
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
    await this.expirarPagosAbandonados(delDia);

    const [tomadas, { yaNoSeEnciende, duracionesSocioPico }] =
      await Promise.all([
        this.prisma.reserva.findMany({
          where: {
            ...delDia,
            id: excluyendo === undefined ? undefined : { not: excluyendo },
            estado: { in: ACTIVAS },
          },
          // Solo la cancha y los instantes: la grilla es pública y decir quién reservó
          // sería publicar quién juega y cuándo, que no le importa a nadie más.
          select: { canchaId: true, inicio: true, fin: true },
        }),
        this.loDelDia(fecha, excluyendo),
      ]);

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
    excluyendo?: number,
  ): Promise<LoDelDia> {
    const [yaNoSeEnciende, configuracion] = await Promise.all([
      lucesDelDia(this.prisma, fecha, { ignorarReservaId: excluyendo }),
      this.prisma.configuracionClub.findFirstOrThrow({
        select: { duracionesSocioPico: true },
      }),
    ]);

    return { yaNoSeEnciende, ...configuracion };
  }

  /**
   * Expira las transacciones vencidas y libera las reservas que dependían de ellas.
   *
   * Son dos pasos y no uno porque `pagos` no sabe qué es una reserva: expira lo suyo
   * y devuelve el control. Acá se traduce a bloques libres, que es lo que la grilla
   * muestra.
   *
   * **Se mira solo el día y las canchas que se están consultando.** La primera versión
   * traía todas las transacciones expiradas del sistema en cada carga de la grilla, y
   * esa lista solo crece: al año de funcionar, cada persona que abre la pantalla se
   * llevaría miles de filas para liberar, a lo sumo, una hora.
   */
  private async expirarPagosAbandonados(
    delDia: Prisma.ReservaWhereInput,
  ): Promise<void> {
    // **Sin cortar si este barrido no expiró nada.** El barrido es global y la
    // liberación es del día que se consulta: si otra consulta expiró la transacción
    // primero —otro día u otra cancha—, el corte dejaba la reserva PENDIENTE_PAGO y la
    // hora tomada para siempre. Lo que decide es el estado de la transacción, que se
    // mira abajo. El costo es una consulta indexada que casi siempre vuelve vacía.
    await this.expiracion.barrer();

    const enEspera = await this.prisma.reserva.findMany({
      where: { ...delDia, estado: EstadoReserva.PENDIENTE_PAGO },
      select: { id: true },
    });

    if (enEspera.length === 0) return;

    const sinPago = await this.prisma.transaccion.findMany({
      where: {
        concepto: 'RESERVA',
        conceptoId: { in: enEspera.map((r) => r.id) },
        estado: EstadoTransaccion.EXPIRADA,
      },
      select: { conceptoId: true },
    });

    // Una por una y por el repositorio, no con un `updateMany` propio: es el único
    // lugar que escribe `reserva` y así el aviso al panel del admin sale sin que haya
    // que acordarse acá. Con un `updateMany` suelto, el bloque volvía a la grilla
    // pública mientras el panel seguía mostrando "Esperando el pago" para siempre.
    // Son las pendientes vencidas de un día: casi siempre ninguna o una.
    for (const { conceptoId } of sinPago) {
      await this.reservas.expirar(conceptoId);
    }
  }
}
