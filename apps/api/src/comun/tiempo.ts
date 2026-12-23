/**
 * La zona del club. Constante y no columna de `ConfiguracionClub`: el club es uno
 * solo y está en Santiago. Cuando haya un segundo club, será una columna.
 *
 * Zona IANA y nunca un desfase fijo: Chile cambia la hora dos veces al año y un
 * `-04:00` escrito a mano deja la grilla corrida medio año.
 */
export const ZONA_DEL_CLUB = 'America/Santiago';

/**
 * 'en-CA' da exactamente AAAA-MM-DD, que es lo que se necesita para rearmar la fecha. Uno
 * solo para todos: armarlo cuesta mucho más que usarlo, y la grilla lo pide por bloque (T436).
 */
const FECHA_CIVIL = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA_DEL_CLUB,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * El día de hoy en el club, como medianoche UTC — la misma forma en que las
 * columnas `DATE` vuelven de la base, así que se pueden comparar directamente.
 *
 * Importa de verdad: a las 21:00 de un 17 de agosto en Santiago ya es 18 de
 * agosto en UTC. Usar la fecha UTC dejaría morosos a los socios diez horas antes
 * de tiempo, todas las noches.
 */
export function hoyEnElClub(ahora = new Date()): Date {
  return new Date(`${FECHA_CIVIL.format(ahora)}T00:00:00.000Z`);
}

const RELOJ = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA_DEL_CLUB,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/**
 * Qué marca el reloj del club en un instante dado, expresado como si esa lectura
 * fuera UTC. Restarlo del instante da el desfase vigente en ese momento — el que
 * corresponda, no uno fijo.
 */
function lecturaDelReloj(instante: Date): number {
  const p = RELOJ.formatToParts(instante).reduce<Record<string, string>>(
    (acumulado, parte) => {
      acumulado[parte.type] = parte.value;
      return acumulado;
    },
    {},
  );

  return Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
  );
}

/**
 * Cuántos minutos marca el reloj del club entre dos instantes (T82).
 *
 * Es como se reserva: "de 23:00 a 24:00" es una hora aunque, la noche en que Chile
 * atrasa el reloj, pasen dos de verdad. Restar los instantes daría 120.
 */
export function minutosDeRelojEntre(inicio: Date, fin: Date): number {
  return (lecturaDelReloj(fin) - lecturaDelReloj(inicio)) / (60 * 1000);
}

/** "HH:MM" en 00:00–24:00. Las 24:00 son la medianoche del día siguiente. */
const HORA_VALIDA = /^([01]\d|2[0-4]):([0-5]\d)$/;

/**
 * Una hora del reloj del club, "HH:MM", en minutos desde la medianoche.
 *
 * Valida acá y no en cada quien la use: viene de una columna de texto que escribe
 * el panel, y un `NaN` que se propaga sin ruido se ve como un club que no abre.
 */
export function minutosDeReloj(hora: string): number {
  const partes = HORA_VALIDA.exec(hora);
  if (!partes) {
    throw new Error(`Hora del club ilegible: "${hora}". Se espera HH:MM.`);
  }

  const [, hh, mm] = partes;
  if (hh === '24' && mm !== '00') {
    throw new Error(
      `Hora del club ilegible: "${hora}". Después de 24:00 no hay.`,
    );
  }

  return Number(hh) * 60 + Number(mm);
}

/** El inverso de `minutosDeReloj`. 1440 minutos son las "24:00". */
export function horaDeReloj(minutos: number): string {
  const hh = String(Math.floor(minutos / 60)).padStart(2, '0');
  const mm = String(minutos % 60).padStart(2, '0');

  return `${hh}:${mm}`;
}

const FECHA_VALIDA = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Una fecha civil "AAAA-MM-DD" como medianoche UTC — la misma forma en que vuelven
 * las columnas `DATE`, así que se compara con ellas directamente.
 *
 * No alcanza con que `Date` la acepte: `new Date('2026-02-30T00:00:00Z')` no es
 * inválida, se desborda en silencio al 2 de marzo. En T12 la fecha llega por query
 * string, así que alguien pediría la disponibilidad del 30 de febrero y recibiría
 * la del 2 de marzo sin que nada avise.
 */
export function fechaDelClub(fecha: string): Date {
  const partes = FECHA_VALIDA.exec(fecha);
  // Una fecha ilegible da `Invalid Date`, cuyos componentes son `NaN` y no
  // coinciden con nada: no hace falta comprobarla aparte.
  const instante = new Date(`${fecha}T00:00:00.000Z`);

  // Que `Date` la acepte no basta: hay que comprobar que conserve el día pedido.
  const seConserva =
    partes !== null &&
    instante.getUTCFullYear() === Number(partes[1]) &&
    instante.getUTCMonth() === Number(partes[2]) - 1 &&
    instante.getUTCDate() === Number(partes[3]);

  if (!seConserva) {
    throw new Error(
      `Fecha del club ilegible: "${fecha}". Se espera AAAA-MM-DD.`,
    );
  }

  return instante;
}

