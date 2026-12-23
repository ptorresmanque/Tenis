import { Component, input, signal, viewChild } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatCheckbox } from '@angular/material/checkbox';

import { LugarDelConsentimiento, TEXTOS_DE_CONSENTIMIENTO } from '../core/consentimiento';

/**
 * La casilla con que se acepta la política de privacidad (T424), igual en todos los formularios.
 *
 * Nace sin marcar: un consentimiento marcado de antemano no lo dio nadie. El botón de enviar no
 * se deshabilita por ella; el formulario llama a `exigir()`, que explica qué falta y lleva el
 * foco. El enlace va fuera de la etiqueta para que tocarlo no la marque.
 */
@Component({
  selector: 'app-casilla-de-consentimiento',
  imports: [MatCheckbox, ReactiveFormsModule],
  host: { class: 'block' },
  template: `
    <mat-checkbox
      required
      [formControl]="control"
      [aria-describedby]="falta() && control.invalid ? 'consentimiento-error' : ''"
    >
      {{ textos[lugar()] }}
    </mat-checkbox>

    <!-- 33 px: donde empieza el texto de la casilla. -->
    <p class="ps-[33px] text-sm">
      @if (lugar() === 'TORNEO') {
        Puedes retirar este consentimiento cuando quieras.
      }
      <a href="/privacidad" target="_blank" class="inline-block py-1 underline"
        >Lee la política de privacidad</a
      >
    </p>

    @if (falta() && control.invalid) {
      <p id="consentimiento-error" role="alert" class="mt-1 ps-[33px] text-sm text-destructive">
        Para seguir, marca la casilla.
      </p>
    }
  `,
})
export class CasillaDeConsentimiento {
  readonly lugar = input.required<LugarDelConsentimiento>();

  protected readonly textos = TEXTOS_DE_CONSENTIMIENTO;
  protected readonly control = new FormControl(false, {
    nonNullable: true,
    validators: Validators.requiredTrue,
  });
  /** Se intentó enviar sin marcarla. */
  protected readonly falta = signal(false);

  private readonly casilla = viewChild.required(MatCheckbox);

  /** Si está marcada. Si no, muestra el error y le da el foco. */
  exigir(): boolean {
    if (this.control.valid) return true;

    this.falta.set(true);
    this.casilla().focus();
    return false;
  }

  /** Sin marcar otra vez, para el formulario que sigue a la vista: el siguiente es otra persona. */
  reiniciar(): void {
    this.control.reset();
    this.falta.set(false);
  }
}
