import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { TEXTOS_DE_CONSENTIMIENTO } from '../core/consentimiento';
import { CasillaDeConsentimiento } from './casilla-de-consentimiento';

/** T424: la casilla que se repite en los cinco lugares (`SPEC-consentimiento-y-carga.md`). */
describe('CasillaDeConsentimiento', () => {
  let fixture: ComponentFixture<CasillaDeConsentimiento>;

  const elemento = () => fixture.nativeElement as HTMLElement;
  const casilla = () => elemento().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const enviar = async () => {
    const paso = fixture.componentInstance.exigir();
    await fixture.whenStable();
    return paso;
  };

  beforeEach(async () => {
    fixture = TestBed.createComponent(CasillaDeConsentimiento);
    fixture.componentRef.setInput('lugar', 'CONTACTO');
    document.body.appendChild(fixture.nativeElement);
    await fixture.whenStable();
  });

  it('nace sin marcar, con las palabras de su lugar', () => {
    expect(casilla().checked).toBe(false);
    expect(casilla().labels?.[0].textContent?.trim()).toBe(TEXTOS_DE_CONSENTIMIENTO.CONTACTO);
  });

  it('enlaza la política en otra pestaña y fuera de la etiqueta, para que leerla no la marque', () => {
    const enlace = elemento().querySelector('a[href="/privacidad"]');

    expect(enlace?.getAttribute('target')).toBe('_blank');
    expect(enlace?.closest('label')).toBeNull();
  });

  it('sin marcar no deja pasar: muestra el error, lo une a la casilla y le da el foco', async () => {
    expect(elemento().textContent).not.toContain('marca la casilla');

    expect(await enviar()).toBe(false);

    const error = elemento().querySelector('[role="alert"]');
    expect(error?.textContent?.trim()).toBe('Para seguir, marca la casilla.');
    expect(casilla().getAttribute('aria-describedby')).toBe(error?.id);
    expect(document.activeElement).toBe(casilla());
  });

  it('al marcarla, el error se va y deja pasar', async () => {
    await enviar();

    casilla().click();
    await fixture.whenStable();

    expect(elemento().querySelector('[role="alert"]')).toBeNull();
    expect(await enviar()).toBe(true);
  });
});
