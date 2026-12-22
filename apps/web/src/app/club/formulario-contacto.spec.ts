import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { signal } from '@angular/core';

import { Auth, UsuarioActual } from '../core/auth/auth';
import { CONSENTIMIENTO } from '../core/consentimiento';
import { valoresDe } from '../testing/elegir';
import { Contacto } from './contacto.service';
import { FormularioContacto } from './formulario-contacto';

/**
 * T38. El formulario del sitio: por acá entra quien todavía no es del club.
 *
 * Lo que este archivo ataja es que la pantalla **se coma el motivo del rechazo**. El
 * servidor tiene dos frases escritas para leerse —"deja un correo o un teléfono" y el
 * 429 con su plazo— y quien las necesita es alguien de afuera que, si no entiende qué
 * pasó, no vuelve a intentarlo: se pierde el interesado, que es justo lo que este
 * formulario existe para no perder.
 */
describe('FormularioContacto', () => {
  let fixture: ComponentFixture<FormularioContacto>;
  let api: { enviar: ReturnType<typeof vi.fn> };

  const montar = async (usuario: Partial<UsuarioActual> | null = null) => {
    api = { enviar: vi.fn().mockResolvedValue({ id: 1 }) };
    const sesion = signal(usuario);
    /** La sesión venció: al releerla, no hay nadie. */
    const refrescar = async () => sesion.set(null);

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: Contacto, useValue: api },
        { provide: Auth, useValue: { usuario: sesion, refrescar } },
      ],
    });

    fixture = TestBed.createComponent(FormularioContacto);
    await fixture.whenStable();
    fixture.detectChanges();
  };

  const elemento = () => fixture.nativeElement as HTMLElement;
  const escribir = (nombre: string, valor: string) => {
    const campo = elemento().querySelector<HTMLInputElement>(`[name="${nombre}"]`)!;
    campo.value = valor;
    campo.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  };
  const casilla = () => elemento().querySelector<HTMLInputElement>('input[type="checkbox"]');
  const enviar = async () => {
    elemento().querySelector('form')?.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    await montar();
    casilla()?.click();
  });

  it('no pide cuenta: es la barrera que viene a sacar', () => {
    expect(elemento().textContent).toContain('No hace falta tener cuenta');
  });

  it('manda lo que la persona escribió, con el tipo elegido', async () => {
    escribir('nombre', 'Ana Interesada');
    escribir('email', 'ana@ejemplo.cl');

    await enviar();

    expect(api.enviar).toHaveBeenCalledWith(
      expect.objectContaining({
        tipo: 'SOCIO',
        nombre: 'Ana Interesada',
        email: 'ana@ejemplo.cl',
        ...CONSENTIMIENTO,
      }),
    );
  });

  describe('el consentimiento (T424)', () => {
    it('sin la casilla no manda nada, y conserva lo escrito', async () => {
      await montar();
      escribir('nombre', 'Ana Interesada');

      await enviar();

      expect(api.enviar).not.toHaveBeenCalled();
      expect(elemento().textContent).toContain('Para seguir, marca la casilla.');
      expect(elemento().querySelector<HTMLInputElement>('[name="nombre"]')?.value).toBe(
        'Ana Interesada',
      );
    });

    it('a quien ya aceptó con su cuenta no se la muestra, ni dice que la marcó', async () => {
      await montar({ debeAceptarPolitica: false });

      expect(casilla()).toBeNull();
      await enviar();

      expect(api.enviar).toHaveBeenCalledOnce();
      expect(api.enviar.mock.calls[0][0]).not.toHaveProperty('aceptaPolitica');
    });

    it('**si la sesión venció, aparece la casilla y no se pierde lo escrito**', async () => {
      await montar({ debeAceptarPolitica: false });
      api.enviar.mockRejectedValue({
        status: 400,
        error: { motivo: 'POLITICA_CAMBIO', message: 'La política cambió. Recarga la página.' },
      });
      escribir('nombre', 'Ana Interesada');

      await enviar();

      expect(casilla()).not.toBeNull();
      expect(elemento().textContent).toContain('Para seguir, lee la política y marca la casilla.');
      expect(elemento().textContent).not.toContain('Recarga la página');
      expect(elemento().querySelector<HTMLInputElement>('[name="nombre"]')?.value).toBe(
        'Ana Interesada',
      );
    });

    it('a la cuenta que no aceptó la versión vigente sí se la muestra', async () => {
      await montar({ debeAceptarPolitica: true });

      expect(casilla()).not.toBeNull();
    });
  });

  it('enviado, agradece y no deja mandar dos veces lo mismo', async () => {
    escribir('nombre', 'Ana Interesada');
    escribir('email', 'ana@ejemplo.cl');

    await enviar();

    expect(elemento().textContent).toContain('Recibimos tu mensaje');
    // El formulario desaparece: sin esto, quien no vea el aviso vuelve a apretar y el
    // club recibe la misma consulta tres veces.
    expect(elemento().querySelector('form')).toBeNull();
  });

  it('**el motivo del rechazo se muestra tal como lo escribió el servidor**', async () => {
    api.enviar.mockRejectedValue({
      error: {
        message: 'Deja un correo o un teléfono, o el club no va a poder contestarte.',
      },
    });

    escribir('nombre', 'Ana Interesada');
    await enviar();

    expect(elemento().textContent).toContain('Deja un correo o un teléfono');
    // Y el formulario sigue ahí, con lo que la persona ya había escrito.
    expect(elemento().querySelector('form')).not.toBeNull();
  });

  it('el freno del servidor llega con su plazo, no como un error genérico', async () => {
    api.enviar.mockRejectedValue({
      error: { message: 'Recibimos varias consultas tuyas. Espera 15 minutos…' },
    });

    escribir('nombre', 'Ana Interesada');
    escribir('email', 'ana@ejemplo.cl');
    await enviar();

    expect(elemento().textContent).toContain('15 minutos');
  });

  it('abre con «Quiero ser socio» elegido, y el botón dice «Enviar mensaje» (P12)', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(elemento().querySelector('.mat-mdc-select-value-text')?.textContent?.trim()).toBe(
      'Quiero ser socio',
    );
    expect(elemento().querySelector('button[type="submit"]')?.textContent?.trim()).toBe(
      'Enviar mensaje',
    );
  });

  it('los cuatro públicos del club están en el selector', () => {
    const opciones = valoresDe(fixture, 'mat-select');

    expect(opciones).toEqual(['SOCIO', 'CLASES', 'EMPRESA', 'OTRO']);
  });
});
