/**
 * Lo que se acepta en cada casilla (`SPEC-consentimiento-y-carga.md`).
 *
 * **Espejo de `apps/api/src/identidad/politica.ts`:** la API guarda sus palabras, no las que
 * manda el navegador, y una prueba suya falla si lo que se muestra acá no es lo mismo.
 */
export const VERSION_POLITICA = '1.5';

/** A quién se le escribe por los datos personales. */
export const CORREO_DE_PRIVACIDAD = 'contacto@fedal.cl';

export type LugarDelConsentimiento = 'REGISTRO' | 'RESERVA' | 'TORNEO' | 'CONTACTO';

export const TEXTOS_DE_CONSENTIMIENTO: Record<LugarDelConsentimiento, string> = {
  REGISTRO: 'Soy mayor de 18 años y acepto la política de privacidad del club.',
  RESERVA:
    'Acepto que el club use mis datos para gestionar esta reserva, según su política de privacidad.',
  TORNEO:
    'Acepto la política de privacidad y que se publiquen el nombre, los resultados, las fotos y las transmisiones de los partidos. Si inscribo a un menor de edad, soy su madre, padre o tutor.',
  CONTACTO: 'Acepto que el club use mis datos para responderme, según su política de privacidad.',
};

/** Lo que viaja en el pedido cuando se marcó la casilla. */
export interface Consentimiento {
  aceptaPolitica: true;
  versionPolitica: string;
}

export const CONSENTIMIENTO: Consentimiento = {
  aceptaPolitica: true,
  versionPolitica: VERSION_POLITICA,
};
