import { HttpClient } from '@angular/common/http';
import { inject, Service } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { hoyEnElClub } from '../catalogo-canchas/reloj-del-club';
import { Consentimiento } from '../core/consentimiento';

export type EstadoTorneo =
  | 'INSCRIPCION'
  | 'CUADRO_ARMADO'
  | 'EN_CURSO'
  | 'FINALIZADO'
  | 'CANCELADO';

/** Cómo se lee cada estado en pantalla. */
export const ESTADOS_TORNEO: Record<EstadoTorneo, string> = {
  INSCRIPCION: 'Inscripción abierta',
  CUADRO_ARMADO: 'Cuadro armado',
  EN_CURSO: 'En curso',
  FINALIZADO: 'Finalizado',
  CANCELADO: 'Cancelado',
};

/**
 * Si el torneo acepta inscripciones (T321): en estado de inscripción y sin que haya pasado su
 * último día en el club, que cuenta entero. Es la regla de la API (`inscripciones.service.ts`):
 * el estado sigue en inscripción hasta que se arma el cuadro, también después del cierre, y la
 * pantalla que mirara solo el estado ofrecería una inscripción que el servidor rechaza.
 */
export function aceptaInscripciones(
  torneo: Pick<TorneoPublico, 'estado' | 'cierreInscripcion'>,
  ahora = new Date(),
): boolean {
  return (
    torneo.estado === 'INSCRIPCION' && torneo.cierreInscripcion.slice(0, 10) >= hoyEnElClub(ahora)
  );
}

/** Quien juega torneos. No es el socio: vuelve el año siguiente con sus puntos. */
export interface Jugador {
  id: number;
  nombre: string;
  apellido: string;
  telefono: string | null;
  socioId: number | null;
  /** Plano y no anidado: se muestra al lado del nombre en todas las listas. */
  numeroSocio: string | null;
  activo: boolean;
}

export interface Torneo {
  id: number;
  nombre: string;
  superficie: string | null;
  fechaInicio: string;
  fechaFin: string;
  cierreInscripcion: string;
  estado: EstadoTorneo;
  /**
   * Qué categorías corre. **El cupo es de cada una** (T62). Cuánto vale ganarla lo dice
   * el nivel de cada tour (T199).
   */
  cuadros: {
    id: number;
    categoria: string;
    cupo: number;
  }[];
  /** Cuántos comprobantes esperan que una persona los mire. */
  pagosPorRevisar: number;
  /** Cuántos esperan un lugar en alguno de sus cuadros. */
  enEspera: number;
  /** Para qué tours suma (T196). Vacío en los torneos de antes de los tours. */
  tours: TourDelTorneo[];
}

/**
 * Para qué tour suma un torneo, con los nombres junto a los números: "Tour FEDAL ·
 * 2027 · 500". Espejo de `TourDelTorneoPublico` en la API; el panel lo lee igual.
 */
export interface TourDelTorneo {
  tourId: number;
  tour: string;
  temporadaId: number;
  temporada: string;
  nivelId: number;
  nivel: string;
}

/** Lo que se manda al asociar: el tour y uno de sus niveles. */
export interface AsociacionATour {
  tourId: number;
  nivelId: number;
}

/** El nivel del **jugador**: 5ª, 4ª, … Honor. */
export interface CategoriaJuego {
  id: number;
  nombre: string;
  orden: number;
  activa: boolean;
}

/** Un cuadro del torneo: la categoría que corre y con cuántos. */
export interface CuadroDelTorneo {
  id: number;
  torneoId: number;
  categoriaJuegoId: number;
  categoria: string;
  cupo: number;
  montoInscripcionClp: number;
  semillaSorteo: number | null;
}

export type EstadoInscripcionTorneo = 'INSCRITA' | 'LISTA_ESPERA' | 'RETIRADA';

/** Cómo va el pago de una inscripción. **Eje aparte del estado de la inscripción.** */
export type EstadoPagoInscripcion =
  | 'EXENTA'
  | 'PENDIENTE'
  | 'PAGADA'
  | 'RECHAZADA';

