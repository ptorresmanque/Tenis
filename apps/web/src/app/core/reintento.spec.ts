import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reintentarLecturas } from './reintento';

/** T434. Con el sitio saturado, una lectura se vuelve a pedir sola; una escritura, nunca. */
describe('reintentarLecturas', () => {
  let http: HttpClient;
  let servidor: HttpTestingController;

  const saturado = () =>
    servidor
      .expectOne('/api/x')
      .flush(
        { motivo: 'SATURADO', message: 'Hay muchas personas usando el sitio.' },
        { status: 503, statusText: 'Service Unavailable' },
      );

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(withInterceptors([reintentarLecturas])),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpClient);
    servidor = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    servidor.verify();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('**una lectura saturada se vuelve a pedir y la persona no se entera**', () => {
    const recibido = vi.fn();
    const error = vi.fn();
    http.get('/api/x').subscribe({ next: recibido, error });

    saturado();
    vi.advanceTimersByTime(2_000);
    servidor.expectOne('/api/x').flush(['canchas']);

    expect(recibido).toHaveBeenCalledWith(['canchas']);
    expect(error).not.toHaveBeenCalled();
  });

  it('se rinde al tercer 503 y entrega el error del servidor', () => {
    const error = vi.fn();
    http.get('/api/x').subscribe({ error });

    saturado();
    vi.advanceTimersByTime(2_000);
    saturado();
    vi.advanceTimersByTime(4_000);
    saturado();
    vi.advanceTimersByTime(60_000);

    expect(error).toHaveBeenCalledOnce();
    expect(error.mock.calls[0][0]).toMatchObject({ status: 503, error: { motivo: 'SATURADO' } });
  });

  it('la espera varía entre personas, para que no vuelvan todas juntas', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    http.get('/api/x').subscribe();
    saturado();
    vi.advanceTimersByTime(999);
    servidor.expectNone('/api/x');
    vi.advanceTimersByTime(1);
    servidor.expectOne('/api/x').flush([]);

    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    http.get('/api/x').subscribe();
    saturado();
    vi.advanceTimersByTime(1_499);
    servidor.expectNone('/api/x');
    vi.advanceTimersByTime(1);
    servidor.expectOne('/api/x').flush([]);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    '**un %s saturado no se repite nunca: podría reservar o pagar dos veces**',
    (metodo) => {
      const error = vi.fn();
      http.request(metodo, '/api/x', { body: {} }).subscribe({ error });

      saturado();
      vi.advanceTimersByTime(60_000);

      expect(error).toHaveBeenCalledOnce();
    },
  );

  it.each([
    [500, null],
    [404, { message: 'No está' }],
    // El del hosting, sin el motivo de la API: puede ser una caída larga.
    [503, 'Service Unavailable'],
  ])('un %i que no es saturación tampoco se repite', (status, cuerpo) => {
    const error = vi.fn();
    http.get('/api/x').subscribe({ error });

    servidor.expectOne('/api/x').flush(cuerpo, { status, statusText: 'Error' });
    vi.advanceTimersByTime(60_000);

    expect(error).toHaveBeenCalledOnce();
  });
});
