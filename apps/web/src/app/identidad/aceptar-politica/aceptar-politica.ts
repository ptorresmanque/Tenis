import { HttpClient } from '@angular/common/http';
import { Component, inject, signal, viewChild } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { firstValueFrom } from 'rxjs';

import { Auth } from '../../core/auth/auth';
import { rutaDeVuelta } from '../../core/auth/ruta-de-vuelta';
import { CONSENTIMIENTO, CORREO_DE_PRIVACIDAD } from '../../core/consentimiento';
import { mensajeDelServidor } from '../../core/errores';
import { Aviso } from '../../ui/aviso';
import { CasillaDeConsentimiento } from '../../ui/casilla-de-consentimiento';

/**
 * Donde una cuenta que ya existía acepta la política antes de seguir (T426, opción A de
 * `SPEC-consentimiento-y-carga.md`). Llega desde los guards o desde la grilla, con la dirección a la
 * que iba en `?volver=`, y vuelve a ella. También cuando la política sube de versión.
 *
 * Y donde acepta quien entró con Google sin tener cuenta (T427): ahí no hay sesión, y aceptar
 * repite el paso por Google, porque hasta ese momento no se guardó nada suyo.
 */
@Component({
  selector: 'app-aceptar-politica',
  imports: [MatButton, RouterLink, Aviso, CasillaDeConsentimiento],
  template: `
    <h1 class="titular text-5xl sm:text-6xl">Antes de seguir</h1>
    <p class="mt-1 max-w-prose text-muted-foreground">
      @if (conGoogle) {
        Todavía no tienes cuenta en el club. Para crearla con Google, necesitamos que aceptes la
        política de privacidad. Después pasarás otra vez por Google.
      } @else {
        Para usar tu cuenta, necesitamos que aceptes la política de privacidad del club. Si la
        política cambia, te lo volveremos a pedir.
      }
    </p>

    <!-- novalidate: si no, el navegador frena el envío con su aviso y el de la casilla no sale. -->
    <form novalidate class="mt-6 grid gap-4" (submit)="$event.preventDefault(); aceptar()">
      <app-casilla-de-consentimiento lugar="REGISTRO" />

      @if (error(); as motivo) {
        <app-aviso variante="error">{{ motivo }}</app-aviso>
      }

      <button
        matButton="filled"
        type="submit"
        [disabled]="enviando()"
        [attr.aria-busy]="enviando()"
      >
        @if (conGoogle) {
          {{ enviando() ? 'Abriendo Google…' : 'Crear cuenta con Google' }}
        } @else {
          {{ enviando() ? 'Guardando…' : 'Aceptar y seguir' }}
        }
      </button>
    </form>

    <div class="mt-6 grid justify-items-start gap-2">
      <p class="text-sm text-muted-foreground">
        ¿No quieres aceptarla o tienes dudas? Escríbenos a
        <a [href]="'mailto:' + correo" class="font-semibold text-primary underline">{{ correo }}</a
        >.
      </p>
      <!-- El margen saca el relleno del botón: así su texto parte donde el resto. -->
      @if (conGoogle) {
        <a matButton routerLink="/entrar" class="-ms-3">Volver a «Entrar»</a>
      } @else {
        <button matButton type="button" class="-ms-3" (click)="salir()">Cerrar sesión</button>
      }
    </div>
  `,
})
export class AceptarPolitica {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly ruta = inject(ActivatedRoute);
  private readonly casilla = viewChild.required(CasillaDeConsentimiento);

  /** Sin sesión, el guard solo deja pasar a quien vuelve de Google sin cuenta. */
  protected readonly conGoogle = this.auth.usuario() === null;
  protected readonly correo = CORREO_DE_PRIVACIDAD;
  protected readonly enviando = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async aceptar(): Promise<void> {
    this.error.set(null);
    if (this.enviando() || !this.casilla().exigir()) return;

    this.enviando.set(true);
    const volver = rutaDeVuelta(this.ruta.snapshot.queryParamMap.get('volver'));

    try {
      if (this.conGoogle) {
        const { url } = await firstValueFrom(
          this.http.post<{ url: string }>('/api/auth/google', CONSENTIMIENTO),
        );
        location.assign(url);
        return;
      }

      await firstValueFrom(this.http.post('/api/yo/consentimiento', CONSENTIMIENTO));
      // Los guards miran la sesión guardada: sin releerla, lo devolverían acá.
      await this.auth.refrescar();
      // `replaceUrl`: «atrás» no vuelve a una página que ya no tiene nada que pedir.
      await this.router.navigateByUrl(volver, { replaceUrl: true });
    } catch (falla: unknown) {
      if ((falla as { status?: number }).status === 401) {
        // La sesión venció con la página abierta: a entrar, y de ahí a donde iba.
        await this.auth.refrescar();
        await this.router.navigateByUrl(`/entrar?volver=${encodeURIComponent(volver)}`);
        return;
      }

      this.error.set(
        mensajeDelServidor(
          falla,
          'No pudimos seguir. Revisa tu conexión y prueba de nuevo.',
          // 409: la política cambió con la página abierta, y hay que recargar. 503: el servidor no
          // tiene Google configurado, y el mensaje ofrece el registro con correo.
          [400, 409, 503],
        ),
      );
    } finally {
      this.enviando.set(false);
    }
  }

  protected async salir(): Promise<void> {
    this.error.set(null);

    try {
      await this.auth.salir();
    } catch {
      this.error.set('No pudimos cerrar tu sesión. Revisa tu conexión y prueba de nuevo.');
    }
  }
}