/** Una inscripción a un torneo, como se lee en la lista. */
export interface InscripcionTorneo {
  id: number;
  jugadorId: number;
  jugador: string;
  numeroSocio: string | null;
  /** De qué club viene. Sale en el panel y en la lista pública. */
  procedencia: string | null;
  /**
   * Cuándo **no** puede jugar (T65).
   *
   * Solo en el panel: dice a qué hora esa persona no está en su casa, así que es dato
   * de seguridad de un tercero y no sale en la respuesta pública.
   */
  restricciones: { diaSemana: number; horaDesde: string; horaHasta: string }[];
  siembra: number | null;
  estado: EstadoInscripcionTorneo;
  inscritaEn: string;
  /** Cómo va su pago, en la misma fila que su nombre. */
  estadoPago: EstadoPagoInscripcion;
  /** Qué dijo que iba a hacer. Nulo si es gratis o lo anotó el admin. */
  medioPago: 'WEBPAY' | 'TRANSFERENCIA' | null;
  /**
   * Si hay un comprobante que mirar.
   *
   * Es lo que separa "subió algo y espera que lo revises" de "eligió Webpay y todavía
   * no paga": en la base las dos son `PENDIENTE`, y para el club son dos cosas
   * distintas —una es trabajo suyo y la otra se resuelve sola—.
   */
  tieneComprobante: boolean;
  /**
   * Hasta cuándo se le guarda el cupo de la lista de espera (T336). En una retirada, que no lo
   * tomó a tiempo.
   */
  cupoOfrecidoHasta: string | null;
  /** A quién llamar si el comprobante no cuadra. Solo en el panel. */
  telefono: string | null;
  /** A dónde escribirle (T127). Solo en el panel; nulo si se anotó sin uno. */
  email: string | null;
}

/** Lo que responde una inscripción hecha desde el sitio: la de la calle o la del socio. */
export interface InscripcionHecha {
  id: number;
  estado: EstadoInscripcionTorneo;
  estadoPago: 'EXENTA' | 'PENDIENTE' | 'PAGADA' | 'RECHAZADA';
  /** Su llave: con ella vuelve a pagar o a subir el comprobante. */
  token: string;
  montoClp: number;
  categoria: string;
  jugador: string;
}

/** La lista de un **cuadro**, en tres grupos porque son tres cosas distintas. */
export interface ListaDelCuadro {
  torneoId: number;
  torneoCategoriaId: number;
  categoria: string;
  cupo: number;
  /** Cuánto cuesta este cuadro. Es el mismo para todos sus inscritos. */
  montoClp: number;
  estado: EstadoTorneo;
  inscritos: InscripcionTorneo[];
  enEspera: InscripcionTorneo[];
  retirados: InscripcionTorneo[];
}

/** Un partido, como se dibuja en el cuadro. */
/** Una transmisión, **con la URL ya armada por el servidor**. Nunca el id pelado. */
export interface Transmision {
  id: number;
  canchaId: number;
  cancha: string;
  titulo: string | null;
  inicio: string;
  fin: string;
  url: string;
  miniatura: string;
}

export interface PartidoDelCuadro {
  id: number;
  ronda: number;
  ronda_nombre: string;
  posicion: number;
  jugadorA: string | null;
  jugadorB: string | null;
  jugadorAId: number | null;
  jugadorBId: number | null;
  ganadorId: number | null;
  marcador: string | null;
  walkover: boolean;
  /** Cuándo y dónde se juega (T67). Nulos mientras nadie lo programe. */
  programadoInicio: string | null;
  programadoFin: string | null;
  canchaId: number | null;
  cancha: string | null;
}

export interface Cuadro {
  torneoId: number;
  torneoCategoriaId: number;
  categoria: string;
  estado: EstadoTorneo;
  armado: boolean;
  rondas: number;
  /** Con qué se sorteó: guardada para poder rehacer el sorteo. */
  semillaSorteo: number | null;
  partidos: PartidoDelCuadro[];
}

