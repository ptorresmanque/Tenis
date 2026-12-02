import { Component, computed, inject, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButton } from '@angular/material/button';
// Las piezas y no los módulos: un NgModule no se puede diferir, y la tabla y los chips van
// en el @defer de los torneos.
import {
  MatCell,
  MatCellDef,
  MatColumnDef,
  MatHeaderCell,
  MatHeaderCellDef,
  MatHeaderRow,
  MatHeaderRowDef,
  MatRow,
  MatRowDef,
  MatTable,
} from '@angular/material/table';
import { MatChip, MatChipAvatar, MatChipSet } from '@angular/material/chips';
import { MatIcon } from '@angular/material/icon';

import { Disponibilidad, GrillaDeCancha } from '../catalogo-canchas/disponibilidad';
import { Marcador } from '../catalogo-canchas/marcador';
import {
  diaEnPalabras,
  enPesos,
  fechaEnElClub,
  horaEnElClub,
  hoyEnElClub,
  mananaEnElClub,
} from '../catalogo-canchas/reloj-del-club';
import { Auth } from '../core/auth/auth';
import { TIENDA_EN_LINEA } from '../club/tienda-en-linea';
import { TiendaYCafeteria } from '../club/tienda-y-cafeteria';
import { CartelDelTorneo } from '../torneos/publico/cartel-del-torneo';
import { aceptaInscripciones, CategoriaPublica, Torneos } from '../torneos/torneos.service';
import { Cinta } from '../ui/cinta';
import { Esqueleto } from '../ui/esqueleto';
import { Foto } from '../ui/foto';
import { publicarElClub } from '../seo/datos-estructurados';

/**
 * La portada.
 *
 * **Es el marcador de un partido en curso, no el folleto de un club.** Esa es la
 * decisión que ordena todo lo demás y está escrita en el contrato de dirección
 * de esta superficie. En la práctica significa tres cosas: el azul ocupa
 * regiones enteras en vez de aparecer como acento, las secciones son bandas
 * horizontales de altura desigual en vez de tarjetas iguales en una retícula, y
 * **cada banda reserva el blanco puro para un solo dato**, que es el que hay que
 * leer desde lejos.
 *
 * Lo que reemplaza: seis secciones con la misma forma —caja blanca, borde gris,
 * sombra chica— repetida veinte veces. La auditoría del 2026-09-08 midió que esa
 * era la única familia de composición del sitio entero.
 *
 * **Muestra horas de verdad, no un folleto.** Las que se ofrecen salen de la
 * misma consulta que la grilla, así que el precio y la disponibilidad son los del
 * momento: una portada con horarios inventados envejece el mismo día.
 *
 * **Los dos caminos pesan igual.** El club quiere las dos cosas —que alguien
 * arriende una hora y que alguien se asocie— y lo dijo así el 2026-09-08. No hay
 * botón primario y secundario: hay dos entradas, cada una con su bloque.
 */
