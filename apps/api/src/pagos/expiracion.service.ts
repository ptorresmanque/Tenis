import { Injectable, Logger } from '@nestjs/common';

import { EstadoTransaccion } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { limiteDeExpiracion } from './expiracion';

/** Cada cuánto barre la grilla, como mucho. */
const ENTRE_BARRIDOS_MS = 30_000;

@Injectable()
export class ExpiracionService {
  private readonly log = new Logger('Pagos');

  /** El último barrido de la grilla, corriendo o ya terminado. */
  private ultimo: { empezo: number; barrido: Promise<number> } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Marca `EXPIRADA` toda pendiente que ya pasó su ventana. Devuelve cuántas.
   *
   * Sin esto, quien abandona el pago deja la cancha tomada para siempre: el bloque no
   * vuelve a ofrecerse y nadie entiende por qué esa hora nunca está libre.
   *
   * **Se llama al consultar disponibilidad, no desde un job programado** (`SPEC-pagos.md`
   * § Expiración). Un cron es una pieza más que instalar, monitorear y que falla en
   * silencio; acá el barrido ocurre exactamente cuando su resultado se va a usar.
   */
  async barrer(ahora: Date = new Date()): Promise<number> {
    const { count } = await this.prisma.transaccion.updateMany({
      // Estrictamente menor: quien empezó a pagar hace exactamente 15 minutos todavía
      // está dentro de su ventana. La cuenta se hace entera, como `alDiaHasta`.
      where: {
        estado: EstadoTransaccion.PENDIENTE,
        creadaEn: { lt: limiteDeExpiracion(ahora) },
      },
      data: { estado: EstadoTransaccion.EXPIRADA },
    });

    if (count > 0) {
      this.log.log(`Expiraron ${count} transacciones pendientes.`);
    }

    return count;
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
