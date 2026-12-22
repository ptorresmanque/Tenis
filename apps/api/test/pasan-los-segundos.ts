/**
 * Adelanta el reloj con que la grilla decide si toca barrer los pagos vencidos (T432).
 *
 * La API de una prueba vive más que un barrido: sin esto, el segundo test con un pago
 * vencido encontraría recién hecho el barrido del primero. Solo corre `performance.now()`;
 * `Date`, que decide qué está vencido, sigue igual.
 */
const real = performance.now.bind(performance) as () => number;
let adelanto = 0;

export function pasanLosSegundos(segundos = 30): void {
  adelanto += segundos * 1000;
  jest.spyOn(performance, 'now').mockImplementation(() => real() + adelanto);
}
