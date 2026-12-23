import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { describe, expect, it } from 'vitest';

import { routes } from '../../app.routes';
import { Auth, UsuarioActual } from './auth';

/**
 * T426 (`SPEC-consentimiento-y-carga.md`, C1). Corre con las rutas de verdad, como `conSesion`: lo
 * que importa es que cada pantalla de la cuenta pase por la política y que no se pierda a dónde
 * iba la persona.
 */
describe('la política antes de usar la cuenta', () => {
  const CUENTA: UsuarioActual = {
    id: 2,
    nombre: 'Camila',
    apellido: 'Vera',
    telefono: null,
    email: 'camila@clubdetenis.cl',
    esAdmin: false,
    esGestor: false,
    socioId: 7,
    socioActivo: true,
    socioAlDia: true,
    profesorId: null,
    debeAceptarPolitica: true,
  };
  const PROFESOR = { ...CUENTA, socioId: null, profesorId: 3 };
  const GESTOR = { ...CUENTA, socioId: null, esGestor: true };
  const ADMIN = { ...CUENTA, socioId: null, esAdmin: true };

  async function navegarCon(usuario: UsuarioActual | null, url: string) {
    const estado = signal<UsuarioActual | null>(null);

    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: Auth,
          useValue: { usuario: estado.asReadonly(), refrescar: async () => estado.set(usuario) },
        },
      ],
    });

    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);

    return TestBed.inject(Router).url;
  }
  const porAceptar = (volver: string) => `/aceptar-politica?volver=${encodeURIComponent(volver)}`;

  it.each([
    ['la socia en Mi cuenta', CUENTA, '/mi-cuenta/reservas'],
    ['la vuelta de Webpay', CUENTA, '/mi-cuenta/cuota?pago=listo'],
    ['la inscripción a un torneo', CUENTA, '/torneos/5/inscripcion'],
    ['el profesor en Clases', PROFESOR, '/administracion/clases'],
    ['el gestor en la agenda', GESTOR, '/administracion/reservas'],
    ['el administrador, con su consulta', ADMIN, '/administracion/personas?tipo=socios'],
  ])('**%s pasa por la política y conserva a dónde iba** (CO4)', async (_quien, usuario, url) => {
    expect(await navegarCon(usuario, url)).toBe(porAceptar(url));
  });

  it('a quien ya aceptó no se le pide', async () => {
    const lista = { ...CUENTA, debeAceptarPolitica: false };

    expect(await navegarCon(lista, '/mi-cuenta/cuota?pago=listo')).toBe(
      '/mi-cuenta/cuota?pago=listo',
    );
  });

  it('las páginas públicas se siguen viendo, y la inscripción sin cuenta también', async () => {
    expect(await navegarCon(CUENTA, '/privacidad')).toBe('/privacidad');
    TestBed.resetTestingModule();
    expect(await navegarCon(null, '/torneos/5/inscripcion')).toBe('/torneos/5/inscripcion');
  });

  describe('/aceptar-politica', () => {
    it('se abre con lo que falta por aceptar', async () => {
      const url = porAceptar('/mi-cuenta/reservas');

      expect(await navegarCon(CUENTA, url)).toBe(url);
    });

    it('sin sesión pide entrar, y después vuelve a aceptarla', async () => {
      const url = porAceptar('/mi-cuenta/reservas');

      expect(await navegarCon(null, url)).toBe(`/entrar?volver=${encodeURIComponent(url)}`);
    });

    it('**al volver de Google sin cuenta se abre sin sesión** (T427)', async () => {
      const url = '/aceptar-politica?con=google';

      expect(await navegarCon(null, url)).toBe(url);
    });

    it.each([
      ['/mi-cuenta/cuota?pago=listo', '/mi-cuenta/cuota?pago=listo'],
      ['//otro.cl', '/'],
      ['https://otro.cl', '/'],
      ['/\\\\otro.cl', '/'],
    ])('si ya aceptó, con volver=%s va a %s', async (volver, destino) => {
      const lista = { ...CUENTA, debeAceptarPolitica: false };

      expect(await navegarCon(lista, porAceptar(volver))).toBe(destino);
    });
  });
});