/**
 * Una inscripción vista por su llave (T334): la oferta de un cupo de la lista de espera.
 *
 * - `OFRECIDO`: tiene un cupo guardado hasta `hasta`, y lo puede tomar.
 * - `VENCIDO`: se le pasó el plazo, y el cupo pasó al siguiente.
 * - `CERRADO`: la categoría se armó o cerró la inscripción con la oferta corriendo.
 * - `ESPERANDO`: en la lista, sin oferta todavía.
 * - `INSCRITO` y `RETIRADO`: ya entró, o salió por otra razón.
 */
export interface InscripcionPorLlave {
  torneoId: number;
  torneo: string;
  categoria: string;
  montoClp: number;
  situacion: 'OFRECIDO' | 'VENCIDO' | 'CERRADO' | 'ESPERANDO' | 'INSCRITO' | 'RETIRADO';
  hasta: string | null;
}

/** Un torneo del calendario, como lo ve quien todavía no es del club. */
export interface TorneoPublico {
  id: number;
  nombre: string;
  superficie: string | null;
  fechaInicio: string;
  fechaFin: string;
  cierreInscripcion: string;
  estado: EstadoTorneo;
  /** Sus cuadros, con cuánto lugar queda en cada uno. */
  categorias: CategoriaPublica[];
  /** Para qué tours suma, con el nivel (T196). */
  tours: TourDelTorneo[];
  /**
   * Sus fotos de antes, de la más vieja a la más nueva: el afiche y las bases (T313,
   * SPEC-sitio.md A1 y A2). La primera es la que muestra el cartel del torneo.
   */
  afiches: Foto[];
}

/** Un cuadro visto desde la calle. */
export interface CategoriaPublica {
  id: number;
  /** El nivel del jugador. Es lo que el formulario manda al inscribirse. */
  categoriaJuegoId: number;
  categoria: string;
  /** Cuánto cuesta inscribirse en **esta** categoría. 0 = gratis. */
  montoClp: number;
  cupo: number;
  /**
   * `null` mientras la categoría no llega al 80 % de su cupo ni a 16 inscritos (T374): hay
   * cupos y no se dice cuántos. Mientras es `null` siempre quedan cupos.
   */
  cuposLibres: number | null;
  armado: boolean;
}

/** Un partido publicado: nombres y marcador, sin teléfonos. */
export interface PartidoPublico {
  ronda: number;
  ronda_nombre: string;
  posicion: number;
  jugadorA: string | null;
  jugadorB: string | null;
  /** La siembra de cada uno, o nula: el árbol la muestra al lado del nombre (opción B). */
  siembraA: number | null;
  siembraB: number | null;
  ganador: string | null;
  marcador: string | null;
  walkover: boolean;
  /** Cuándo y dónde, si el club ya lo programó (T134). Instantes ISO y nombre de cancha. */
  inicio: string | null;
  fin: string | null;
  cancha: string | null;
}

/** Un inscrito de la lista pública (T134). `pago` es nulo en una categoría gratis. */
export interface InscritoPublico {
  nombre: string;
  pago: 'PAGADO' | 'PENDIENTE' | null;
}

export interface CuadroPublico {
  id: number;
  torneoId: number;
  nombre: string;
  categoria: string;
  estado: EstadoTorneo;
  /**
   * En el orden en que se inscribieron (T134). `null` mientras la categoría no llega al 80 % de
   * su cupo ni a 16 inscritos (T375): la lista no se publica todavía.
   */
  inscritos: InscritoPublico[] | null;
  partidos: PartidoPublico[];
}

export interface TorneoNuevo {
  nombre: string;
  superficie: string | null;
  fechaInicio: string;
  fechaFin: string;
  cierreInscripcion: string;
}

/**
 * Los torneos del club.
 *
 * **El jugador se pide por su socio o por su nombre, nunca por los dos.** Con el socio,
 * el servidor reutiliza el jugador que ya tenga: el mismo socio en dos torneos es un
 * solo jugador, o el ranking sumaría sus puntos en dos filas distintas.
 */

/** Cuándo se sacó la foto respecto del torneo (T69). */
export type Momento = 'ANTES' | 'DURANTE' | 'DESPUES';

