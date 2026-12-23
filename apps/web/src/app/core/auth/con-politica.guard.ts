import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';

import { Auth, UsuarioActual } from './auth';
import { rutaDeVuelta } from './ruta-de-vuelta';

/**
 * A quien le falta aceptar la política lo lleva a aceptarla, con la dirección a la que iba (T426).
 * La usan también `conSesion` y `conPanel`, que ya tienen la sesión resuelta.
 *
 * **Es de la web y no de la API** (`SPEC-consentimiento-y-carga.md`, C1): cortar allá rompería
 * las pestañas abiertas al desplegar.
 */
export function aAceptarSiFalta(
  usuario: UsuarioActual | null,
  url: string,
  router: Router,
): true | UrlTree {
  return usuario?.debeAceptarPolitica
    ? router.createUrlTree(['/aceptar-politica'], { queryParams: { volver: url } })
    : true;
}

/** Para las páginas que se abren también sin cuenta, como la inscripción a un torneo. */
export const conPolitica: CanActivateFn = async (_ruta, estado) => {
  const auth = inject(Auth);
  const router = inject(Router);

  if (auth.usuario() === null) {
    await auth.refrescar();
  }

  return aAceptarSiFalta(auth.usuario(), estado.url, router);
};

/**
 * `/aceptar-politica`: sin sesión no hay quién acepte, y quien ya aceptó sigue a donde iba. Con
 * `?con=google` se abre sin sesión: es quien va a crear su cuenta (T427).
 */
export const faltaAceptar: CanActivateFn = async (ruta, estado) => {
  const auth = inject(Auth);
  const router = inject(Router);

  if (auth.usuario() === null) {
    await auth.refrescar();
  }

  const usuario = auth.usuario();
  if (!usuario) {
    if (ruta.queryParamMap.get('con') === 'google') return true;

    return router.createUrlTree(['/entrar'], { queryParams: { volver: estado.url } });
  }

  return usuario.debeAceptarPolitica
    ? true
    : router.parseUrl(rutaDeVuelta(ruta.queryParamMap.get('volver')));
};