@Component({
  selector: 'app-inicio',
  imports: [
    MatButton,
    RouterLink,
    CartelDelTorneo,
    Cinta,
    Esqueleto,
    Foto,
    Marcador,
    TiendaYCafeteria,
    MatTable,
    MatColumnDef,
    MatHeaderCellDef,
    MatHeaderCell,
    MatCellDef,
    MatCell,
    MatHeaderRowDef,
    MatHeaderRow,
    MatRowDef,
    MatRow,
    MatChipSet,
    MatChip,
    MatChipAvatar,
    MatIcon,
  ],
  template: `
    <!--
      BANDA 1 — La foto y la promesa.

      Cuatro elementos de texto y ni uno más: el titular, la bajada, y los dos
      caminos. Las horas libres, que son el dato por el que alguien entra, van en
      la banda siguiente y no acá: meterlas dentro convertiría el primer momento
      en una lista de cosas.
    -->
    <section
      class="relative isolate a-sangre overflow-hidden hero-animado"
      aria-labelledby="promesa"
    >
      <!-- La vista aérea, que antes era la de El club (T305, SPEC-sitio.md D7). -->
      <app-foto
        descripcion="Vista aérea del club: los galpones de las canchas techadas y dos canchas al aire libre"
        proporcion="16/9"
        src="/fotos/el-club.jpg"
        [prioritaria]="true"
        claseCaja="min-h-[32rem] sm:min-h-[34rem] sm:max-h-[calc(100dvh-11rem)]"
      />

      <!--
        El scrim va de abajo hacia arriba y no cubre parejo: una foto tapada
        entera deja de ser una foto.

        Es azul y no negro porque el tinte del color de cancha es la mitad del
        lenguaje de esta portada; un velo negro la volvería una foto oscurecida
        y nada más. Cuánto cubre está en velo-foto, en styles.css.
      -->
      <div
        class="absolute inset-0 velo-foto"
        aria-hidden="true"
      ></div>

      <div
        class="absolute inset-0 flex flex-col justify-end gap-4 py-6 px-sangre-6 text-on-campo
               texto-sobre-foto hero-texto sm:py-10 sm:px-sangre-10"
      >
        <!-- En dos líneas a todo ancho, como en la propuesta: en una sola, a
             1280px, el titular era una tira y dejaba de ser un titular. -->
        <h1 id="promesa" class="titular text-6xl sm:text-7xl lg:text-8xl">
          Tu cancha, <span class="block">a un clic</span>
        </h1>
        <!-- Los textos de la portada salen de la revisión con el skill copywriting
             (SPEC-sitio.md, Decimoséptima parte, P1–P19), aprobados por el usuario. -->
        <p class="max-w-prose text-lg text-on-campo/90">
          Elige día, hora y cancha con el precio a la vista, y reserva en un par de minutos.
        </p>

        <div class="mt-2 grid gap-3 sm:max-w-lg sm:grid-cols-2">
          <!-- Cada lleno va en su propia section de la portada, y el de torneos es uno por tarjeta.
               mat-guidelines-ignore: multiples-filled -->
          <a
            matButton="filled"
            routerLink="/disponibilidad"
            class="sobre-campo"
          >
            Reservar cancha
          </a>
          @if (!esSocio()) {
            <!--
              «Hazte socio» lleva al formulario de El club, que abre con «Quiero ser
              socio» elegido (P6, B1). Antes decía «Crear cuenta», y una cuenta no hace
              socio a nadie: asociarse no se hace en línea, se pide al club, y ese
              formulario es por donde se pide. «Crear cuenta» sigue en la barra de arriba.
            -->
            <a
              matButton="outlined"
              routerLink="/el-club"
              fragment="titulo-contacto"
              class="sobre-campo"
            >
              Hazte socio
            </a>
          }
        </div>
      </div>
    </section>

    <!--
      EL ZÓCALO — La próxima hora libre, como la barra inferior de una
      transmisión (TV3.1). Va pegado al hero y fuera de él, para que el hero se
      quede en sus cuatro elementos. En escritorio entra en la primera pantalla
      desde 720px de alto, porque el hero se achica para dejarle sitio: los 11rem
      del tope son la barra, el margen de arriba y el propio zócalo. Sin ese tope,
      a 1366×768 la hora quedaba cortada a la mitad (revisión de TV3.1). Usa la
      primera de "Libre hoy" sin una consulta nueva, y es el único que dice la
      carga, el vacío y el error.
    -->
    <section class="a-sangre aparece-al-pasar" aria-labelledby="proxima-libre">
      <!-- En el teléfono el rótulo va arriba, a todo el ancho y sin corte: al
           costado se comía media fila y la hora quedaba en la otra mitad. -->
      <div class="bg-card px-sangre-0 shadow-md sm:flex sm:items-stretch">
        <h2
          id="proxima-libre"
          class="bg-rotulo px-4 py-1.5 font-display text-sm font-bold tracking-wider
                 text-on-rotulo uppercase sm:flex sm:items-center sm:ps-5 sm:corte-fin"
        >
          Próxima hora libre
        </h2>
        <div
          role="status"
          aria-live="polite"
          class="flex flex-1 flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 sm:px-5"
        >
          <!-- Lo que dice depende de hoy y de la API: en @defer (T362, SPEC-seo.md D1), el HTML
               del build trae el esqueleto y no un error de carga ni la hora del día en que se
               compiló. La región viva queda afuera, desde el principio. -->
          @defer (on immediate) {
            @if (grillas.isLoading() || grillasDeManana.isLoading()) {
              <app-esqueleto class="flex-1" compacto etiqueta="Buscando la próxima hora libre…" />
            } @else if (grillas.error()) {
              <p class="text-muted-foreground">
                No pudimos cargar las horas de hoy.
                <a routerLink="/disponibilidad" class="font-semibold text-primary underline">
                  Mira la disponibilidad
                </a>
              </p>
            } @else if (proximaLibre(); as libre) {
              <p class="font-display text-marcador text-primary">{{ hora(libre.inicio) }}</p>
              <div class="min-w-0 flex-1">
                <!-- Si hoy ya no queda nada, la de mañana, y lo dice (T268). -->
                <p class="font-display text-lg font-bold uppercase">
                  @if (esManana()) {
                    Mañana ·
                  }
                  {{ libre.cancha }}
                </p>
                <p class="text-sm text-muted-foreground">
                  @if (libre.montoClp !== null) {
                    Arriendo {{ pesos(libre.montoClp) }}.
                  }
                  Socio sin costo.
                </p>
              </div>
              <!-- A esa hora y en esa cancha, marcada al llegar (T266). -->
              <a
                matButton="filled"
                routerLink="/disponibilidad"
                [queryParams]="{
                  fecha: fecha(libre.inicio),
                  cancha: libre.canchaId,
                  inicio: hora(libre.inicio),
                }"
                class="w-full sm:w-auto"
              >
                Reservar
                <span class="sr-only"
                  >{{ esManana() ? 'mañana, ' : '' }}{{ libre.cancha }} a las
                  {{ hora(libre.inicio) }}</span
                >
              </a>
            } @else {
              <p class="font-semibold">
                Hoy ya no quedan horas libres.
                <a routerLink="/disponibilidad" class="text-primary underline">
                  Mira los próximos días.
                </a>
              </p>
            }
          } @placeholder {
            <app-esqueleto class="flex-1" compacto etiqueta="Buscando la próxima hora libre…" />
          }
        </div>
      </div>
    </section>

    @if (abiertos().length > 0) {
      <!--
        LA CINTA — El torneo con la inscripción abierta.

        **La pidió el club**: quien entra a reservar una hora no baja hasta el
        final, y una inscripción tiene fecha de cierre. El rótulo ancla a la
        sección en vez de sacar a nadie de la portada.

        Es su propia banda y no un quinto renglón del hero. taste § 4.7 prohíbe
        el texto chico bajo los botones —el hero es un momento, no una lista— y
        manda esas cosas a una sección propia debajo. Acá las dos reglas se
        cumplen: el club tiene su aviso sobre el pliegue y el hero queda en sus
        cuatro elementos.

        Hasta TV3.2 era un aviso verde con una frase. Ahora es la cinta de la
        transmisión, con la misma condición: la frase pasó a nombrar la región, y
        el rótulo dice "Inscripciones abiertas" a secas porque la frase entera no
        cabe fija en un teléfono.
      -->
      <app-cinta
        class="a-sangre mt-3"
        [etiqueta]="avisoDeTorneos()"
        [mensajes]="mensajesDeTorneos()"
      >
        <a href="#torneos-abiertos" class="underline-offset-4 hover:underline">
          Inscripciones abiertas
        </a>
      </app-cinta>
    }

    <!--
      BANDA 2 — El marcador.

      La razón de que exista la portada: qué horas quedan hoy. Desde TV3.3 es el
      tablero de la transmisión, las horas contra las canchas: se lee de un
      vistazo cuándo y dónde, y cada celda libre lleva a reservar como el
      "Reservar" del carril al que reemplaza.

      Aparece solo si hay horas que listar. Cargando, sin horas o con la API
      caída, el aviso lo da el zócalo: la banda repetía la misma frase debajo, y
      con dos regiones vivas el lector de pantalla la anunciaba dos veces
      (revisión de TV3.1).
    -->
    @if (proximaLibre()) {
      <section
        class="a-sangre mt-6 bg-campo px-sangre-4 py-8 text-on-campo aparece-al-pasar
               sm:px-sangre-8"
        aria-labelledby="libre-hoy"
      >
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="libre-hoy" class="titular text-4xl sm:text-5xl">
            Libre {{ esManana() ? 'mañana' : 'hoy' }}
          </h2>
          <a
            routerLink="/disponibilidad"
            [queryParams]="{ fecha: esManana() ? manana : null }"
            class="text-sm font-semibold underline"
          >
            Ver todos los horarios
          </a>
        </div>

        <app-marcador class="mt-5" [grillas]="grillasDelDia()" />
      </section>
    }

    <!--
      BANDA 3 — Las canchas, en cifras y no en lista.

      Ocho canchas en una lista de ocho filas es una tabla disfrazada. Lo que
      alguien necesita saber antes de venir son tres números, y esos van grandes.
    -->
    <section
      class="mt-16 grid gap-8 aparece-al-pasar lg:grid-cols-[1.1fr_1fr] lg:items-center"
      aria-labelledby="canchas"
    >
      <!-- El corte en diagonal es el canto de un gráfico de transmisión (TV3.4).
           En @defer (T370): con conexión lenta, Chrome pedía esta foto diferida al leer el HTML,
           junto con la principal, y le quitaba ancho de banda a la que mide el LCP. En el HTML
           prerenderizado las bandas de la API todavía no están y esta queda en el primer
           pantallazo, así que el disparador se cumple al hidratar: lo que se gana es que la foto
           ya no sale en el HTML. El margen sirve si un día la banda queda más abajo. El hueco
           ocupa lo mismo que la foto. -->
      @defer (on viewport({ rootMargin: '600px' })) {
        <app-foto
          descripcion="Una cancha al aire libre a la altura de la red, con los galpones de las
                       canchas techadas al fondo"
          src="/fotos/malla.jpg"
          proporcion="4/3"
          claseCaja="corte-foto"
        />
      } @placeholder {
        <div data-hueco-de-foto class="corte-foto w-full bg-muted" style="aspect-ratio: 4/3"></div>
      }

      <div>
        <h2 id="canchas" class="titular text-5xl sm:text-6xl">Nuestras canchas</h2>
        <p class="mt-3 max-w-prose text-lg text-muted-foreground">
          Cemento de velocidad media, como en el Australian Open: la pelota pica igual en
          enero que en julio. Y si llueve, juegas en las techadas.
        </p>

        <!-- Cifras de marcador con raya encima, como los números de un
             tablero. Salen del catálogo, no de un texto escrito a mano. -->
        <dl class="mt-8 grid grid-cols-3 gap-4">
          @for (dato of resumenDeCanchas(); track dato.etiqueta) {
            <div class="border-t-4 border-primary pt-3">
              <dt
                class="font-display text-sm font-semibold tracking-wider text-muted-foreground
                       uppercase"
              >
                {{ dato.etiqueta }}
              </dt>
              <dd class="mt-1 font-display text-marcador text-primary">{{ dato.valor }}</dd>
            </div>
          }
        </dl>

        @if (desdeCuanto() !== null) {
          <!-- En azul y no en verde: el verde quedó para "libre" (decisión 6). -->
          <p class="mt-8 text-lg">
            Desde
            <strong class="font-display text-3xl text-primary">
              {{ pesos(desdeCuanto()!) }}
            </strong>
            la hora para quien no es socio.
          </p>
        }
      </div>
    </section>

    @if (abiertos().length > 0) {
      <!--
        BANDA 4 — Los torneos con la inscripción abierta.

        Solo aparece cuando hay alguno: una sección que dice "no hay torneos" no
        le sirve a nadie. Lo que se anuncia sale del mismo endpoint público que
        la página de torneos, filtrado por estado **y por fecha de cierre**: un
        torneo puede quedar en INSCRIPCION con el plazo vencido hasta que el
        admin arma el cuadro, y mandar a alguien a un formulario que lo va a
        rechazar es peor que no anunciarlo.

        Desde TV3.4 cada torneo es un cartel y una tabla: el cartel dice qué y
        cuándo, sobre su foto; la tabla, cuánto cuesta y cuánto lugar queda en
        cada categoría, que es lo que se compara.
      -->
      <!-- La lista va en @defer: sin datos de la API la banda no se dibuja, así que nunca está en
           el HTML prerenderizado, pero la portada bajaba al arrancar la tabla y los chips de
           Material, que traen los formularios de Angular, junto con la foto que mide el LCP.
           Adentro del @if, se piden solo si hay un torneo abierto. El título queda afuera: así
           el enlace de la cinta ya tiene adónde ir mientras llega la lista, que crece hacia abajo. -->
      <section class="mt-16 aparece-al-pasar" aria-labelledby="torneos-abiertos">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="torneos-abiertos" class="titular text-5xl sm:text-6xl">
            Inscripciones abiertas
          </h2>
          <a routerLink="/torneos" class="text-sm font-semibold text-primary underline">
            Ver todos los torneos
          </a>
        </div>

        @defer (on immediate) {
          <ul class="mt-6 grid gap-6">
            @for (torneo of abiertos(); track torneo.id) {
              <li>
                <!-- EL CARTEL (T314, SPEC-sitio.md D2): el afiche del torneo a la izquierda, entero, y
                     al lado lo que se compara. Hasta T314 era una foto fija del club con el nombre
                     encima; sobre un afiche, el nombre taparía lo que hay que leer. -->
                <app-cartel-del-torneo [nombre]="torneo.nombre" [afiches]="torneo.afiches">
                  <mat-chip-set class="insignias self-start">
                    <mat-chip class="insignia libre">
                      <mat-icon matChipAvatar aria-hidden="true">how_to_reg</mat-icon>
                      Inscripción abierta
                    </mat-chip>
                  </mat-chip-set>
                  <h3 class="titular mt-3 text-4xl sm:text-5xl">{{ torneo.nombre }}</h3>
                  <p class="mt-2 max-w-prose text-muted-foreground">
                    Del {{ enPalabras(torneo.fechaInicio) }} al
                    {{ enPalabras(torneo.fechaFin) }}. Inscríbete hasta el
                    {{ enPalabras(torneo.cierreInscripcion) }}.
                  </p>
                  <table
                    mat-table
                    class="mt-5"
                    [attr.aria-label]="'Categorías de ' + torneo.nombre"
                    [dataSource]="torneo.categorias"
                  >
                    <ng-container matColumnDef="categoria">
                      <th mat-header-cell *matHeaderCellDef scope="col">Categoría</th>
                      <td
                        mat-cell
                        *matCellDef="let categoria"
                        class="font-display text-2xl font-extrabold text-primary"
                      >
                        {{ categoria.categoria }}
                      </td>
                    </ng-container>
                    <ng-container matColumnDef="inscripcion">
                      <th mat-header-cell *matHeaderCellDef scope="col">Inscripción</th>
                      <td mat-cell *matCellDef="let categoria">{{ precio(categoria.montoClp) }}</td>
                    </ng-container>
                    <ng-container matColumnDef="cupos">
                      <th mat-header-cell *matHeaderCellDef scope="col" class="numero">
                        Cupos libres
                      </th>
                      <td mat-cell *matCellDef="let categoria" class="numero">
                        <!-- Armado, ya no recibe a nadie: como en el calendario. «null»: bajo
                             el umbral (80 % del cupo o 16 inscritos) no se dice cuántos (T374). -->
                        @if (categoria.armado) {
                          Cuadro armado
                        } @else if (categoria.cuposLibres === null) {
                          Hay cupos
                        } @else if (categoria.cuposLibres > 0) {
                          {{ categoria.cuposLibres }} de {{ categoria.cupo }}
                        } @else {
                          <span class="font-semibold text-warning-strong">Lista de espera</span>
                        }
                      </td>
                    </ng-container>

                    <tr mat-header-row *matHeaderRowDef="COLUMNAS_DE_CATEGORIAS; sticky: true"></tr>
                    <tr mat-row *matRowDef="let categoria; columns: COLUMNAS_DE_CATEGORIAS"></tr>
                  </table>

                  <div class="mt-auto flex flex-wrap items-center justify-between gap-4 pt-6">
                    <span class="text-muted-foreground">Abierto a socios y visitantes</span>
                    <a matButton="filled" [routerLink]="['/torneos', torneo.id, 'inscripcion']">
                      Inscribirme
                      <span class="sr-only">en {{ torneo.nombre }}</span>
                    </a>
                  </div>
                </app-cartel-del-torneo>
              </li>
            }
          </ul>
        }
      </section>
    }

    @if (!esSocio()) {
      <!--
        BANDA 5 — Los dos caminos, cara a cara.

        Socio contra visitante, fila por fila, como un cara a cara antes de un
        partido (TV3.5). Del mismo peso: es la decisión del club del 2026-09-08
        —el arriendo es el 55% del ingreso y la captación de socios es lo que más
        les urge—, y por eso las dos columnas miden igual y los dos botones son
        primarios.

        **Dice lo mismo que las dos listas que reemplaza, ni una afirmación más**:
        donde una no tiene par, la celda queda vacía en vez de inventarle uno.

        Es una tabla hecha con roles y no una tabla nativa: en el teléfono cada fila
        se rearma con el rótulo arriba, y cambiarle el display a una tabla nativa
        le quita la semántica en algunos lectores. Los roles explícitos la
        conservan.
      -->
      <section class="mt-16 aparece-al-pasar" aria-labelledby="dos-caminos">
        <h2 id="dos-caminos" class="titular text-center text-5xl sm:text-6xl">
          Dos formas de jugar en FEDAL
        </h2>

        <div role="table" aria-labelledby="dos-caminos" class="mt-8 bg-card shadow-md">
          <!-- En el DOM el rótulo (y el sello, en el encabezado) va primero: quien
               lee en orden oye la pregunta antes de las dos respuestas, y el
               lector asocia cada celda con su encabezado por posición en el DOM.
               En escritorio, order lo lleva al medio; en el teléfono ya queda
               arriba sin reordenar nada. -->
          <div role="row" class="grid grid-cols-2 sm:grid-cols-[1fr_auto_1fr]">
            <!-- El sello: decoración en la costura de los dos colores. Queda en
                 el árbol con sr-only en el teléfono para que la fila de encabezado
                 tenga tantas celdas como las demás. -->
            <div
              role="columnheader"
              class="flex items-center justify-center bg-gradient-to-r from-campo from-50%
                     to-campo-hondo to-50% px-5 max-sm:sr-only sm:order-2"
            >
              <span
                class="grid size-16 -skew-x-6 place-items-center bg-card font-display text-3xl
                       font-extrabold text-foreground italic"
                aria-hidden="true"
              >
                VS
              </span>
            </div>
            <div
              role="columnheader"
              class="bg-campo p-4 text-on-campo sm:order-1 sm:p-8 sm:text-end"
            >
              <!-- text-3xl en el teléfono: en text-4xl, "Visitante" sobresalía 7px
                   de su media columna a 360. -->
              <h3 class="titular text-3xl sm:text-5xl">Socio</h3>
              <p class="mt-2 text-on-campo/85">
                Pagas una cuota al mes y reservas sin pagar la cancha, con cupos también en
                horario prime.
              </p>
            </div>
            <div role="columnheader" class="bg-campo-hondo p-4 text-on-campo sm:order-3 sm:p-8">
              <h3 class="titular text-3xl sm:text-5xl">Visitante</h3>
              <p class="mt-2 text-on-campo/85">Sin cuenta y sin cuota: pagas la hora que juegas.</p>
            </div>
          </div>

          @for (fila of CARA_A_CARA; track fila.rotulo) {
            <div
              role="row"
              class="grid grid-cols-2 border-t border-border sm:grid-cols-[1fr_11rem_1fr]"
            >
              <div
                role="rowheader"
                class="col-span-2 flex items-center bg-muted px-5 py-2 font-display text-sm
                       font-semibold tracking-wider text-muted-foreground uppercase sm:order-2
                       sm:col-span-1 sm:justify-center sm:px-3"
              >
                {{ fila.rotulo }}
              </div>
              <div role="cell" class="px-5 py-4 font-semibold sm:order-1 sm:px-8 sm:text-end">
                {{ fila.socio }}
                @if (!fila.socio) {
                  <span class="text-muted-foreground" aria-hidden="true">—</span>
                }
              </div>
              <div role="cell" class="px-5 py-4 font-semibold sm:order-3 sm:px-8">
                {{ fila.visitante }}
                @if (!fila.visitante) {
                  <span class="text-muted-foreground" aria-hidden="true">—</span>
                }
              </div>
            </div>
          }

          <!-- En el teléfono, apilados: lado a lado, con las etiquetas de antes de P9
               el de reservar se partía en dos líneas a 375 y los dos a 360. Y entre sm
               y md con menos relleno: a 640 la columna mide 216px. Si cambias una
               etiqueta, mírala a 360 y a 640. -->
          <div
            role="row"
            class="grid gap-3 border-t border-border p-5 sm:grid-cols-[1fr_11rem_1fr] sm:gap-0
                   sm:p-0"
          >
            <div role="cell" class="bg-muted max-sm:sr-only sm:order-2"></div>
            <div role="cell" class="sm:order-1 sm:flex sm:justify-end sm:px-4 sm:py-6 md:px-8">
              <!-- Al formulario que hace socio, no a crear una cuenta (P9, B1). -->
              <a
                matButton="outlined"
                routerLink="/el-club"
                fragment="titulo-contacto"
                class="w-full sm:w-auto"
              >
                Quiero ser socio
              </a>
            </div>
            <div role="cell" class="sm:order-3 sm:px-4 sm:py-6 md:px-8">
              <a matButton="filled" routerLink="/disponibilidad" class="w-full sm:w-auto">
                Reservar cancha
              </a>
            </div>
          </div>
        </div>
      </section>
    }

    <!--
      BANDA 5¼ — La tienda en línea (T419, SPEC-tienda.md D9), que es otro sitio. No sale de la
      API: la tarjeta de la tienda de abajo aparece solo si el club la describió, y este enlace
      tiene que estar igual. El único lleno de su sección, como los demás de la portada.
    -->
    <section class="mt-16 aparece-al-pasar" aria-labelledby="tienda-en-linea">
      <h2 id="tienda-en-linea" class="titular text-5xl sm:text-6xl">Tienda en línea</h2>
      <p class="mt-4 max-w-prose text-lg">
        Compra zapatillas, raquetas, ropa, pelotas, cuerdas y accesorios. Retíralos en el club o
        pide el despacho por Starken, que pagas al recibir.
      </p>
      <!-- Lo que se hace al llegar, como «Reservar» (P3): «Ir a la tienda» se podía leer como el
           local, que es la tarjeta de abajo. -->
      <a matButton="filled" [href]="TIENDA_EN_LINEA" class="mt-6">Ver los productos</a>
    </section>

    <!--
      BANDA 5½ — La tienda y la cafetería (T186).

      Lo que hay en el club además de las canchas, contado y no vendido: una tarjeta
      por lugar con su primera foto. Va al final y no arriba, porque nadie entra a la
      portada por un café; quien baja hasta acá ya decidió venir. Sin descripción
      cargada, la banda no existe. Es la última desde que se fue el cierre (T305,
      SPEC-sitio.md D6): su «Ver disponibilidad» ya estaba en el hero y en «Libre hoy».

      En @defer como los torneos: sus lugares salen de la API (el @if está adentro del
      componente) y su tabla de tarifas es de Material.
    -->
    @defer (on immediate) {
      <app-tienda-y-cafeteria forma="resumen" />
    }
  `,
})
export class Inicio {
  protected readonly COLUMNAS_DE_CATEGORIAS = ['categoria', 'inscripcion', 'cupos'];
  protected readonly TIENDA_EN_LINEA = TIENDA_EN_LINEA;

