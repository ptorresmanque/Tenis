import { Injectable, Logger, NotFoundException } from '@nestjs/common';

import {
  EstadoTransaccion,
  Prisma,
  Transaccion,
} from '../generated/prisma/client';
import { esSaturacion, reintentarSiHayDeadlock } from '../prisma/errores';
import { PrismaService } from '../prisma/prisma.service';
import { transicionar } from './estados';
import { PasarelaPago, ResultadoPago } from './pasarela.port';

/**
 * Lo que hay que hacer cuando el pago se confirma: confirmar la reserva, marcar la
 * cuota pagada. Corre **dentro de la misma transacción de base** que el cambio de
 * estado, así que recibe el cliente transaccional y no el global.
 *
 * Es un parámetro y no un puerto con su interfaz: hay un solo consumidor previsto
 * (T23) y una función alcanza. Cuando aparezca el segundo, se verá.
 */
export type EfectoDePago = (
  tx: Prisma.TransactionClient,
  transaccion: Transaccion,
) => Promise<void>;

export interface ResultadoConfirmacion {
  transaccionId: number;
  estado: EstadoTransaccion;
  montoClp: number;
  codigoAutorizacion: string | null;
  ultimosDigitos: string | null;
  motivoRechazo: string | null;
  /** Algo no cuadra y lo tiene que mirar una persona. */
  requiereRevision: boolean;
}

/**
 * Cuánto insiste en anotar un pago que la pasarela ya respondió, si la base está saturada:
 * hasta tres esperas de 10 segundos. Prisma se rinde a los 2, que alcanza para pedirle a
 * alguien que pruebe de nuevo, no para perder un cobro.
 */
const INTENTOS_DE_REGISTRO = 3;
const ESPERA_POR_INTENTO_MS = 10_000;

@Injectable()
export class ConfirmacionService {
  private readonly log = new Logger('Pagos');

  constructor(
    private readonly prisma: PrismaService,
    private readonly pasarela: PasarelaPago,
  ) {}

  /**
   * Confirma un pago y aplica su efecto de negocio, **una sola vez**.
   *
   * Las pasarelas reintentan el callback y la gente recarga la página de retorno. Sin
   * esto, la misma vuelta crea dos reservas del mismo bloque o cobra dos veces.
   */
  async confirmar(
    tokenPasarela: string,
    aplicarEfecto?: EfectoDePago,
  ): Promise<ResultadoConfirmacion> {
    const transaccion = await this.prisma.transaccion.findUnique({
      where: { tokenPasarela },
    });

    if (!transaccion) {
      // Un token que no emitimos. Puede ser un callback cruzado o alguien probando:
      // en los dos casos no hay nada que confirmar.
      throw new NotFoundException('No hay una transacción con ese token.');
    }

    if (transaccion.estado !== EstadoTransaccion.PENDIENTE) {
      // Ya resuelta. Se responde con lo guardado **sin preguntarle a la pasarela**:
      // contra Webpay, un segundo commit del mismo token es un error, así que
      // preguntar de nuevo convertiría una recarga de página en una falla.
      return this.resultadoGuardado(transaccion);
    }

    let resultado: ResultadoPago;
    try {
      resultado = await this.pasarela.confirmar(tokenPasarela);
    } catch (error) {
      // Dos callbacks a la vez alcanzan los dos a preguntar, y Webpay responde 422 al
      // segundo `commit` del mismo token —se vio así contra integración en T17—. Si
      // mientras tanto la otra llamada ya resolvió la transacción, esto no es una
      // falla: quien recargó la página tiene que ver su pago, no un error.
      const resuelta = await this.esperarAQueOtroResuelva(transaccion.id);

      if (resuelta) return this.resultadoGuardado(resuelta);

      // Nadie más la resolvió: la pasarela falló de verdad y la transacción sigue
      // pendiente. Que se entere quien llamó.
      throw error;
    }

    // El monto que reporta la pasarela contra el que calculó el servidor. Distinto es
    // manipulación o un bug, y en los dos casos confirmar la reserva sería regalar
    // una cancha o cobrar de menos sin que nadie se entere.
    const montoCuadra = resultado.montoClp === transaccion.montoClp;
    const autorizada = resultado.estado === 'AUTORIZADA';

    if (!montoCuadra) {
      this.log.error(
        `Transacción ${transaccion.id}: la pasarela reportó ${resultado.montoClp} ` +
          `y se había registrado ${transaccion.montoClp}. Queda para revisión manual.`,
      );
    }

    const estadoNuevo = transicionar(
      transaccion.estado,
      autorizada ? EstadoTransaccion.AUTORIZADA : EstadoTransaccion.RECHAZADA,
    );

    // Todo junto: el cambio de estado y el efecto. O las dos cosas, o ninguna — una
    // transacción AUTORIZADA sin su reserva es un cobro que nadie puede explicar.
    const registrar = async (tx: Prisma.TransactionClient) => {
      // Compare-and-set: solo gana quien la encuentre todavía PENDIENTE. Dos
      // callbacks a la vez llegan los dos hasta acá, y la base decide cuál escribe.
      const { count } = await tx.transaccion.updateMany({
        where: { id: transaccion.id, estado: EstadoTransaccion.PENDIENTE },
        data: {
          estado: estadoNuevo,
          codigoAutorizacion: resultado.codigoAutorizacion,
          ultimosDigitos: resultado.ultimosDigitos,
          // Lo demás que dijo la pasarela, para Finanzas › Pagos (T395). El motivo, recortado
          // a su columna: es un texto del adaptador, y uno largo no puede tumbar la confirmación.
          tipoPago: resultado.tipoPago?.slice(0, 2) ?? null,
          numeroCuotas: resultado.numeroCuotas,
          codigoRespuesta: resultado.codigoRespuesta,
          motivoRechazo: autorizada
            ? null
            : (resultado.motivoRechazo?.slice(0, 200) ?? null),
          confirmadaEn: new Date(),
          requiereRevision: !montoCuadra,
        },
      });

      if (count === 0) {
        // Perdió la carrera. El efecto ya lo aplicó quien ganó.
        return null;
      }

      const actualizada = await tx.transaccion.findUniqueOrThrow({
        where: { id: transaccion.id },
      });

      if (aplicarEfecto && autorizada && montoCuadra) {
        await aplicarEfecto(tx, actualizada);
      }

      return actualizada;
    };

    const confirmada = await this.insistirEnRegistrar(registrar).catch(
      (error: unknown) => {
        if (!esSaturacion(error)) throw error;

        // La pasarela ya respondió y puede haber cobrado. **No sale como saturación**: su
        // mensaje invita a probar de nuevo, y acá probar de nuevo es pagar dos veces.
        throw new Error(
          `Transacción ${transaccion.id}: la pasarela respondió ${resultado.estado} y no se ` +
            'alcanzó a registrar, sin conexiones a la base. Revisar a mano.',
          { cause: error },
        );
      },
    );

    if (confirmada === null) {
      // La perdedora responde con lo que escribió la ganadora, no con un error: para
      // quien recargó la página, el pago salió bien y eso es lo que tiene que ver.
      return this.resultadoGuardado(
        await this.prisma.transaccion.findUniqueOrThrow({
          where: { id: transaccion.id },
        }),
      );
    }

    return {
      transaccionId: confirmada.id,
      estado: confirmada.estado,
      montoClp: confirmada.montoClp,
      codigoAutorizacion: confirmada.codigoAutorizacion,
      ultimosDigitos: confirmada.ultimosDigitos,
      motivoRechazo: autorizada ? null : resultado.motivoRechazo,
      requiereRevision: confirmada.requiereRevision,
    };
  }

