import { BadRequestException, ConflictException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  exigirConsentimiento,
  TEXTOS_DE_CONSENTIMIENTO,
  VERSION_POLITICA,
} from './politica';

/** El motivo que lee la web, o el error mismo si no es de los que se esperan. */
function rechazo(cuerpo: unknown): unknown {
  try {
    exigirConsentimiento(cuerpo);
  } catch (error) {
    return error;
  }

  return null;
}

describe('la casilla del consentimiento (T423)', () => {
  const marcada = { aceptaPolitica: true, versionPolitica: VERSION_POLITICA };

  it('deja pasar la casilla marcada con la versión vigente', () => {
    expect(rechazo(marcada)).toBeNull();
  });

  // Solo `true` es un sí: un "true" o un 1 no salen de una casilla.
  it.each([false, undefined, null, 'true', 1])(
    'con la casilla en %p responde 400',
    (aceptaPolitica) => {
      const error = rechazo({ ...marcada, aceptaPolitica });

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as Error).message).toBe('Para seguir, marca la casilla.');
    },
  );

  // Sin versión llega el formulario de una pestaña abierta antes del despliegue: no tiene
  // casilla que marcar, así que hay que mandarla a recargar.
  it.each([
    ['una versión anterior', { ...marcada, versionPolitica: '1.4' }],
    ['ninguna versión', { aceptaPolitica: true }],
    ['ni casilla ni versión', {}],
    ['un cuerpo vacío', undefined],
  ])('con %s responde 409 y pide recargar', (_, cuerpo) => {
    const error = rechazo(cuerpo);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      motivo: 'POLITICA_CAMBIO',
    });
  });

  it('la web muestra la misma versión y las mismas palabras que se guardan (CO7)', () => {
    const web = readFileSync(
      join(__dirname, '../../../web/src/app/core/consentimiento.ts'),
      'utf8',
    );

    expect(/VERSION_POLITICA = '([\d.]+)'/.exec(web)?.[1]).toBe(
      VERSION_POLITICA,
    );
    // Cada texto en su propia clave: así tampoco pueden quedar cruzados.
    for (const [origen, texto] of Object.entries(TEXTOS_DE_CONSENTIMIENTO)) {
      if (origen === 'GOOGLE' || origen === 'CUENTA') continue; // el mismo del registro

      expect(web).toMatch(
        new RegExp(`${origen}:\\s+'${texto.replace(/\./g, '\\.')}'`),
      );
    }
  });
});