  private readonly disponibilidad = inject(Disponibilidad);
  private readonly auth = inject(Auth);
  private readonly torneos = inject(Torneos);

  constructor() {
    // El club para Google, con su dirección y su horario (T357).
    publicarElClub();
  }

  /**
   * El calendario del año, para quedarse solo con lo que se puede inscribir hoy.
   *
   * Del mismo endpoint público que la página de torneos y sin uno nuevo: lo que la
   * portada muestra es un recorte de lo que ya se publica, y dos fuentes para el mismo
   * dato se contradicen el día que alguien cambia una.
   */
  private readonly calendario = resource({
    loader: () => this.torneos.calendario(),
    defaultValue: [],
  });

  /** Como `grillasSeguras`: `value()` lanza en estado de error. */
  private readonly calendarioSeguro = computed(() =>
    this.calendario.hasValue() ? this.calendario.value() : [],
  );

  /**
   * Los torneos que aceptan inscripciones **hoy**.
   *
   * El estado no alcanza: un torneo puede quedar en `INSCRIPCION` con la fecha de
   * cierre pasada hasta que el admin arma el cuadro, y anunciar eso en la portada es
   * mandar a alguien a un formulario que lo va a rechazar. La fecha de cierre cuenta
   * entera, como en el servidor. Desde T321 la regla es una, `aceptaInscripciones`, y la usan
   * también Torneos y la página de la inscripción.
   */
  protected readonly abiertos = computed(() =>
    this.calendarioSeguro().filter((torneo) => aceptaInscripciones(torneo)),
  );

