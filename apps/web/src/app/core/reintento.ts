import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { retry, throwError, timer } from 'rxjs';

const REINTENTOS = 2;

/**
 * Vuelve a pedir una lectura si la API estaba saturada (T434): hasta dos veces, esperando de 1
 * a 2 segundos la primera y de 2 a 4 la segunda. La espera es al azar para que quienes chocaron
 * juntos no vuelvan juntos.
 *
 * **Las escrituras no se repiten nunca solas**: reservar o pagar dos veces es peor que pedirle
 * a la persona que apriete de nuevo.
 *
 * Solo el 503 de la API, que trae su motivo. El del hosting puede ser una caída larga, y
 * insistir ahí solo demora el aviso.
 */
export const reintentarLecturas: HttpInterceptorFn = (peticion, seguir) => {
  if (peticion.method !== 'GET') return seguir(peticion);

  return seguir(peticion).pipe(
    retry({
      count: REINTENTOS,
      delay: (falla: unknown, intento) =>
        estaSaturada(falla)
          ? timer(intento * (1_000 + Math.random() * 1_000))
          : throwError(() => falla),
    }),
  );
};

function estaSaturada(falla: unknown): boolean {
  return (
    falla instanceof HttpErrorResponse &&
    falla.status === 503 &&
    (falla.error as { motivo?: string } | null)?.motivo === 'SATURADO'
  );
}
