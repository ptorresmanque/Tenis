import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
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

  const montar = async (volver: string | null = '/mi-cuenta/cuota?pago=listo') => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: Router, useValue: { navigateByUrl } },
        {
          provide: Auth,
          useValue: { refrescar: async () => pasos.push('releer la sesión'), salir },
        },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap(volver ? { volver } : {}) } },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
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

  it('quien no quiere aceptar puede escribir al club o cerrar la sesión', async () => {
    expect(elemento().querySelector('a[href="mailto:contacto@fedal.cl"]')).not.toBeNull();

    boton('Cerrar sesión').click();
    await fixture.whenStable();

    expect(salir).toHaveBeenCalledOnce();
  });
});