  /** El aviso de la franja: un torneo se nombra, varios se cuentan. */
  protected readonly avisoDeTorneos = computed(() => {
    const abiertos = this.abiertos();

    return abiertos.length === 1
      ? `Inscripciones abiertas: ${abiertos[0].nombre}, hasta el ` +
          `${diaEnPalabras(abiertos[0].cierreInscripcion)}`
      : `${abiertos.length} torneos con la inscripción abierta`;
  });

  /**
   * Lo que pasa por la cinta: hasta cuándo, cuánto lugar queda y cuándo se
   * juega. Los cupos son los mismos que la sección de abajo; la cinta los
   * adelanta para quien no baja.
   */
  protected readonly mensajesDeTorneos = computed(() =>
    this.abiertos().flatMap((torneo) => [
      `${torneo.nombre}: inscripciones hasta el ${diaEnPalabras(torneo.cierreInscripcion)}`,
      ...torneo.categorias.map(
        (categoria) => `${categoria.categoria}: ${cuposEnLaCinta(categoria)}`,
      ),
      `Se juega desde el ${diaEnPalabras(torneo.fechaInicio)}`,
    ]),
  );

  protected readonly enPalabras = diaEnPalabras;

  /** El precio de una categoría. Cero es gratis y se dice con la palabra. */
  protected precio(montoClp: number): string {
    return montoClp > 0 ? enPesos(montoClp) : 'gratis';
  }

