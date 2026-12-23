import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatProgressBar } from '@angular/material/progress-bar';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute } from '@angular/router';
import { catchError, EMPTY, exhaustMap, map, takeWhile, timeout, timer } from 'rxjs';

import { enPesos } from '../catalogo-canchas/reloj-del-club';
import { Club } from '../club/club.service';
import { Esqueleto } from '../ui/esqueleto';
import { LO_HECHO } from '../ui/material';

/** Espejo de `EstadoDelPago` en la API. */
interface Pago {
  /** `VENCIDO` no dice si se cobró: eso lo averigua el retorno. */
  estado: 'POR_REGISTRAR' | 'REGISTRADO' | 'EN_REVISION' | 'VENCIDO';
  pagado: 'RESERVA' | 'CAMBIO_DE_RESERVA' | 'CUOTA' | 'INSCRIPCION_TORNEO';
  montoClp: number;
  codigo: string;
  retorno: string;
}

const QUE_PAGASTE: Record<Pago['pagado'], string> = {
  RESERVA: 'Reserva de cancha',
  CAMBIO_DE_RESERVA: 'Cambio de una reserva',
  CUOTA: 'Cuota del club',
  INSCRIPCION_TORNEO: 'Inscripción a un torneo',
};

/** Cada cuánto pregunta, cuánto espera una respuesta y cuándo deja de insistir (PR4). */
const CADA_MS = 5_000;
const ESPERA_MS = 10_000;
const PLAZO_MS = 60_000;

/**
 * La página que acompaña a quien pagó mientras su pago se registra (T443, SPEC-pagos.md PR4).
 *
 * El retorno de Webpay manda acá cuando la base no alcanzó a anotar el pago. La página pregunta
 * si la base volvió y, cuando responde, **vuelve al retorno**, que es el que registra y deja a la
 * persona en su pantalla de siempre. Acá no se confirma nada.
 *
 * Al minuto deja de insistir y dice «en revisión», con el código que el club busca en Finanzas. Si
 * el pago ya terminó así, o venció sin cobro, lo dice al tiro (T445).
 */
@Component({
  selector: 'app-estado-del-pago',
  imports: [Esqueleto, MatButton, MatIcon, MatProgressBar],
  template: `
    <section class="mx-auto max-w-lg py-10">
      <!-- La región viva no se reemplaza al cambiar de estado: así se anuncia el texto nuevo sin
           mover el foco. -->
      <div role="status" class="text-center">
        <h1 class="titular text-4xl sm:text-5xl">{{ mensaje().titulo }}</h1>
        <p class="mt-4 text-muted-foreground">{{ mensaje().texto }}</p>
      </div>

      @switch (vista()) {
        @case ('registrando') {
          <mat-progress-bar class="mt-8" mode="indeterminate" aria-label="Registrando tu pago" />
        }
        @case ('en-revision') {
          @if (pago(); as datos) {
            <dl class="mt-8 grid gap-3 bg-card p-6 shadow-md sm:grid-cols-2">
              <div>
                <dt class="text-sm text-muted-foreground">Qué pagaste</dt>
                <dd class="font-semibold">{{ QUE_PAGASTE[datos.pagado] }}</dd>
              </div>
              <div>
                <dt class="text-sm text-muted-foreground">Monto</dt>
                <dd class="font-semibold">{{ enPesos(datos.montoClp) }}</dd>
              </div>
              <div class="sm:col-span-2">
                <dt class="text-sm text-muted-foreground">Código</dt>
                <dd class="font-semibold break-all">{{ datos.codigo }}</dd>
              </div>
            </dl>

            <div class="mt-8 flex flex-wrap justify-center gap-3">
              <button matButton="filled" type="button" (click)="copiar(datos.codigo)">
                <mat-icon aria-hidden="true">content_copy</mat-icon>
                Copiar el código
              </button>
              @if (correo(); as enlace) {
                <a matButton="outlined" [href]="enlace">
                  <mat-icon aria-hidden="true">mail</mat-icon>
                  Escribir al club
                </a>
              }
            </div>
          } @else {
            <app-esqueleto
              class="mt-8 flex justify-center"
              compacto
              etiqueta="Buscando el código de tu pago…"
            />
          }
        }
      }
    </section>
  `,
})
export class EstadoDelPago {
  protected readonly QUE_PAGASTE = QUE_PAGASTE;
  protected readonly enPesos = enPesos;

  private readonly http = inject(HttpClient);
  private readonly snackBar = inject(MatSnackBar);
  private readonly club = inject(Club).datos;

  protected readonly pago = signal<Pago | null>(null);
  protected readonly vista = signal<'registrando' | 'en-revision' | 'vencido' | 'desconocido'>(
    'registrando',
  );

  /** Ya se fue al retorno: no pregunta más mientras el navegador cambia de página. */
  private volviendo = false;

