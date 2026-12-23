import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Auth } from '../../core/auth/auth';
import { CONSENTIMIENTO } from '../../core/consentimiento';
import { AceptarPolitica } from './aceptar-politica';

/** T426: la página donde una cuenta de antes acepta la política y sigue a donde iba. */
describe('AceptarPolitica', () => {
  let fixture: ComponentFixture<AceptarPolitica>;
  let http: HttpTestingController;
  const pasos: string[] = [];
  const navigateByUrl = vi.fn<(url: string, extras?: object) => Promise<unknown>>(async (url) =>
    pasos.push(`ir a ${url}`),
  );
  const salir = vi.fn();

  const elemento = () => fixture.nativeElement as HTMLElement;
  const texto = () => elemento().textContent.replace(/\s+/g, ' ');
  const boton = (nombre: string) =>
    [...elemento().querySelectorAll('button')].find((b) => b.textContent?.includes(nombre))!;

  const montar = async (
    volver: string | null = '/mi-cuenta/cuota?pago=listo',
    usuario: object | null = { id: 2 },
  ) => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        {
          provide: Auth,
          useValue: {
            usuario: () => usuario,
            refrescar: async () => pasos.push('releer la sesión'),
            salir,
          },
        },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap(volver ? { volver } : {}) } },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockImplementation(navigateByUrl as never);
    fixture = TestBed.createComponent(AceptarPolitica);
    await fixture.whenStable();
  };
  const aceptar = async () => {
    elemento().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    boton('Aceptar y seguir').click();
    await fixture.whenStable();
    return http.expectOne('/api/yo/consentimiento');
  };

  beforeEach(async () => {
    pasos.length = 0;
    vi.clearAllMocks();
    await montar();
  });
  afterEach(() => http.verify());

  it('**acepta, relee la sesión y recién ahí sigue a donde iba** (CO4)', async () => {
    const pedido = await aceptar();
    expect(pedido.request.body).toEqual(CONSENTIMIENTO);
    pedido.flush(null, { status: 204, statusText: 'No Content' });

    // En ese orden: con la sesión vieja, el guard lo devolvería a esta página.
    await vi.waitFor(() =>
      expect(pasos).toEqual(['releer la sesión', 'ir a /mi-cuenta/cuota?pago=listo']),
    );
    expect(navigateByUrl.mock.calls[0][1]).toEqual({ replaceUrl: true });
  });

  it.each([['//otro.cl'], ['https://otro.cl'], [null]])(
    'con volver=%s, va al inicio y no sale del sitio',
    async (volver) => {
      await montar(volver);
      (await aceptar()).flush(null);

      await vi.waitFor(() => expect(pasos.at(-1)).toBe('ir a /'));
    },
  );

  it('sin la casilla no manda nada, y dice qué falta', async () => {
    boton('Aceptar y seguir').click();
    await fixture.whenStable();

    http.expectNone('/api/yo/consentimiento');
    expect(texto()).toContain('Para seguir, marca la casilla.');
  });

  it('si la política cambió con la página abierta, dice que hay que recargar', async () => {
    (await aceptar()).flush(
      { motivo: 'POLITICA_CAMBIO', message: 'La política de privacidad cambió. Recarga.' },
      { status: 409, statusText: 'Conflict' },
    );

    await vi.waitFor(() => expect(texto()).toContain('La política de privacidad cambió'));
    expect(pasos).toEqual([]);
  });

  it('**si la sesión venció, lleva a entrar y conserva a dónde iba**', async () => {
    (await aceptar()).flush(null, { status: 401, statusText: 'Unauthorized' });

    // Relee la sesión antes de navegar: si no, `/entrar` lo devolvería por tenerla abierta.
    await vi.waitFor(() =>
      expect(pasos).toEqual([
        'releer la sesión',
        `ir a /entrar?volver=${encodeURIComponent('/mi-cuenta/cuota?pago=listo')}`,
      ]),
    );
  });

  it('quien no quiere aceptar puede escribir al club o cerrar la sesión', async () => {
    expect(elemento().querySelector('a[href="mailto:contacto@fedal.cl"]')).not.toBeNull();

    boton('Cerrar sesión').click();
    await fixture.whenStable();

    expect(salir).toHaveBeenCalledOnce();
  });

  describe('sin cuenta, al volver de Google (T427)', () => {
    const crear = async () => {
      elemento().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      boton('Crear cuenta con Google').click();
      await fixture.whenStable();
      return http.expectOne('/api/auth/google');
    };

    beforeEach(() => montar(null, null));
    afterEach(() => history.replaceState(null, '', ' '));

    it('**aceptar repite el paso por Google, y no toca ninguna cuenta**', async () => {
      const pedido = await crear();
      expect(pedido.request.method).toBe('POST');
      expect(pedido.request.body).toEqual(CONSENTIMIENTO);
      // Un ancla en vez de la dirección de Google: es lo que jsdom sabe seguir.
      pedido.flush({ url: '#a-google' });

      await vi.waitFor(() => expect(location.hash).toBe('#a-google'));
      expect(pasos).toEqual([]);
    });

    it('dice que todavía no tiene cuenta y ofrece volver, no cerrar una sesión que no hay', () => {
      expect(texto()).toContain('Todavía no tienes cuenta');
      expect(elemento().querySelector('a[href="/entrar"]')).not.toBeNull();
      expect(boton('Cerrar sesión')).toBeUndefined();
    });

    it('sin la casilla no va a ninguna parte', async () => {
      boton('Crear cuenta con Google').click();
      await fixture.whenStable();

      http.expectNone('/api/auth/google');
      expect(texto()).toContain('Para seguir, marca la casilla.');
    });

    it('si Google no está disponible, dice cómo crear la cuenta', async () => {
      (await crear()).flush(
        { message: 'Crea tu cuenta con correo y contraseña.' },
        { status: 503, statusText: 'Service Unavailable' },
      );

      await vi.waitFor(() => expect(texto()).toContain('Crea tu cuenta con correo y contraseña.'));
    });
  });
});