  /**
   * Al socio, la portada deja de invitarlo a ser socio.
   *
   * «Hazte socio» y la sección de los dos caminos son para quien todavía no lo es: el que no
   * entró y también el que tiene cuenta sin ficha de socio, que paga cada hora como cualquier
   * visitante y es justo a quien el club quiere sumar (decisión del usuario del 2026-10-21).
   * Por eso se mira la ficha de socio y no la sesión: tener cuenta no hace socio a nadie.
   */
  protected readonly esSocio = computed(() => this.auth.usuario()?.socioId != null);

  /**
   * La grilla del día.
   *
   * **Son nueve peticiones y debería ser una.** `delDia` pide el catálogo y
   * después una consulta por cancha, porque el endpoint es por cancha; con ocho
   * canchas eso es lo que cuesta pintar seis horas. El arreglo es un endpoint
   * que devuelva el día entero, que es trabajo de la API y este plan no la toca.
   * Está anotado como hallazgo 6 de la auditoría y se cierra en D8.5.
   */
  protected readonly grillas = resource({
    loader: () => this.disponibilidad.delDia(hoyEnElClub()),
    defaultValue: [],
  });

  /**
   * Las grillas, leídas sin reventar.
   *
   * `value()` de un `resource` **lanza una excepción en estado de error**, aunque
   * tenga `defaultValue`. Sin esto, si la API de disponibilidad no respondía, los
   * `computed` que la leen rompían el pintado de la portada entera en vez de que
   * cada sección dijera "no pudimos cargar". Encontrado al probar el estado de
   * error del zócalo (TV3.1). Cada sección sigue preguntando por `error()`.
   */
  protected readonly grillasSeguras = computed(() =>
    this.grillas.hasValue() ? this.grillas.value() : [],
  );