/**
 * Una foto del torneo, **con las dos direcciones ya armadas por el servidor**.
 *
 * Dónde está el archivo en el disco no viaja: la galería pide `miniatura` y solo al
 * abrir la foto pide `imagen`.
 */
export interface Foto {
  id: number;
  partidoId: number | null;
  momento: Momento;
  descripcion: string | null;
  miniatura: string;
  imagen: string;
}

@Service()
export class Torneos {
  private readonly http = inject(HttpClient);

  /** El calendario, sin cuenta: el del año pedido o, sin `anio`, desde lo que termina este año. */
  calendario(anio?: number): Promise<TorneoPublico[]> {
    return firstValueFrom(
      this.http.get<TorneoPublico[]>('/api/torneos/publicos', {
        params: anio ? { anio } : {},
      }),
    );
  }

  /**
   * Inscribirse a un torneo **sin cuenta**.
   *
   * El servidor decide todo lo que importa —si la inscripción sigue abierta, si el
   * cuadro ya se armó, si queda cupo— y devuelve en qué quedó: dentro del cuadro o en
   * la lista de espera. La pantalla no lo adivina.
   *
   * **Con el comprobante adjunto viaja como multipart y en un solo envío.** El
   * servidor rechaza la inscripción que elige transferir y llega sin imagen, así que
   * mandarlos por separado dejaría a la persona a medio inscribir.
   */
  inscribirseEnTorneo(
    torneoId: number,
    datos: {
      nombre: string;
      apellido: string;
      telefono: string;
      procedencia: string;
      email: string;
      categoriaJuegoId: number;
      /** Vacío cuando la categoría es gratis: ahí no hay nada que elegir. */
      medioPago: '' | 'WEBPAY' | 'TRANSFERENCIA';
      restricciones: {
        diaSemana: number;
        horaDesde: string;
        horaHasta: string;
      }[];
    } & Consentimiento,
    comprobante?: File,
  ): Promise<InscripcionHecha> {
    return firstValueFrom(
      this.http.post<InscripcionHecha>(
        `/api/torneos/${torneoId}/inscripcion`,
        comprobante ? conArchivo(datos, comprobante) : datos,
      ),
    );
  }

  /**
   * El socio se inscribe **sin el formulario** (T129): la categoría, el pago y cuándo
   * no puede jugar. Su jugador y su correo los pone el servidor, desde la sesión.
   */
  inscribirseComoSocio(
    torneoId: number,
    datos: {
      categoriaJuegoId: number;
      medioPago: '' | 'WEBPAY' | 'TRANSFERENCIA';
      restricciones: { diaSemana: number; horaDesde: string; horaHasta: string }[];
    } & Consentimiento,
    comprobante?: File,
  ): Promise<InscripcionHecha> {
    return firstValueFrom(
      this.http.post<InscripcionHecha>(
        `/api/torneos/${torneoId}/inscripcion-socio`,
        comprobante ? conArchivo(datos, comprobante) : datos,
      ),
    );
  }

  /**
   * El cuadro público de **una categoría**, con los resultados que ya se cargaron.
   *
   * El id es el del cuadro, no el del torneo: un torneo corre varios y "el cuadro del
   * torneo" dejó de significar algo. Los ids salen del calendario.
   */
  cuadroPublico(cuadroId: number): Promise<CuadroPublico> {
    return firstValueFrom(
      this.http.get<CuadroPublico>(`/api/torneos/cuadros/${cuadroId}`),
    );
  }

  jugadores(soloActivos = false): Promise<Jugador[]> {
    return firstValueFrom(
      this.http.get<Jugador[]>('/api/admin/jugadores', {
        params: soloActivos ? { activos: '1' } : {},
      }),
    );
  }

  crearJugador(
    datos: { socioId: number } | { nombre: string; apellido: string; telefono?: string },
  ): Promise<Jugador> {
    return firstValueFrom(
      this.http.post<Jugador>('/api/admin/jugadores', datos),
    );
  }

