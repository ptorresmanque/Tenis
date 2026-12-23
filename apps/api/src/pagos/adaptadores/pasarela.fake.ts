import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import {
  InicioPago,
  OrdenPago,
  PagoSinCerrar,
  PasarelaPago,
  ResultadoPago,
} from '../pasarela.port';

/**
 * Doble de `PasarelaPago`. El que deja construir y probar `reservas` sin Transbank.
 *
 * Va antes que el adaptador Webpay a propósito (`tasks/plan.md`): el ambiente de
 * integración es lento, está fuera de nuestro control, y no sabe rechazar un pago a
 * pedido ni reportar un monto distinto al cobrado. Esos son justo los caminos donde
 * viven los bugs caros.
 *
 * Los mandos son campos públicos y no un constructor: el test toma el mismo proveedor
 * que inyecta Nest y le cambia la conducta antes de cada caso.
 */
@Injectable()
export class PasarelaFake extends PasarelaPago {
  readonly nombre = 'doble';

  /** Órdenes recibidas, en orden. Con esto se verifica qué monto viajó de verdad. */
  readonly ordenes: OrdenPago[] = [];
  /** Un elemento por llamada a `confirmar()`, incluidas las repetidas. */
  readonly confirmaciones: string[] = [];
  /** Un elemento por llamada a `consultar()`. */
  readonly consultas: string[] = [];
  readonly anulaciones: { tokenPasarela: string; montoClp: number }[] = [];

  /** Qué responde `confirmar()`. */
  respuesta: 'AUTORIZADA' | 'RECHAZADA' = 'AUTORIZADA';
  /** Monto que reporta la pasarela. Nulo = el de la orden, que es lo normal. */
  montoReportado: number | null = null;
  /** Simula la pasarela caída o rechazando la orden antes de redirigir. */
  fallarAlIniciar = false;
  /**
   * Que el segundo `confirmar()` del mismo token falle, como hace Webpay.
   *
   * Transbank responde 422 —`Transaction has an invalid finished state`— cuando se
   * confirma dos veces, tal como se vio contra el ambiente de integración en T17. Es
   * lo que pasa cuando dos callbacks llegan a la vez y los dos alcanzan a preguntar.
   */
  fallarEnConfirmacionRepetida = false;
  /** Simula la pasarela caída cuando se le consulta cómo quedó un pago. */
  fallarAlConsultar = false;
  /** Qué responde `consultar()` si nadie confirmó: que la persona alcanzó a pagar, o no. */
  pagadoSinConfirmar = false;
  /** Simula una devolución que la pasarela no acepta. */
  fallarAlAnular = false;
  /**
   * Que falle solo la devolución número n, contando desde 1, y pasen las de antes.
   *
   * Para la reserva con dos pagos —la compra y la diferencia de T89—: la primera
   * devolución sale y la segunda no (T86).
   */
  fallarEnLaAnulacionNumero: number | null = null;

  private readonly porToken = new Map<string, OrdenPago>();
  private readonly autorizados = new Set<string>();
  /** Lo que respondió la última confirmación de cada token: es lo que dice `consultar()`. */
  private readonly resultados = new Map<string, ResultadoPago>();

  iniciar(orden: OrdenPago): Promise<InicioPago> {
    if (this.fallarAlIniciar) {
      return Promise.reject(new Error('La pasarela no aceptó la orden.'));
    }

    const tokenPasarela = randomUUID();
    this.ordenes.push(orden);
    this.porToken.set(tokenPasarela, orden);

    return Promise.resolve({
      tokenPasarela,
      urlRedireccion: `https://pasarela.local/pagar/${tokenPasarela}`,
    });
  }