  protected readonly mensaje = computed(() => {
    switch (this.vista()) {
      case 'registrando':
        return {
          titulo: 'Estamos registrando tu pago',
          texto:
            'No pagues de nuevo ni cierres esta página. Le estamos preguntando a Webpay cómo quedó.',
        };
      case 'en-revision':
        return {
          titulo: 'Tu pago está en revisión',
          texto:
            'Puede que ya te hayan cobrado. No pagues de nuevo: el club lo va a revisar. ' +
            'Si necesitas una respuesta antes, escríbele con este código.',
        };
      case 'vencido':
        return {
          titulo: 'Se acabó el tiempo para pagar',
          texto: 'No te cobramos. Puedes intentarlo de nuevo.',
        };
      case 'desconocido':
        return {
          titulo: 'No pudimos reconocer ese pago',
          texto: 'Si te cobraron, escribe al club con la hora y el día.',
        };
    }
  });

  protected readonly correo = computed(() => {
    const { email } = this.club();
    const codigo = this.pago()?.codigo;

    return email && codigo
      ? `mailto:${email}?subject=${encodeURIComponent(`Pago en revisión, código ${codigo}`)}`
      : null;
  });

  constructor() {
    // En el fragmento, para que la dirección de esta página no lleve el token al servidor.
    const { fragment: token, queryParamMap } = inject(ActivatedRoute).snapshot;
    // Lo pone el retorno después de preguntarle a Webpay. No basta solo: la dirección la puede
    // escribir cualquiera, y el pago además tiene que estar vencido.
    const sinCobro = queryParamMap.get('cobro') === 'no';
    if (!token) {
      this.vista.set('desconocido');
      return;
    }

    timer(Math.max(0, primeraVuelta(token) + PLAZO_MS - Date.now()))
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        if (this.vista() === 'registrando' && this.pago()?.estado !== 'REGISTRADO') {
          this.vista.set('en-revision');
        }
      });

    // `exhaustMap`: con la base ahogada, una consulta lenta no se junta con la siguiente.
    timer(0, CADA_MS)
      .pipe(
        takeWhile(() => this.falta()),
        exhaustMap((vuelta) =>
          this.http.get<Pago>('/api/pagos/estado', { params: { token } }).pipe(
            timeout(ESPERA_MS),
            map((pago) => ({ pago, vuelta })),
            catchError((falla: unknown) => {
              if (esDesconocido(falla)) this.vista.set('desconocido');
              return EMPTY;
            }),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe(({ pago, vuelta }) => {
        this.pago.set(pago);
        // Aunque haya pasado el minuto: su pantalla de siempre ya puede contarlo.
        if (pago.estado === 'REGISTRADO') this.vista.set('registrando');
        if (pago.estado === 'EN_REVISION') this.vista.set('en-revision');
        if (pago.estado === 'VENCIDO' && sinCobro) this.vista.set('vencido');
        // La primera solo trae los datos: el retorno acaba de mandar a la persona acá, y volver
        // al tiro sería rebotar entre los dos.
        if (vuelta === 0 || this.vista() !== 'registrando') return;

        this.volviendo = true;
        // Sin dejar rastro en el historial: «Atrás» no debe traer de vuelta esta página.
        location.replace(pago.retorno);
      });
  }

  /** Mientras se registra, cada 5 segundos. En revisión, solo hasta tener el código que mostrar. */
  private falta(): boolean {
    return (
      !this.volviendo &&
      (this.vista() === 'registrando' || (this.vista() === 'en-revision' && this.pago() === null))
    );
  }

  protected async copiar(codigo: string): Promise<void> {
    let aviso = 'Código copiado';
    try {
      await navigator.clipboard.writeText(codigo);
    } catch {
      // Sin permiso o sin API: el código sigue a la vista.
      aviso = 'No se pudo copiar. Anótalo o sácale una foto.';
    }
    this.snackBar.open(aviso, undefined, LO_HECHO);
  }
}

/**
 * Cuándo llegó la persona por primera vez con este pago. Se guarda en la pestaña porque el retorno
 * puede mandarla acá varias veces, y el minuto se cuenta desde la primera.
 */
function primeraVuelta(token: string): number {
  const llave = `pago:${token}`;
  const ahora = Date.now();
  try {
    const guardada = Number(sessionStorage.getItem(llave));
    if (guardada > 0) return guardada;
    sessionStorage.setItem(llave, String(ahora));
  } catch {
    // Sin almacenamiento, el minuto corre desde esta carga.
  }
  return ahora;
}

/** El 404 de la API, que trae su motivo; el del hosting no dice nada del pago. */
function esDesconocido(falla: unknown): boolean {
  return (
    falla instanceof HttpErrorResponse &&
    (falla.error as { motivo?: string } | null)?.motivo === 'PAGO_DESCONOCIDO'
  );
}