  /** Editar, desactivar, o enlazar a una ficha de socio. */
  editarJugador(
    id: number,
    cambio: Partial<{
      nombre: string;
      apellido: string;
      telefono: string;
      socioId: number;
      activo: boolean;
    }>,
  ): Promise<Jugador> {
    return firstValueFrom(
      this.http.patch<Jugador>(`/api/admin/jugadores/${id}`, cambio),
    );
  }

  /** Las categorías con que juega el club, para armarle cuadros a un torneo. */
  categoriasDeJuego(soloActivas = false): Promise<CategoriaJuego[]> {
    return firstValueFrom(
      this.http.get<CategoriaJuego[]>('/api/admin/categorias-juego', {
        params: soloActivas ? { activas: '1' } : {},
      }),
    );
  }

  /** Qué categorías corre este torneo. */
  cuadrosDelTorneo(torneoId: number): Promise<CuadroDelTorneo[]> {
    return firstValueFrom(
      this.http.get<CuadroDelTorneo[]>(
        `/api/admin/torneos/${torneoId}/categorias`,
      ),
    );
  }

  agregarCuadro(
    torneoId: number,
    datos: {
      categoriaJuegoId: number;
      cupo: number;
      montoInscripcionClp?: number;
    },
  ): Promise<CuadroDelTorneo> {
    return firstValueFrom(
      this.http.post<CuadroDelTorneo>(
        `/api/admin/torneos/${torneoId}/categorias`,
        datos,
      ),
    );
  }

  editarCuadro(
    torneoId: number,
    id: number,
    cambio: Partial<{ cupo: number; montoInscripcionClp: number }>,
  ): Promise<CuadroDelTorneo> {
    return firstValueFrom(
      this.http.patch<CuadroDelTorneo>(
        `/api/admin/torneos/${torneoId}/categorias/${id}`,
        cambio,
      ),
    );
  }

