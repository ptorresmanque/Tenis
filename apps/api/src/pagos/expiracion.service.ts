import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';

import { EstadoTransaccion, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { limiteDeExpiracion } from './expiracion';
import { PasarelaPago, ResultadoPago } from './pasarela.port';

/** Cada cuánto barre la grilla, como mucho. */
const ENTRE_BARRIDOS_MS = 30_000;

/** Cuánto se espera a la pasarela al consultarle por un vencido. Su SDK espera 10 minutos. */
const ESPERA_DE_LA_CONSULTA_MS = 10_000;

@Injectable()
export class ExpiracionService implements OnModuleDestroy {
  private readonly log = new Logger('Pagos');

  /** El último barrido de la grilla, corriendo o ya terminado. */
  private ultimo: { empezo: number; barrido: Promise<number> } | null = null;

  /** Las consultas a la pasarela que siguen corriendo por detrás. */
  private consultas: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly pasarela: PasarelaPago,
  ) {}

  /**
   * Que cerrar no corte a medias las consultas en curso: los crones cierran al terminar. La API se
   * detiene sin pasar por acá, y lo que quede a medias ya está «Por revisar».
   */
  async onModuleDestroy(): Promise<void> {
    await this.consultas;
  }

  /**
   * Marca `EXPIRADA` toda pendiente que ya pasó su ventana. Devuelve cuántas.
   *
   * Sin esto, quien abandona el pago deja la cancha tomada para siempre: el bloque no
   * vuelve a ofrecerse y nadie entiende por qué esa hora nunca está libre.
   *
   * **Se llama al consultar disponibilidad, no desde un job programado** (`SPEC-pagos.md`
   * § Expiración). Un cron es una pieza más que instalar, monitorear y que falla en
   * silencio; acá el barrido ocurre exactamente cuando su resultado se va a usar.
   *
   * Por cada uno que vence le pregunta después a la pasarela cómo quedó, **sin que quien llamó
   * espere** (T441): liberar la hora no depende de Webpay.
   */
  async barrer(ahora: Date = new Date()): Promise<number> {
    const vencidas = await this.prisma.transaccion.findMany({
      // Estrictamente menor: quien empezó a pagar hace exactamente 15 minutos todavía
      // está dentro de su ventana. La cuenta se hace entera, como `alDiaHasta`.
      where: {
        estado: EstadoTransaccion.PENDIENTE,
        creadaEn: { lt: limiteDeExpiracion(ahora) },
      },
      select: { id: true, tokenPasarela: true },
    });

    if (vencidas.length === 0) return 0;

    const vencer = async (
      cuales: typeof vencidas,
      requiereRevision: boolean,
    ): Promise<number> => {
      if (cuales.length === 0) return 0;

      const { count } = await this.prisma.transaccion.updateMany({
        // Otra vez el estado: alguna pudo confirmarse entre la lectura y esto.
        where: {
          id: { in: cuales.map(({ id }) => id) },
          estado: EstadoTransaccion.PENDIENTE,
        },
        data: { estado: EstadoTransaccion.EXPIRADA, requiereRevision },
      });

      return count;
    };

    // **Las que llegaron a la pasarela vencen marcadas**, y se desmarcan al saber que no hubo
    // cobro. Al revés, una falla en medio dejaría un cobro del que el club no se entera.
    const enLaPasarela = vencidas.filter((una) => una.tokenPasarela !== null);
    const count =
      (await vencer(enLaPasarela, true)) +
      (await vencer(
        vencidas.filter((una) => una.tokenPasarela === null),
        false,
      ));

    if (count > 0) {
      this.log.log(`Expiraron ${count} transacciones pendientes.`);
      this.consultas = Promise.all([
        this.consultas,
        ...enLaPasarela.map(({ id, tokenPasarela }) =>
          this.avisarSiSeCobro(id, tokenPasarela!),
        ),
      ]);
    }

    return count;
  }

  /**
   * Revisa un vencido por detrás del barrido. Nunca falla: no hay quien reciba el error.
   */
  private async avisarSiSeCobro(id: number, token: string): Promise<void> {
    try {
      await this.revisarSiSeCobro(id, token);
    } catch (error) {
      this.log.error(
        `Transacción ${id}: venció y no se alcanzó a anotar si se cobró. Sigue «Por revisar».`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /**
   * Deja «Por revisar» un pago vencido que la pasarela cobró, o que pudo cobrar, y le quita la
   * marca al que es seguro que no. No lo confirma, porque su hora ya se ofreció a otros: lo resuelve el club en Finanzas › Pagos
   * (`SPEC-pagos.md`, PR6 y PR7).
   *
   * **Si termina sin marcarlo, es seguro que no se cobró.** Si no lo pudo anotar, falla: quien
   * volvió tarde lee «no te cobramos» solo con esa certeza (T445).
   *
   * @param conocido Lo que la pasarela ya respondió, si se sabe: entonces no se le pregunta.
   */
  async revisarSiSeCobro(
    id: number,
    token: string,
    conocido?: ResultadoPago,
  ): Promise<void> {
    const datos = await this.loQueHayQueRevisar(id, token, conocido);

    if (!datos) {
      await this.prisma.transaccion.updateMany({
        // Lo que el club ya revisó queda como lo dejó.
        where: { id, estado: EstadoTransaccion.EXPIRADA, revisadaEn: null },
        data: { requiereRevision: false },
      });
      return;
    }

    const { count } = await this.prisma.transaccion.updateMany({
      // Solo si sigue vencida: la que otra vuelta alcanzó a confirmar está bien.
      where: { id, estado: EstadoTransaccion.EXPIRADA },
      data: { ...datos, requiereRevision: true },
    });

    if (count > 0) {
      this.log.error(
        `Transacción ${id}: venció y puede estar cobrada. Queda para revisión manual.`,
      );
    }
  }

  /** Lo que dijo la pasarela de un cobro, o `null` si es seguro que no lo hubo. */
  private async loQueHayQueRevisar(
    id: number,
    token: string,
    conocido?: ResultadoPago,
  ): Promise<Prisma.TransaccionUpdateManyMutationInput | null> {
    let plazo: NodeJS.Timeout | undefined;

    try {
      const pago = await Promise.race([
        conocido ?? this.pasarela.consultar(token),
        new Promise<never>((_, rechazar) => {
          plazo = setTimeout(
            () => rechazar(new Error('La pasarela no contestó a tiempo.')),
            ESPERA_DE_LA_CONSULTA_MS,
          );
        }),
      ]);

      if (pago === 'SIN_PAGAR') return null;
      // La persona pagó y nadie lo confirmó: el banco puede tenerle el monto retenido.
      if (pago === 'SIN_CONFIRMAR') return {};
      if (pago.estado === 'RECHAZADA') return null;

      return {
        codigoAutorizacion: pago.codigoAutorizacion,
        ultimosDigitos: pago.ultimosDigitos,
        tipoPago: pago.tipoPago?.slice(0, 2) ?? null,
        numeroCuotas: pago.numeroCuotas,
        codigoRespuesta: pago.codigoRespuesta,
      };
    } catch (error) {
      this.log.error(
        `Transacción ${id}: no se pudo consultar cómo quedó.`,
        error instanceof Error ? error.stack : undefined,
      );

      // No saber no es lo mismo que no haber cobrado.
      return {};
    } finally {
      clearTimeout(plazo);
    }
  }

  /**
   * El barrido de la grilla: uno cada 30 segundos por proceso, y las consultas que llegan
   * mientras corre esperan ese mismo (T432). Con la grilla abierta en muchos teléfonos, el
   * mismo `UPDATE` global corría en cada consulta para no encontrar casi nunca nada.
   *
   * El costo: una hora abandonada vuelve a la grilla hasta 30 segundos después de vencer.
   * Quien decide sobre algo puntual —las inscripciones, la lista de espera— usa `barrer()`,
   * que corre siempre.
   *
   * Se mide con `performance.now()` y no con `Date`: si el servidor atrasa su reloj, los
   * pagos vencidos quedarían sin barrer hasta que lo alcance.
   */
  async barrerSiToca(): Promise<void> {
    const ahora = performance.now();

    if (!this.ultimo || ahora - this.ultimo.empezo >= ENTRE_BARRIDOS_MS) {
      this.ultimo = { empezo: ahora, barrido: this.barrer() };
    }

    const este = this.ultimo;

    try {
      await este.barrido;
    } catch (error) {
      // El que falló no cuenta: la próxima consulta barre de nuevo.
      if (this.ultimo === este) this.ultimo = null;
      throw error;
    }
  }
}
