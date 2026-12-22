import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CONSENTIMIENTO } from '../../core/consentimiento';
import { Registro } from './registro';

/**
 * D9. Crear la cuenta es entregar datos personales: el formulario tiene que decir
 * antes quién puede tener una y dónde se lee qué se hace con ellos.
 */
describe('Registro', () => {
  let fixture: ComponentFixture<Registro>;
  let http: HttpTestingController;

  const elemento = () => fixture.nativeElement as HTMLElement;
  const texto = () => elemento().textContent.replace(/\s+/g, ' ');
  const casilla = () => elemento().querySelector<HTMLInputElement>('input[type="checkbox"]')!;

  const llenar = async () => {
    const datos = {
      'given-name': 'Ana',
      'family-name': 'Prueba',
      email: 'ana@ejemplo.cl',
      'new-password': 'raqueta lluviosa 44',
    };
    for (const [campoDe, valor] of Object.entries(datos)) {
      const campo = elemento().querySelector<HTMLInputElement>(`[autocomplete="${campoDe}"]`)!;
      campo.value = valor;
      campo.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await fixture.whenStable();
  };
  const enviar = async () => {
    elemento().querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await fixture.whenStable();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(Registro);
    await fixture.whenStable();
  });

  afterEach(() => http.verify());

  it('enlaza la política de privacidad en otra pestaña, para no perder lo escrito', () => {
    const enlaces = elemento().querySelectorAll('form a[href="/privacidad"]');

    expect(enlaces).toHaveLength(1);
    expect(enlaces[0].getAttribute('target')).toBe('_blank');
  });

  it('dice para qué sirve la cuenta, y cómo la vincula el socio (P13)', () => {
    expect(texto()).toContain(
      'Con tu cuenta reservas más rápido, ves tus reservas y te inscribes en torneos. Si ya ' +
        'eres socio, usa el correo que diste en el club.',
    );
  });

  it('una sola casilla pide la mayoría de edad y la política, y nace sin marcar (C4)', () => {
    // Los menores juegan con un adulto responsable, que es quien tiene la cuenta.
    expect(elemento().querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(casilla().labels?.[0].textContent).toContain(
      'Soy mayor de 18 años y acepto la política de privacidad del club.',
    );
    expect(casilla().checked).toBe(false);
  });

  it('sin la casilla no manda nada, y dice qué falta (T425)', async () => {
    await llenar();
    await enviar();

    http.expectNone('/api/auth/registro');
    expect(texto()).toContain('Para seguir, marca la casilla.');
  });

  it('con la casilla, manda la aceptación y la versión que mostró', async () => {
    await llenar();
    casilla().click();
    await enviar();

    const pedido = http.expectOne('/api/auth/registro');
    expect(pedido.request.body).toMatchObject({ email: 'ana@ejemplo.cl', ...CONSENTIMIENTO });
    pedido.flush({ mensaje: 'Listo.' });
  });

  it('si la política cambió con la pestaña abierta, muestra que hay que recargar', async () => {
    await llenar();
    casilla().click();
    await enviar();

    http
      .expectOne('/api/auth/registro')
      .flush(
        { motivo: 'POLITICA_CAMBIO', message: 'La política de privacidad cambió. Recarga.' },
        { status: 409, statusText: 'Conflict' },
      );

    await vi.waitFor(() => expect(texto()).toContain('La política de privacidad cambió'));
  });
});