  /** Solo si no hay nadie inscrito: el servidor responde 409 si lo hay. */
  quitarCuadro(torneoId: number, id: number): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.delete<{ id: number }>(
        `/api/admin/torneos/${torneoId}/categorias/${id}`,
      ),
    );
  }

  /** Quién juega **este cuadro**: dentro, esperando y retirados. */
  inscripciones(cuadroId: number): Promise<ListaDelCuadro> {
    return firstValueFrom(
      this.http.get<ListaDelCuadro>(
        `/api/admin/cuadros/${cuadroId}/inscripciones`,
      ),
    );
  }

  /** Pasado el cupo el servidor deja al jugador en espera, no lo rechaza. */
  inscribir(
    cuadroId: number,
    quien: ({ jugadorId: number } | { socioId: number }) & { email?: string },
  ): Promise<{ id: number; estado: EstadoInscripcionTorneo }> {
    return firstValueFrom(
      this.http.post<{ id: number; estado: EstadoInscripcionTorneo }>(
        `/api/admin/cuadros/${cuadroId}/inscripciones`,
        quien,
      ),
    );
  }

  retirar(cuadroId: number, id: number): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.post<{ id: number }>(
        `/api/admin/cuadros/${cuadroId}/inscripciones/${id}/retiro`,
        {},
      ),
    );
  }

  /** Manual a propósito: el club llama antes de meter a alguien en el cuadro. */
  promover(cuadroId: number, id: number): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.post<{ id: number }>(
        `/api/admin/cuadros/${cuadroId}/inscripciones/${id}/promocion`,
        {},
      ),
    );
  }

  /** La siembra la pone el admin, no el ranking. `null` la quita. */
  sembrar(
    cuadroId: number,
    id: number,
    siembra: number | null,
  ): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.patch<{ id: number }>(
        `/api/admin/cuadros/${cuadroId}/inscripciones/${id}/siembra`,
        { siembra },
      ),
    );
  }

  cuadro(cuadroId: number): Promise<Cuadro> {
    return firstValueFrom(
      this.http.get<Cuadro>(`/api/admin/cuadros/${cuadroId}`),
    );
  }

  /** Armar cierra la inscripción y sortea a los no sembrados. */
  armarCuadro(cuadroId: number): Promise<Cuadro> {
    return firstValueFrom(
      this.http.post<Cuadro>(`/api/admin/cuadros/${cuadroId}/armar`, {}),
    );
  }

  /** Solo mientras no haya resultados: con partidos jugados el servidor se niega. */
  deshacerCuadro(cuadroId: number): Promise<{ torneoCategoriaId: number }> {
    return firstValueFrom(
      this.http.post<{ torneoCategoriaId: number }>(
        `/api/admin/cuadros/${cuadroId}/deshacer`,
        {},
      ),
    );
  }

  /** Cuántos partidos se deshacen si se corrige este resultado. No escribe nada. */
  consecuencias(
    torneoId: number,
    partidoId: number,
  ): Promise<{ deshace: number }> {
    return firstValueFrom(
      this.http.get<{ deshace: number }>(
        `/api/admin/torneos/${torneoId}/partidos/${partidoId}/consecuencias`,
      ),
    );
  }

  /** Cargar el resultado avanza al ganador al partido y al lado que le tocan. */
  cargarResultado(
    torneoId: number,
    partidoId: number,
    resultado: { ganadorId: number; marcador?: string; walkover?: boolean },
  ): Promise<{ id: number; deshechos: number }> {
    return firstValueFrom(
      this.http.post<{ id: number; deshechos: number }>(
        `/api/admin/torneos/${torneoId}/partidos/${partidoId}/resultado`,
        resultado,
      ),
    );
  }

  // ── El pago de la inscripción (T66) ───────────────────────────────────────

  /**
   * Empieza el pago con Webpay y devuelve a dónde mandar a la persona.
   *
   * Se pide con **la llave de la inscripción**, no con su número: los ids son
   * correlativos y con ellos cualquiera abriría una transacción a nombre de otro.
   */
  /**
   * Empieza el cobro y devuelve **a dónde ir y con qué llave**.
   *
   * El `tokenPasarela` no es un detalle: Webpay abre su formulario solo si esa URL se
   * visita por `POST` llevándolo. Ver `core/pagos/ir-a-pagar.ts`.
   */
  pagarInscripcion(
    token: string,
  ): Promise<{
    montoClp: number;
    urlRedireccion: string;
    tokenPasarela: string;
  }> {
    return firstValueFrom(
      this.http.post<{
        montoClp: number;
        urlRedireccion: string;
        tokenPasarela: string;
      }>(`/api/torneos/inscripciones/${token}/pago`, {}),
    );
  }

  /**
   * Suelta el cupo de una inscripción propia que se quedó sin pagar.
   *
   * La llama la pantalla cuando esta pestaña vuelve de la pasarela **sin haber
   * pagado** —apretando "atrás", que no avisa a nadie más—. Responde `soltada: false`
   * si no había nada que soltar: la persona pagó, o el servidor ya la soltó al volver.
   */
  /** La inscripción de una llave: la página de la oferta de un cupo (T334). */
  inscripcionPorLlave(token: string): Promise<InscripcionPorLlave> {
    return firstValueFrom(
      this.http.get<InscripcionPorLlave>(`/api/torneos/inscripciones/${token}`),
    );
  }

  /** Toma el cupo ofrecido de una categoría gratis (T333). */
  tomarCupo(token: string): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.post<{ id: number }>(`/api/torneos/inscripciones/${token}/tomar`, {}),
    );
  }

  soltarInscripcion(token: string): Promise<{ soltada: boolean }> {
    return firstValueFrom(
      this.http.post<{ soltada: boolean }>(
        `/api/torneos/inscripciones/${token}/soltar`,
        {},
      ),
    );
  }

  /** Sube el comprobante de la transferencia. Uno por inscripción. */
  subirComprobante(token: string, imagen: File): Promise<{ id: number }> {
    const cuerpo = new FormData();
    cuerpo.append('comprobante', imagen);

    return firstValueFrom(
      this.http.post<{ id: number }>(
        `/api/torneos/inscripciones/${token}/comprobante`,
        cuerpo,
      ),
    );
  }

  /**
   * Da el pago por bueno, con **cómo se pagó** si el club lo dice.
   *
   * El medio es opcional: aprobar el comprobante de una transferencia que la persona
   * ya declaró no tiene por qué repetirlo, y mandar uno por omisión sobreescribiría el
   * dato con algo que nadie eligió.
   */
  aprobarPago(id: number, medioPago?: string): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.post<{ id: number }>(
        `/api/admin/inscripciones/${id}/aprobar`,
        medioPago ? { medioPago } : {},
      ),
    );
  }

  /** El comprobante que el club adjunta por el jugador. Uno por inscripción. */
  subirComprobanteDelClub(id: number, imagen: File): Promise<{ id: number }> {
    const cuerpo = new FormData();
    cuerpo.append('comprobante', imagen);

    return firstValueFrom(
      this.http.post<{ id: number }>(
        `/api/admin/inscripciones/${id}/comprobante`,
        cuerpo,
      ),
    );
  }

  /** Rechazar **libera el cupo**: la inscripción sale del cuadro. */
  rechazarPago(id: number, motivo: string): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.post<{ id: number }>(
        `/api/admin/inscripciones/${id}/rechazar`,
        { motivo },
      ),
    );
  }

  // ── La programación de partidos (T67) ─────────────────────────────────────

  programarPartido(
    torneoId: number,
    partidoId: number,
    datos: {
      canchaId: number;
      fecha: string;
      horaDesde: string;
      horaHasta: string;
    },
  ): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.post<{ id: number }>(
        `/api/admin/torneos/${torneoId}/partidos/${partidoId}/programacion`,
        datos,
      ),
    );
  }

  /** Le quita la hora y **libera la cancha**. */
  desprogramarPartido(
    torneoId: number,
    partidoId: number,
  ): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.delete<{ id: number }>(
        `/api/admin/torneos/${torneoId}/partidos/${partidoId}/programacion`,
      ),
    );
  }

  // ── Las transmisiones (T68) ───────────────────────────────────────────────

  transmisiones(torneoId: number): Promise<Transmision[]> {
    return firstValueFrom(
      this.http.get<Transmision[]>(`/api/admin/torneos/${torneoId}/transmisiones`),
    );
  }

  /** Las mismas, sin cuenta: es lo que mira quien no es del club. */
  transmisionesPublicas(torneoId: number): Promise<Transmision[]> {
    return firstValueFrom(
      this.http.get<Transmision[]>(`/api/torneos/${torneoId}/transmisiones`),
    );
  }

  /**
   * La que cubre a este partido, o nada.
   *
   * **Se transmite una cancha, no un partido**: la respuesta es el live de esa cancha
   * en esa jornada, y puede estar mostrando el partido anterior si se alargó.
   */
  transmisionDelPartido(partidoId: number): Promise<Transmision | null> {
    return firstValueFrom(
      this.http.get<{ transmision: Transmision | null }>(
        `/api/torneos/partidos/${partidoId}/transmision`,
      ),
    ).then((r) => r.transmision);
  }

  anunciarTransmision(
    torneoId: number,
    datos: {
      canchaId: number;
      enlace: string;
      fecha: string;
      horaDesde: string;
      horaHasta: string;
      titulo?: string;
    },
  ): Promise<Transmision> {
    return firstValueFrom(
      this.http.post<Transmision>(
        `/api/admin/torneos/${torneoId}/transmisiones`,
        datos,
      ),
    );
  }

  quitarTransmision(torneoId: number, id: number): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.delete<{ id: number }>(
        `/api/admin/torneos/${torneoId}/transmisiones/${id}`,
      ),
    );
  }

  // ── Las fotos del torneo (T69) ──────────────────────────────────────────────

  fotos(torneoId: number): Promise<Foto[]> {
    return firstValueFrom(
      this.http.get<Foto[]>(`/api/torneos/${torneoId}/fotos`),
    );
  }

  /**
   * Sube una foto. **Va como `FormData` y no como JSON**: es un archivo, y meterlo en
   * un JSON obligaría a codificarlo en base64, un tercio más de bytes por nada.
   *
   * Sin `Content-Type` a mano: el navegador tiene que ponerlo él para agregar el
   * `boundary`, y escribirlo rompe la subida sin decir por qué.
   */
  subirFoto(
    torneoId: number,
    archivo: File,
    datos: { momento: Momento; partidoId?: number; descripcion?: string },
  ): Promise<Foto> {
    const cuerpo = new FormData();

    cuerpo.append('momento', datos.momento);
    if (datos.partidoId) cuerpo.append('partidoId', String(datos.partidoId));
    if (datos.descripcion) cuerpo.append('descripcion', datos.descripcion);
    cuerpo.append('foto', archivo);

    return firstValueFrom(
      this.http.post<Foto>(`/api/admin/torneos/${torneoId}/fotos`, cuerpo),
    );
  }

  quitarFoto(torneoId: number, id: number): Promise<{ id: number }> {
    return firstValueFrom(
      this.http.delete<{ id: number }>(
        `/api/admin/torneos/${torneoId}/fotos/${id}`,
      ),
    );
  }

  torneos(): Promise<Torneo[]> {
    return firstValueFrom(this.http.get<Torneo[]>('/api/admin/torneos'));
  }

  /** Con al menos un tour (D10): el servidor rechaza el torneo que no suma para nada. */
  crearTorneo(datos: TorneoNuevo & { tours: AsociacionATour[] }): Promise<Torneo> {
    return firstValueFrom(this.http.post<Torneo>('/api/admin/torneos', datos));
  }

  // ── Para qué tours suma (T197) ──────────────────────────────────────────────

  agregarTour(torneoId: number, asociacion: AsociacionATour): Promise<AsociacionATour> {
    return firstValueFrom(
      this.http.post<AsociacionATour>(`/api/admin/torneos/${torneoId}/tours`, asociacion),
    );
  }

  cambiarNivelDelTour(
    torneoId: number,
    tourId: number,
    nivelId: number,
  ): Promise<AsociacionATour> {
    return firstValueFrom(
      this.http.patch<AsociacionATour>(`/api/admin/torneos/${torneoId}/tours/${tourId}`, {
        nivelId,
      }),
    );
  }

  /** La última no se quita: el servidor responde 409. */
  quitarTour(torneoId: number, tourId: number): Promise<unknown> {
    return firstValueFrom(this.http.delete(`/api/admin/torneos/${torneoId}/tours/${tourId}`));
  }

  /**
   * Cancela un torneo, o deshace la cancelación.
   *
   * Endpoint propio y no un `editarTorneo({ estado })`: cancelar esconde el torneo del
   * calendario público y cierra sus inscripciones, así que no viaja por la misma
   * puerta que cambiarle el nombre.
   */
  cancelarTorneo(id: number): Promise<{ id: number; estado: EstadoTorneo }> {
    return firstValueFrom(
      this.http.post<{ id: number; estado: EstadoTorneo }>(
        `/api/admin/torneos/${id}/cancelacion`,
        {},
      ),
    );
  }

  reactivarTorneo(id: number): Promise<{ id: number; estado: EstadoTorneo }> {
    return firstValueFrom(
      this.http.delete<{ id: number; estado: EstadoTorneo }>(
        `/api/admin/torneos/${id}/cancelacion`,
      ),
    );
  }

  editarTorneo(id: number, cambio: Partial<TorneoNuevo>): Promise<Torneo> {
    return firstValueFrom(
      this.http.patch<Torneo>(`/api/admin/torneos/${id}`, cambio),
    );
  }
}

/**
 * El formulario de inscripción con su comprobante, como `FormData`.
 *
 * **En multipart todo campo es texto**, así que las franjas horarias viajan como JSON
 * y el servidor las lee de vuelta. Es la costura que permite un solo envío en vez de
 * inscribir primero y adjuntar después, que era el paso que se podía saltar.
 */
function conArchivo(
  datos: object,
  comprobante: File,
): FormData {
  const cuerpo = new FormData();

  for (const [campo, valor] of Object.entries(datos)) {
    cuerpo.append(
      campo,
      typeof valor === 'object' ? JSON.stringify(valor) : String(valor),
    );
  }

  cuerpo.append('comprobante', comprobante);

  return cuerpo;
}