  confirmar(tokenPasarela: string): Promise<ResultadoPago> {
    const orden = this.porToken.get(tokenPasarela);

    if (!orden) {
      // La pasarela real tampoco conoce un token que no emitió. Responder algo
      // plausible dejaría pasar un cruce de tokens entre transacciones.
      return Promise.reject(new Error('Token desconocido para esta pasarela.'));
    }

    if (
      this.fallarEnConfirmacionRepetida &&
      this.confirmaciones.includes(tokenPasarela)
    ) {
      return Promise.reject(
        new Error('Transaction has an invalid finished state: authorized'),
      );
    }

    // Se registra siempre, también la repetida: el doble **no** es idempotente. Si lo
    // fuera, el test obligatorio de doble confirmación de T18 pasaría sin que nadie
    // hubiera implementado la idempotencia.
    this.confirmaciones.push(tokenPasarela);

    const resultado = this.resultadoDe(tokenPasarela, orden);
    this.resultados.set(tokenPasarela, resultado);

    if (resultado.estado === 'AUTORIZADA') this.autorizados.add(tokenPasarela);

    return Promise.resolve(resultado);
  }

  consultar(tokenPasarela: string): Promise<ResultadoPago | PagoSinCerrar> {
    this.consultas.push(tokenPasarela);

    if (this.fallarAlConsultar || !this.porToken.has(tokenPasarela)) {
      return Promise.reject(new Error('La pasarela no respondió la consulta.'));
    }

    return Promise.resolve(
      this.resultados.get(tokenPasarela) ??
        (this.pagadoSinConfirmar ? 'SIN_CONFIRMAR' : 'SIN_PAGAR'),
    );
  }

  private resultadoDe(tokenPasarela: string, orden: OrdenPago): ResultadoPago {
    if (this.respuesta === 'RECHAZADA') {
      return {
        estado: 'RECHAZADA',
        codigoAutorizacion: null,
        montoClp: this.montoReportado ?? orden.montoClp,
        ultimosDigitos: null,
        motivoRechazo: 'Tarjeta rechazada por el emisor',
        // Como Webpay: el código del emisor que rechazó (T395).
        tipoPago: 'VD',
        numeroCuotas: 0,
        codigoRespuesta: -1,
      };
    }

    return {
      estado: 'AUTORIZADA',
      codigoAutorizacion: tokenPasarela.slice(0, 6).toUpperCase(),
      montoClp: this.montoReportado ?? orden.montoClp,
      ultimosDigitos: '4321',
      motivoRechazo: null,
      // Débito, sin cuotas y aprobado, como el caso más común de Webpay (T395).
      tipoPago: 'VD',
      numeroCuotas: 0,
      codigoRespuesta: 0,
    };
  }

  anular(tokenPasarela: string, montoClp: number): Promise<void> {
    if (
      this.fallarAlAnular ||
      this.anulaciones.length + 1 === this.fallarEnLaAnulacionNumero
    ) {
      return Promise.reject(new Error('La pasarela no aceptó la devolución.'));
    }

    if (!this.autorizados.has(tokenPasarela)) {
      // Devolver plata de un cobro que no ocurrió. La pasarela real lo rechaza, y si
      // el doble lo aceptara, T19 se escribiría sin ese caso a la vista.
      return Promise.reject(
        new Error('No hay un cobro autorizado que anular.'),
      );
    }

    this.anulaciones.push({ tokenPasarela, montoClp });
    return Promise.resolve();
  }

  /** Deja el doble como recién creado. Para el `beforeEach` de los tests. */
  reiniciar(): void {
    this.ordenes.length = 0;
    this.confirmaciones.length = 0;
    this.consultas.length = 0;
    this.anulaciones.length = 0;
    this.respuesta = 'AUTORIZADA';
    this.montoReportado = null;
    this.fallarAlIniciar = false;
    this.fallarEnConfirmacionRepetida = false;
    this.fallarAlConsultar = false;
    this.pagadoSinConfirmar = false;
    this.fallarAlAnular = false;
    this.fallarEnLaAnulacionNumero = null;
    this.porToken.clear();
    this.autorizados.clear();
    this.resultados.clear();
  }
}