  /**
   * Anota el resultado de la pasarela, insistiendo si la base está saturada o si la
   * transacción choca con otra escritura (T437).
   *
   * **Repite solo la escritura en la base, nunca la llamada a la pasarela.** Es seguro: en
   * los dos casos no quedó nada escrito, y el pago se anota solo si sigue `PENDIENTE`.
   */
  private async insistirEnRegistrar<T>(
    registrar: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let intento = 1; ; intento++) {
      try {
        return await reintentarSiHayDeadlock(() =>
          this.prisma.$transaction(registrar, {
            maxWait: ESPERA_POR_INTENTO_MS,
          }),
        );
      } catch (error) {
        if (!esSaturacion(error) || intento >= INTENTOS_DE_REGISTRO)
          throw error;
      }
    }
  }

  /**
   * Espera a que la otra llamada termine de escribir, o se rinde.
   *
   * Cuando dos callbacks llegan juntos, la perdedora recibe el 422 de la pasarela
   * **antes** de que la ganadora alcance a cerrar su transacción de base: releer al
   * instante muestra la fila todavía pendiente. Sin esta espera, quien recargó la
   * página ve un error por un pago que sí se procesó.
   *
   * `ponytail: sondeo de medio segundo como mucho. Si algún día la escritura tarda
   * más que eso, la salida es tomar el turno con un CAS antes de llamar a la pasarela,
   * no alargar la espera.`
   */
  private async esperarAQueOtroResuelva(
    id: number,
    intentos = 5,
  ): Promise<Transaccion | null> {
    for (let intento = 0; intento < intentos; intento++) {
      const transaccion = await this.prisma.transaccion.findUniqueOrThrow({
        where: { id },
      });

      if (transaccion.estado !== EstadoTransaccion.PENDIENTE) {
        return transaccion;
      }

      await new Promise((sigue) => setTimeout(sigue, 100));
    }

    return null;
  }

  /**
   * El resultado de una transacción ya resuelta.
   *
   * Si estaba `EXPIRADA`, la marca para revisión: el barrido de los 15 minutos ya
   * liberó el bloque, así que un cobro que llega después es plata que puede haber
   * entrado sin nada a cambio.
   */
  private async resultadoGuardado(
    transaccion: Transaccion,
  ): Promise<ResultadoConfirmacion> {
    const revisar =
      transaccion.requiereRevision ||
      transaccion.estado === EstadoTransaccion.EXPIRADA;

    if (revisar && !transaccion.requiereRevision) {
      await this.prisma.transaccion.update({
        where: { id: transaccion.id },
        data: { requiereRevision: true },
      });
      this.log.error(
        `Transacción ${transaccion.id}: llegó una confirmación cuando ya estaba ` +
          `${transaccion.estado}. Queda para revisión manual.`,
      );
    }

    return {
      transaccionId: transaccion.id,
      estado: transaccion.estado,
      montoClp: transaccion.montoClp,
      codigoAutorizacion: transaccion.codigoAutorizacion,
      ultimosDigitos: transaccion.ultimosDigitos,
      // Guardado desde T395: quien recarga la página de un pago rechazado ve por qué.
      motivoRechazo: transaccion.motivoRechazo,
      requiereRevision: revisar,
    };
  }
}
