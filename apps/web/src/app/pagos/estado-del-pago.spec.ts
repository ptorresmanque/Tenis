import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Club } from '../club/club.service';
import { EstadoDelPago } from './estado-del-pago';

/** T443 (SPEC-pagos.md, PR4, PR5 y PR9). */
describe('EstadoDelPago', () => {
  const PAGO = {
    estado: 'POR_REGISTRAR',
    pagado: 'CUOTA',
    montoClp: 25000,
    codigo: 'abc123',
    // En las pruebas, un `#`: jsdom no navega, pero el fragmento sí cambia.
    retorno: '#el-retorno',
  };

  let fixture: ComponentFixture<EstadoDelPago>;
  let http: HttpTestingController;
  const correo = signal('club@ejemplo.cl');

  const abrir = (token: string | null = 'tok/1', cobro: string | null = null) => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { fragment: token, queryParamMap: convertToParamMap({ cobro }) },
          },
        },
        { provide: Club, useValue: { datos: () => ({ email: correo() }) } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(EstadoDelPago);
    fixture.detectChanges();
  };

  const pasar = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };

  const consultas = () => http.match((peticion) => peticion.url === '/api/pagos/estado');

  const responder = async (pago = PAGO) => {
    consultas().forEach((consulta) => consulta.flush(pago));
    await pasar(0);
  };

  const fallar = async (status = 503, cuerpo: unknown = 'caída') => {
    consultas().forEach((consulta) =>
      consulta.flush(cuerpo as string, { status, statusText: 'falla' }),
    );
    await pasar(0);
  };

  const elemento = () => fixture.nativeElement as HTMLElement;
  const texto = () => elemento().textContent!.replace(/\s+/g, ' ');
  const titulo = () => elemento().querySelector('h1')!.textContent!.trim();

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    location.hash = '';
    correo.set('club@ejemplo.cl');
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('**dice que se está registrando sin esperar a la API**', async () => {
    abrir();

    expect(titulo()).toBe('Estamos registrando tu pago');
    expect(texto()).toContain(
      'No pagues de nuevo ni cierres esta página. Le estamos preguntando a Webpay cómo quedó.',
    );
    expect(elemento().querySelector('mat-progress-bar')?.getAttribute('aria-label')).toBeTruthy();
    // El cambio de estado se anuncia: el título vive en una región viva.
    expect(elemento().querySelector('[role="status"] h1')).not.toBeNull();
    // El título y el texto siguen ahí con la API caída.
    await pasar(0);
    await fallar();
    expect(titulo()).toBe('Estamos registrando tu pago');
  });

  it('manda el token de la dirección', async () => {
    abrir();
    await pasar(0);

    expect(consultas()[0].request.params.get('token')).toBe('tok/1');
  });

  it('**pregunta cada 5 segundos, y cuando la base responde vuelve al retorno**', async () => {
    abrir();
    await pasar(0);
    await fallar();
    await pasar(4_999);
    expect(consultas()).toHaveLength(0);

    await pasar(1);
    await responder();
    expect(location.hash).toBe('#el-retorno');

    // Ya se fue: no sigue preguntando.
    await pasar(20_000);
    expect(consultas()).toHaveLength(0);
  });

  it('**recién abierta no vuelve al tiro**: el retorno acaba de mandarla acá', async () => {
    abrir();
    await pasar(0);
    await responder();

    expect(location.hash).toBe('');
  });

  it('una consulta que no termina no se junta con la siguiente, y la suelta a los 10 segundos', async () => {
    abrir();
    await pasar(0);
    expect(consultas()).toHaveLength(1);

    await pasar(9_999);
    expect(consultas()).toHaveLength(0);
    await pasar(5_001);
    expect(consultas()).toHaveLength(1);
  });

  it('**al minuto dice «en revisión», con el código, y no vuelve más al retorno**', async () => {
    abrir();
    await pasar(0);
    await responder();
    // La base se cayó de nuevo después de la primera respuesta.
    for (let i = 0; i < 11; i++) {
      await pasar(5_000);
      await fallar();
    }
    expect(titulo()).toBe('Estamos registrando tu pago');

    await pasar(5_000);
    expect(titulo()).toBe('Tu pago está en revisión');
    expect(texto()).toContain(
      'Puede que ya te hayan cobrado. No pagues de nuevo: el club lo va a revisar. ' +
        'Si necesitas una respuesta antes, escríbele con este código.',
    );
    expect(texto()).toContain('Cuota del club');
    expect(texto()).toContain('25.000');
    expect(texto()).toContain('abc123');
    expect(elemento().querySelector('mat-progress-bar')).toBeNull();

    consultas();
    await pasar(30_000);
    expect(consultas()).toHaveLength(0);
    expect(location.hash).toBe('');
  });

  it('**el minuto corre desde la primera vuelta, aunque el retorno la mande de nuevo acá**', async () => {
    abrir();
    await pasar(40_000);
    fixture.destroy();
    TestBed.resetTestingModule();

    abrir();
    await pasar(19_999);
    expect(titulo()).toBe('Estamos registrando tu pago');
    await pasar(1);
    expect(titulo()).toBe('Tu pago está en revisión');
  });

  it('otro pago en la misma pestaña tiene su propio minuto', async () => {
    abrir('uno');
    await pasar(60_000);
    fixture.destroy();
    TestBed.resetTestingModule();

    abrir('dos');
    await pasar(0);
    expect(titulo()).toBe('Estamos registrando tu pago');
  });

  it('**si al minuto no se alcanzó a leer el código, lo sigue buscando y no vuelve al retorno**', async () => {
    abrir();
    for (let i = 0; i < 13; i++) {
      await fallar();
      await pasar(5_000);
    }
    expect(titulo()).toBe('Tu pago está en revisión');
    expect(texto()).toContain('Buscando el código de tu pago');
    expect(texto()).not.toContain('Copiar el código');

    await responder();
    expect(texto()).toContain('abc123');
    expect(texto()).toContain('Copiar el código');
    expect(location.hash).toBe('');
  });

  it.each([
    ['RESERVA', 'Reserva de cancha'],
    ['CAMBIO_DE_RESERVA', 'Cambio de una reserva'],
    ['INSCRIPCION_TORNEO', 'Inscripción a un torneo'],
  ])('%s se lee «%s»', async (pagado, leido) => {
    abrir();
    await pasar(0);
    await responder({ ...PAGO, pagado });
    await pasar(5_000);
    await fallar();
    await pasar(55_000);

    expect(texto()).toContain(leido);
  });

  describe('en revisión', () => {
    const enRevision = async () => {
      abrir();
      await pasar(0);
      await responder();
      await pasar(5_000);
      await fallar();
      await pasar(55_000);
    };
    const boton = (nombre: string) =>
      [...elemento().querySelectorAll<HTMLElement>('button, a')].find((b) =>
        b.textContent!.includes(nombre),
      );

    it('copia el código y lo dice', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
      await enRevision();
      const abierto = vi.spyOn(TestBed.inject(MatSnackBar), 'open');

      boton('Copiar el código')!.click();
      await pasar(0);

      expect(writeText).toHaveBeenCalledWith('abc123');
      expect(abierto.mock.calls[0][0]).toBe('Código copiado');
    });

    it('si no se puede copiar, no dice que lo copió', async () => {
      vi.stubGlobal('navigator', {
        ...navigator,
        clipboard: { writeText: vi.fn().mockRejectedValue(new Error('sin permiso')) },
      });
      await enRevision();
      const abierto = vi.spyOn(TestBed.inject(MatSnackBar), 'open');

      boton('Copiar el código')!.click();
      await pasar(0);

      expect(abierto.mock.calls[0][0]).toBe('No se pudo copiar. Anótalo o sácale una foto.');
    });

    it('escribe al club con el código en el asunto', async () => {
      await enRevision();

      const href = boton('Escribir al club')!.getAttribute('href')!;
      expect(href).toMatch(/^mailto:club@ejemplo\.cl\?subject=/);
      expect(decodeURIComponent(href)).toContain('abc123');
    });

    it('sin correo del club, no ofrece escribirle', async () => {
      correo.set('');
      await enRevision();

      expect(boton('Copiar el código')).toBeDefined();
      expect(boton('Escribir al club')).toBeUndefined();
    });
  });

  /** T445 (C8): lo que ya no se va a registrar solo no espera el minuto ni vuelve al retorno. */
  describe('cuando el pago ya terminó', () => {
    const quieta = async () => {
      await pasar(70_000);
      expect(consultas()).toHaveLength(0);
      expect(location.hash).toBe('');
    };

    it('**en revisión: lo dice al tiro, con el código, y no rebota al retorno**', async () => {
      abrir();
      await pasar(0);
      await responder({ ...PAGO, estado: 'EN_REVISION' });

      expect(titulo()).toBe('Tu pago está en revisión');
      expect(texto()).toContain('abc123');
      await quieta();
    });

    it('**vencido y sin cobro: se acabó el tiempo, y puede intentarlo de nuevo**', async () => {
      abrir('tok/1', 'no');
      await pasar(0);
      await responder({ ...PAGO, estado: 'VENCIDO' });

      expect(titulo()).toBe('Se acabó el tiempo para pagar');
      expect(texto()).toContain('No te cobramos. Puedes intentarlo de nuevo.');
      expect(texto()).not.toContain('abc123');
      expect(elemento().querySelector('mat-progress-bar')).toBeNull();
      expect(elemento().querySelector('[role="status"] h1')).not.toBeNull();
      await quieta();
      expect(titulo()).toBe('Se acabó el tiempo para pagar');
    });

    it('**registrado pasado el minuto: vuelve a su pantalla de siempre, y no dice «en revisión»**', async () => {
      abrir();
      await pasar(60_000);
      fixture.destroy();
      TestBed.resetTestingModule();

      abrir();
      await pasar(0);
      await responder({ ...PAGO, estado: 'REGISTRADO' });
      expect(titulo()).toBe('Estamos registrando tu pago');

      await pasar(5_000);
      await responder({ ...PAGO, estado: 'REGISTRADO' });
      expect(location.hash).toBe('#el-retorno');
    });

    it('registrado justo antes del minuto, el minuto no lo pone en revisión', async () => {
      sessionStorage.setItem('pago:tok/1', String(Date.now() - 58_000));
      abrir();
      await pasar(0);
      await responder({ ...PAGO, estado: 'REGISTRADO' });
      await pasar(3_000);

      expect(titulo()).toBe('Estamos registrando tu pago');
    });

    it('**no se queda en el historial: «Atrás» no trae de vuelta esta página**', async () => {
      const antes = history.length;
      abrir();
      await pasar(0);
      await responder();
      await pasar(5_000);
      await responder();

      expect(location.hash).toBe('#el-retorno');
      expect(history.length).toBe(antes);
    });

    it('**vencido, sin saber si se cobró: no lo afirma, vuelve al retorno a preguntarlo**', async () => {
      abrir();
      await pasar(0);
      await responder({ ...PAGO, estado: 'VENCIDO' });
      expect(titulo()).toBe('Estamos registrando tu pago');

      await pasar(5_000);
      await responder({ ...PAGO, estado: 'VENCIDO' });
      expect(location.hash).toBe('#el-retorno');
    });

    it.each([
      ['EN_REVISION', 'Tu pago está en revisión'],
      ['POR_REGISTRAR', 'Estamos registrando tu pago'],
    ])('**la dirección sola no basta para decir «no te cobramos»: %s**', async (estado, leido) => {
      abrir('tok/1', 'no');
      expect(titulo()).toBe('Estamos registrando tu pago');
      await pasar(0);
      await responder({ ...PAGO, estado });

      expect(titulo()).toBe(leido);
    });
  });

  it('**un pago que no existe lo dice y deja de preguntar**', async () => {
    abrir();
    await pasar(0);
    await fallar(404, { motivo: 'PAGO_DESCONOCIDO' });

    expect(titulo()).toBe('No pudimos reconocer ese pago');
    expect(elemento().querySelector('mat-progress-bar')).toBeNull();
    await pasar(70_000);
    expect(consultas()).toHaveLength(0);
    expect(titulo()).toBe('No pudimos reconocer ese pago');
  });

  it('un 404 que no es de la API no es un pago desconocido', async () => {
    abrir();
    await pasar(0);
    await fallar(404, '<html>');

    expect(titulo()).toBe('Estamos registrando tu pago');
  });

  it('sin token en la dirección, no pregunta', async () => {
    abrir(null);
    await pasar(5_000);

    expect(consultas()).toHaveLength(0);
    expect(titulo()).toBe('No pudimos reconocer ese pago');
  });

  it('sin sessionStorage, igual acompaña y termina en revisión', async () => {
    const lee = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    abrir();
    expect(titulo()).toBe('Estamos registrando tu pago');
    await pasar(60_000);
    expect(titulo()).toBe('Tu pago está en revisión');
    lee.mockRestore();
  });
});
