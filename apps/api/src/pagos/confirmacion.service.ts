import { Injectable, Logger, NotFoundException } from '@nestjs/common';

import {
  EstadoTransaccion,
  Prisma,
  Transaccion,
} from '../generated/prisma/client';
import { noRespondioATiempo, reintentarSiHayDeadlock } from '../prisma/errores';
import { PrismaService } from '../prisma/prisma.service';
import { transicionar } from './estados';
import { ExpiracionService } from './expiracion.service';
import { PasarelaPago, ResultadoPago } from './pasarela.port';

/**
 * Lo que hay que hacer cuando el pago se confirma: confirmar la reserva, marcar la
 * cuota pagada. Corre **dentro de la misma transacción de base** que el cambio de
 * estado, así que recibe el cliente transaccional y no el global.
 *
 * Responde si había algo que pagar. `false` es plata que entró sin nada a cambio —la cuota ya
 * la había cobrado el club, la reserva ya no esperaba el pago— y deja la transacción «Por
 * revisar» (T442).
 *
 * Es un parámetro y no un puerto con su interfaz: una función alcanza.
 */
export type EfectoDePago = (
  tx: Prisma.TransactionClient,
  transaccion: Transaccion,
) => Promise<boolean>;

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
 * Cuánto insiste en anotar un pago que la pasarela ya respondió, si la base no responde a
 * tiempo: hasta tres veces, con 10 segundos para empezar y 15 para terminar. Prisma se rinde
 * a los 2 y a los 5, que alcanza para pedirle a alguien que pruebe de nuevo, no para perder
 * un cobro.
 */
const INTENTOS_DE_REGISTRO = 3;
const ESPERA_POR_INTENTO_MS = 10_000;
const PLAZO_POR_INTENTO_MS = 15_000;

@Injectable()
export class ConfirmacionService {
  private readonly log = new Logger('Pagos');

  /** Las confirmaciones que están corriendo, por token. */
  private readonly enCurso = new Map<string, Promise<ResultadoConfirmacion>>();

