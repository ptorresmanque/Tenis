import {
  ArgumentsHost,
  Catch,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Request, Response } from 'express';

import { Prisma } from '../generated/prisma/client';
import { esSaturacion } from './errores';

/** Cuántos segundos se le pide esperar a quien recibe el 503. */
const SEGUNDOS_DE_ESPERA = 5;

/** Todas las conexiones a la base estaban ocupadas. */
export class Saturado extends ServiceUnavailableException {
  constructor(
    message = 'Hay muchas personas usando el sitio. Espera unos segundos y prueba de nuevo.',
  ) {
    super({ motivo: 'SATURADO', message });
  }
}

/**
 * Corre una reserva y, si la base se satura, dice que no quedó hecha.
 *
 * **Solo para trabajos en que eso es seguro**: que escriban en una sola transacción, o que
 * deshagan lo escrito antes de dejar salir el error. Quien no lo pueda asegurar lanza
 * `Saturado` a secas.
 */
export async function reservaOSaturado<T>(
  trabajo: () => Promise<T>,
): Promise<T> {
  try {
    return await trabajo();
  } catch (error) {
    if (!esSaturacion(error)) throw error;

    throw new Saturado(
      'No alcanzamos a hacer tu reserva: hay muchas personas usando el sitio. Espera unos segundos y prueba de nuevo.',
    );
  }
}

/**
 * 503 en vez de 500 cuando se agotan las conexiones (T433). Los demás errores de la base
 * siguen siendo un 500, con su traza en el registro.
 */
@Catch(Prisma.PrismaClientKnownRequestError, Saturado)
export class FiltroDeSaturacion extends BaseExceptionFilter {
  private readonly log = new Logger('Saturacion');

  catch(error: unknown, host: ArgumentsHost): void {
    const saturado =
      error instanceof Saturado
        ? error
        : esSaturacion(error)
          ? new Saturado()
          : null;

    if (!saturado) return super.catch(error, host);

    const http = host.switchToHttp();
    const { method, path } = http.getRequest<Request>();

    // El camino sin la consulta: ahí viaja el token de Webpay.
    this.log.warn(`Sin conexiones libres: ${method} ${path}`);
    http.getResponse<Response>().setHeader('Retry-After', SEGUNDOS_DE_ESPERA);
    super.catch(saturado, host);
  }
}