  private readonly canchas = computed(() => this.grillasSeguras().map(({ cancha }) => cancha));

  /**
   * Las tres cifras que alguien necesita antes de venir.
   *
   * Ocho canchas en una lista de ocho filas es una tabla disfrazada, y taste
   * pide otro componente para más de cinco ítems. Lo que se lee de un vistazo
   * son tres números.
   */
  protected readonly resumenDeCanchas = computed(() => {
    const canchas = this.canchas();
    // Sin catálogo (cargando, sin API o en el prerender, que no la llama: SPEC-seo.md D1), una
    // raya y no «0 canchas», que en el HTML se leería como dato del club.
    const cifra = (cuantas: number) => (canchas.length > 0 ? `${cuantas}` : '—');

    return [
      { etiqueta: canchas.length === 1 ? 'Cancha' : 'Canchas', valor: cifra(canchas.length) },
      { etiqueta: 'Techadas', valor: cifra(canchas.filter((c) => c.techada).length) },
      { etiqueta: 'Con iluminación', valor: cifra(canchas.filter((c) => c.iluminacion).length) },
    ];
  });

  /**
   * La hora más barata de hoy.
   *
   * Sale de la grilla y no de un catálogo de tarifas porque el precio *es* del
   * bloque: cambia por franja y por día. "Desde" es la palabra honesta.
   */
  protected readonly desdeCuanto = computed(() => {
    const precios = this.grillasSeguras()
      // Ni la bloqueada ni la reservada: la API manda las dos con monto 0, porque no se
      // ofrece pagar lo que no se puede tomar, y el mínimo daba "Desde $0".
      .flatMap(({ bloques }) =>
        bloques.filter((b) => !b.bloqueado && !b.reservado).map((b) => b.montoClp),
      )
      // Nulo solo lo da la hora y media sin precio, y la portada pide la de 1 hora.
      .filter((monto) => monto !== null);

    return precios.length > 0 ? Math.min(...precios) : null;
  });