  /**
   * Lo que la pasarela ya respondió y todavía no queda anotado, por token. Quien vuelve termina
   * de registrarlo sin confirmar dos veces (T440). Se vacía al anotarlo.
   *
   * `ponytail: en memoria, así que un reinicio lo olvida. Para eso está consultar().`
   */
  private readonly sinAnotar = new Map<string, ResultadoPago>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly pasarela: PasarelaPago,
    private readonly expiracion: ExpiracionService,
  ) {}

  /**
   * Confirma un pago y aplica su efecto de negocio, **una sola vez**.
   *
   * Las pasarelas reintentan el callback y la gente recarga la página de retorno. Sin
   * esto, la misma vuelta crea dos reservas del mismo bloque o cobra dos veces.
   *
   * Quien llega mientras otra vuelta del mismo pago se está anotando espera esa misma: con
   * la base saturada tarda, y es justo cuando la gente recarga (T435). **Su efecto no
   * corre**, porque lo corre la primera: lo que se haga después de confirmar y no se pueda
   * repetir, como un correo, depende de que el efecto propio haya corrido.
   */
  async confirmar(
    tokenPasarela: string,
    aplicarEfecto?: EfectoDePago,
  ): Promise<ResultadoConfirmacion> {
    const enCurso = this.enCurso.get(tokenPasarela);

    if (enCurso) return enCurso;

    const confirmacion = this.confirmarYAnotar(
      tokenPasarela,
      aplicarEfecto,
    ).finally(() => this.enCurso.delete(tokenPasarela));
    this.enCurso.set(tokenPasarela, confirmacion);

    return confirmacion;
  }

  private async confirmarYAnotar(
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
      // Ya resuelta. Se responde con lo guardado **sin confirmar con la pasarela**:
      // contra Webpay, un segundo commit del mismo token es un error, así que
      // preguntar de nuevo convertiría una recarga de página en una falla.
      const guardado = await this.resultadoGuardado(
        transaccion,
        this.sinAnotar.get(tokenPasarela),
      );
      this.sinAnotar.delete(tokenPasarela);

      return guardado;
    }

    let resultado = this.sinAnotar.get(tokenPasarela);
    try {
      resultado ??= await this.pasarela.confirmar(tokenPasarela);
    } catch (error) {
      // Dos callbacks a la vez alcanzan los dos a preguntar, y Webpay responde 422 al
      // segundo `commit` del mismo token —se vio así contra integración en T17—. Si
      // mientras tanto la otra llamada ya resolvió la transacción, esto no es una
      // falla: quien recargó la página tiene que ver su pago, no un error.
      // Si no se puede leer, vale el error de la pasarela: el de la base saturada invita a
      // probar de nuevo, y no se sabe si cobró.
      const resuelta = await this.esperarAQueOtroResuelva(transaccion.id).catch(
        () => null,
      );

      if (resuelta) return this.resultadoGuardado(resuelta);

      // Nadie más la resolvió. Puede que ya se haya confirmado y el sitio se reiniciara antes
      // de anotarlo: se le pregunta a la pasarela cómo quedó, que no cobra (T440).
      const consultado = await this.resultadoConsultado(transaccion);

      // Sin un resultado, sigue pendiente. Que se entere quien llamó, y del primer error.
      if (!consultado) throw error;

      resultado = consultado;
    }
    this.sinAnotar.set(tokenPasarela, resultado);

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

      if (!aplicarEfecto || !autorizada || !montoCuadra) return actualizada;
      if (await aplicarEfecto(tx, actualizada)) return actualizada;

      this.log.error(
        `Transacción ${transaccion.id}: se cobró y ya no había nada que pagar ` +
          `(${transaccion.concepto} ${transaccion.conceptoId}). Queda para revisión manual.`,
      );

      return tx.transaccion.update({
        where: { id: transaccion.id },
        data: { requiereRevision: true },
      });
    };

    const confirmada = await this.insistirEnRegistrar(registrar).catch(
      (error: unknown) => {
        if (!noRespondioATiempo(error)) throw error;

        // La pasarela ya respondió y puede haber cobrado. **No sale como saturación**: su
        // mensaje invita a probar de nuevo, y acá probar de nuevo es pagar dos veces.
        throw new Error(
          `Transacción ${transaccion.id}: la pasarela respondió ${resultado.estado} y no se ` +
            'alcanzó a registrar: la base no respondió a tiempo. Revisar a mano.',
          { cause: error },
        );
      },
    );

    if (confirmada === null) {
      // La perdedora responde con lo que escribió la ganadora, no con un error: para
      // quien recargó la página, el pago salió bien y eso es lo que tiene que ver.
      const guardado = await this.resultadoGuardado(
        await this.prisma.transaccion.findUniqueOrThrow({
          where: { id: transaccion.id },
        }),
        resultado,
      );
      this.sinAnotar.delete(tokenPasarela);

      return guardado;
    }

    this.sinAnotar.delete(tokenPasarela);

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

  /** Cómo quedó el pago según la pasarela, o `null` si no se confirmó o no se pudo saber. */
  private async resultadoConsultado(
    transaccion: Transaccion,
  ): Promise<ResultadoPago | null> {
    try {
      const consultado = await this.pasarela.consultar(
        transaccion.tokenPasarela!,
      );

      return typeof consultado === 'string' ? null : consultado;
    } catch (error) {
      this.log.error(
        `Transacción ${transaccion.id}: no se pudo consultar cómo quedó.`,
        error instanceof Error ? error.stack : undefined,
      );

      return null;
    }
  }

  /**
   * Anota el resultado de la pasarela, insistiendo si la base no responde a tiempo o si la
   * transacción choca con otra escritura (T437).
   *
   * **Repite solo la escritura en la base, nunca la llamada a la pasarela.** Es seguro: va
   * todo en una transacción, y el pago se anota solo si sigue `PENDIENTE`.
   */
  private async insistirEnRegistrar<T>(
    registrar: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let intento = 1; ; intento++) {
      try {
        return await reintentarSiHayDeadlock(() =>
          this.prisma.$transaction(registrar, {
            maxWait: ESPERA_POR_INTENTO_MS,
            timeout: PLAZO_POR_INTENTO_MS,
          }),
        );
      } catch (error) {
        if (!noRespondioATiempo(error) || intento >= INTENTOS_DE_REGISTRO)
          throw error;
      }
    }
  }

  /**
   * Espera a que la otra llamada termine de escribir, o se rinde.
   *
   * Solo entre procesos distintos: en el mismo, la segunda espera a la primera en
   * `confirmar`. Cuando dos callbacks llegan juntos, la perdedora recibe el 422 de la pasarela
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
   * Si está `EXPIRADA` y no se sabe si se cobró, primero se averigua: el barrido de los 15
   * minutos ya liberó la hora, así que un cobro es plata que entró sin nada a cambio y queda
   * para revisión. Si no lo hubo, no hay nada que revisar (T445). Con el código de autorización
   * ya se sabe, y lo que el club revisó está resuelto.
   */
  private async resultadoGuardado(
    guardada: Transaccion,
    conocido?: ResultadoPago,
  ): Promise<ResultadoConfirmacion> {
    let transaccion = guardada;

    if (
      transaccion.estado === EstadoTransaccion.EXPIRADA &&
      transaccion.codigoAutorizacion === null &&
      transaccion.revisadaEn === null
    ) {
      await this.expiracion.revisarSiSeCobro(
        transaccion.id,
        transaccion.tokenPasarela!,
        conocido,
      );
      transaccion = await this.prisma.transaccion.findUniqueOrThrow({
        where: { id: transaccion.id },
      });
    }

    return {
      transaccionId: transaccion.id,
      estado: transaccion.estado,
      montoClp: transaccion.montoClp,
      codigoAutorizacion: transaccion.codigoAutorizacion,
      ultimosDigitos: transaccion.ultimosDigitos,
      // Guardado desde T395: quien recarga la página de un pago rechazado ve por qué.
      motivoRechazo: transaccion.motivoRechazo,
      requiereRevision: transaccion.requiereRevision,
    };
  }
}
