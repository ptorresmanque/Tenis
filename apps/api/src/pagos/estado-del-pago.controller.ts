import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Query,
} from '@nestjs/common';

import { ConceptoPago, EstadoTransaccion } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FinalDelPago, finalDelPago } from './retorno';

/** Qué se pagó, con lo único que `pagos` sabe: ni la cancha, ni la hora, ni de quién (PR9). */
type Pagado = ConceptoPago | 'CAMBIO_DE_RESERVA';

export interface EstadoDelPago {
  /**
   * `POR_REGISTRAR` y `REGISTRADO` se resuelven volviendo al retorno; el segundo, aunque haya
   * pasado el minuto, porque su pantalla de siempre ya lo cuenta. `VENCIDO` no dice si se
   * cobró: eso lo sabe el retorno, que le pregunta a Webpay.
   */
  estado: FinalDelPago | 'POR_REGISTRAR' | 'REGISTRADO';
  pagado: Pagado;
  montoClp: number;
  /** La `referencia`: con ella lo busca el club en Finanzas › Pagos. */
  codigo: string;
  /** A dónde volver para que el pago se termine de registrar. */
  retorno: string;
}

/**
 * Las cuatro vueltas de Webpay. **Una lista fija** (PR5): la página de `/pagos/estado` navega a
 * una de estas y nunca a una dirección que venga en la URL.
 */
const RETORNOS: Record<Pagado, string> = {
  RESERVA: '/api/reservas/retorno',
  CAMBIO_DE_RESERVA: '/api/reservas/retorno-diferencia',
  CUOTA: '/api/cuotas/retorno',
  INSCRIPCION_TORNEO: '/api/torneos/inscripciones/retorno',
};

/**
 * Lo que lee la página que acompaña a quien pagó mientras su pago se registra (T443).
 *
 * **Solo lee la base.** Que responda ya es la noticia: la base volvió, y el retorno del pago
 * puede registrarlo. Sin sesión, como los retornos: el token de Webpay es la llave.
 */
@Controller('pagos')
export class EstadoDelPagoController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('estado')
  @Header('Cache-Control', 'no-store')
  async estado(@Query('token') token?: unknown): Promise<EstadoDelPago> {
    // Vacío, ausente o repetido en la dirección: ninguno es un pago.
    const pago =
      typeof token === 'string' && token !== ''
        ? await this.prisma.transaccion.findUnique({
            where: { tokenPasarela: token },
            select: {
              id: true,
              concepto: true,
              conceptoId: true,
              montoClp: true,
              referencia: true,
              estado: true,
              requiereRevision: true,
            },
          })
        : null;

    if (!pago) {
      // Con motivo: así la página no confunde este 404 con uno del hosting.
      throw new NotFoundException({
        motivo: 'PAGO_DESCONOCIDO',
        message: 'No pudimos reconocer ese pago.',
      });
    }

    const pagado = await this.pagado(pago);

    return {
      estado:
        finalDelPago(pago) ??
        (pago.estado === EstadoTransaccion.PENDIENTE
          ? 'POR_REGISTRAR'
          : 'REGISTRADO'),
      pagado,
      montoClp: pago.montoClp,
      codigo: pago.referencia,
      retorno: `${RETORNOS[pagado]}?token_ws=${encodeURIComponent(token as string)}`,
    };
  }

  /** El primer pago de una reserva es la compra; los que siguen, diferencias de un cambio. */
  private async pagado(pago: {
    id: number;
    concepto: ConceptoPago;
    conceptoId: number;
  }): Promise<Pagado> {
    if (pago.concepto !== ConceptoPago.RESERVA) return pago.concepto;

    const anterior = await this.prisma.transaccion.findFirst({
      where: {
        concepto: ConceptoPago.RESERVA,
        conceptoId: pago.conceptoId,
        id: { lt: pago.id },
      },
      select: { id: true },
    });

    return anterior ? 'CAMBIO_DE_RESERVA' : ConceptoPago.RESERVA;
  }
}