  /**
   * Mañana, pedida solo si hoy ya no queda ninguna libre (T268, D4): con horas hoy, la
   * portada hace una sola consulta, como antes. Sin canchas publicadas no hay mañana que
   * pedir.
   */
  protected readonly grillasDeManana = resource({
    params: () =>
      this.grillas.status() === 'resolved' &&
      this.grillasSeguras().length > 0 &&
      primeraLibre(this.grillasSeguras()) === null
        ? { fecha: mananaEnElClub() }
        : undefined,
    loader: ({ params }) => this.disponibilidad.delDia(params.fecha),
    defaultValue: [],
  });

  /** Lo que se muestra es mañana: hoy no queda nada y mañana sí. */
  protected readonly esManana = computed(
    () => this.grillasDeManana.hasValue() && primeraLibre(this.grillasDeManana.value()) !== null,
  );

  protected readonly manana = mananaEnElClub();

  /** Las grillas del día que muestran el zócalo y el tablero: hoy, o mañana (T268). */
  protected readonly grillasDelDia = computed(() =>
    this.esManana() ? this.grillasDeManana.value() : this.grillasSeguras(),
  );

  /**
   * La próxima hora libre, la del zócalo: de hoy, o de mañana si hoy no queda nada.
   *
   * Hasta TV3.3 era la lista de "Libre hoy", una por hora y hasta seis. El
   * marcador muestra ahora el día entero, así que acá queda solo la primera.
   */
  protected readonly proximaLibre = computed(() => primeraLibre(this.grillasDelDia()));