/**
 * Lo que `instanteEnElClub` ya convirtió, en milisegundos (T436).
 *
 * La grilla de un día pide las mismas pocas horas miles de veces —por bloque, por cancha
 * y por franja—, y leer el calendario de zonas en cada una era casi todo lo que tardaba.
 * No envejece: qué instante son las 19:00 de un día es un dato fijo, y si Chile cambia la
 * regla, la nueva llega con una versión de Node y un reinicio.
 */
const YA_CONVERTIDOS = new Map<string, number>();

/** La fecha la elige quien consulta: sin tope, la memoria crecería sin fin. */
const MAX_YA_CONVERTIDOS = 5_000;

/**
 * El instante en que el reloj del club marca `hora` del día `fecha`.
 *
 * Es el camino inverso de `hoyEnElClub` y el que sostiene toda la grilla: el admin
 * configura "abre a las 08:00" y eso hay que volverlo un momento en el tiempo. En
 * agosto esas 08:00 son las 12:00Z y en enero las 11:00Z.
 *
 * @param fecha Fecha civil del club, "AAAA-MM-DD".
 * @param hora  Hora del reloj del club, "HH:MM". "24:00" es medianoche del día
 *              siguiente, para el club que cierra a las doce.
 */
export function instanteEnElClub(fecha: string, hora: string): Date {
  const clave = `${fecha} ${hora}`;
  let instante = YA_CONVERTIDOS.get(clave);

  if (instante === undefined) {
    instante = convertir(fecha, hora);
    // Se vacía entero y no de a uno: rehacer las horas de un día no cuesta nada.
    if (YA_CONVERTIDOS.size >= MAX_YA_CONVERTIDOS) YA_CONVERTIDOS.clear();
    YA_CONVERTIDOS.set(clave, instante);
  }

  // Una fecha nueva cada vez: `Date` se puede modificar, y una compartida la cambiaría
  // para todos.
  return new Date(instante);
}

/** La conversión de `instanteEnElClub`, en milisegundos y sin recordar nada. */
function convertir(fecha: string, hora: string): number {
  const minutos = minutosDeReloj(hora);
  const dia = fechaDelClub(fecha);

  // La lectura de reloj buscada, en la misma escala que `lecturaDelReloj`.
  const buscada = dia.getTime() + minutos * 60_000;

  // Dos pasadas: la primera estima con el desfase del instante equivocado y la
  // segunda corrige con el del instante estimado. Con eso basta salvo en los dos
  // domingos del año, y para esos está el filtro de abajo.
  const primera = buscada - (lecturaDelReloj(new Date(buscada)) - buscada);
  const segunda = buscada - (lecturaDelReloj(new Date(primera)) - primera);

  // Un candidato sirve solo si el reloj marca en él exactamente lo que se pidió.
  // El domingo que atrasa, la medianoche parece ocurrir dos veces y una de las dos
  // es mentira: a esa hora el reloj todavía marca las 23:00 del día anterior.
  const validos = [primera, segunda].filter(
    (t) => lecturaDelReloj(new Date(t)) === buscada,
  );

  // Entre dos vueltas válidas del reloj, la primera. Si ninguna lo es, la hora no
  // existe —el domingo que adelanta se salta una— y se corre lo que saltó el reloj.
  return validos.length > 0 ? Math.min(...validos) : Math.max(primera, segunda);
}

/**
 * Una columna `DATE` como la fecha civil que es, "AAAA-MM-DD".
 *
 * El inverso de `fechaDelClub`. Vive acá porque ya eran dos copias iguales en
 * `torneos` y el ranking habría sido la tercera: una fecha civil que sale con hora
 * invita a que la pantalla muestre el día anterior, y ese error hay que arreglarlo
 * en un solo lugar.
 */
export function comoFechaCivil(fecha: Date): string {
  return fecha.toISOString().slice(0, 10);
}

/**
 * El mes del club al que pertenece un **instante**, "AAAA-MM".
 *
 * Distinto de `comoFechaCivil`, y la diferencia es la que rompe reportes: aquélla lee
 * una columna `DATE` —que ya viene como medianoche UTC del día civil— y ésta convierte
 * un instante con el reloj del club antes de mirarlo.
 *
 * A las 21:00 de un 31 de agosto en Santiago ya es septiembre en UTC. Como el club
 * cierra a las 22:00, leer un instante en UTC corre de mes **toda** hora de la tarde
 * del último día de cualquier mes: la emisión de cuotas se adelantaría un mes, y en los
 * reportes esa hora aparece en un mes que ni siquiera se pidió.
 *
 * Se compara como texto porque "AAAA-MM" ordena igual que la fecha: es la propiedad que
 * hace que el formato exista.
 */
export function mesEnElClub(instante: Date): string {
  return comoFechaCivil(hoyEnElClub(instante)).slice(0, 7);
}

/**
 * Si esa cadena es una fecha civil del club que existe de verdad.
 *
 * Vive acá y no en cada controlador porque la usan tres —la agenda, la reserva del
 * mesón y las clases públicas— y tres copias de un `try/catch` son tres lugares donde
 * arreglar el día que `fechaDelClub` cambie de excepción.
 */
export function esFechaDelClub(fecha: string): boolean {
  try {
    fechaDelClub(fecha);
    return true;
  } catch {
    return false;
  }
}
