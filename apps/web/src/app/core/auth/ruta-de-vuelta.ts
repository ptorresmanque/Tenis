/**
 * A dónde volver después de entrar o de aceptar la política: la pantalla que se pidió, que los
 * guards dejan en `?volver=`. El parámetro lo puede escribir cualquiera en un enlace.
 * `navigateByUrl` ya no sale del sitio (con `//otro.cl` termina en `/otro.cl`), así que esto es
 * la segunda barrera: solo rutas que empiezan con una `/`, sin `//` ni `/\`, que el navegador
 * leería como otro dominio si la vuelta algún día sale del router.
 */
export function rutaDeVuelta(volver: string | null): string {
  return volver && /^\/(?![/\\])/.test(volver) ? volver : '/';
}