  /**
   * Las dos formas de jugar acá.
   *
   * Los cupos del socio —cuántas horas por día, cuántos invitados al mes— no
   * están escritos: viven en `ConfiguracionClub` y el club puede cambiarlos, pero
   * hoy no hay endpoint público que los devuelva. Prometer "1 hora por día" desde
   * una constante del navegador es prometer algo que el admin puede desmentir
   * esta tarde desde su panel.
   */
  /**
   * Las ocho afirmaciones de las dos listas de antes, emparejadas por tema
   * (TV3.5). Ninguna nueva: donde una no tiene par va `null` y la celda queda
   * vacía. El rótulo es lo único que se agregó, y es la pregunta que cada fila
   * contesta.
   */
  protected readonly CARA_A_CARA: readonly {
    rotulo: string;
    socio: string | null;
    visitante: string | null;
  }[] = [
    {
      rotulo: 'El pago',
      socio: 'Sin pago al reservar: la hora ya está en tu cuota',
      visitante: 'Pagas en línea al reservar',
    },
    {
      rotulo: 'La cancha',
      socio: 'Cupo diario de cancha y horas en horario prime',
      visitante: 'Arriendo por hora, con el precio a la vista',
    },
    {
      rotulo: 'Cancelar',
      // «Mis reservas» es una pestaña de Mi cuenta desde T318.
      socio: 'Cambias y cancelas desde Mi cuenta',
      visitante: 'Cancelas con 24 horas y se devuelve todo',
    },
    { rotulo: 'Cambiar', socio: null, visitante: 'Modificas hasta 6 horas antes' },
    { rotulo: 'Invitados', socio: 'Puedes traer invitados cada mes', visitante: null },
  ];

  protected readonly hora = horaEnElClub;
  protected readonly fecha = fechaEnElClub;
  protected readonly pesos = enPesos;
}

/** Lo que la cinta dice de los cupos de una categoría: lo mismo que la tabla de abajo. */
function cuposEnLaCinta({ armado, cupo, cuposLibres }: CategoriaPublica): string {
  // Armado, ya no recibe a nadie, y lo dice como el calendario: «quedan 2 de 8» invitaba a
  // inscribirse.
  if (armado) return 'cuadro armado';
  // `null`: bajo el umbral (80 % del cupo o 16 inscritos) no se dice cuántos (T374), y siempre
  // quedan.
  if (cuposLibres === null) return 'hay cupos';
  if (cuposLibres > 0) {
    return `${cuposLibres === 1 ? 'queda' : 'quedan'} ${cuposLibres} de ${cupo} cupos`;
  }
  return 'sin cupos, se entra en lista de espera';
}

/** La primera hora libre que todavía no empieza, con el nombre de su cancha. */
function primeraLibre(grillas: readonly GrillaDeCancha[]) {
  const ahora = Date.now();

  const libres = grillas
    .flatMap(({ cancha, bloques }) =>
      bloques
        .filter(
          (bloque) =>
            !bloque.bloqueado &&
            !bloque.reservado &&
            new Date(bloque.inicio).getTime() > ahora,
        )
        .map((bloque) => ({ ...bloque, cancha: cancha.nombre })),
    )
    .sort((una, otra) => una.inicio.localeCompare(otra.inicio));

  return libres[0] ?? null;
}
