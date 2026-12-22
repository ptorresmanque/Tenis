import { describe, expect, it } from 'vitest';

import {
  diaDeLaUrl,
  diaEnPalabras,
  diaYHoraEnPalabras,
  enPesos,
  fechaEnElClub,
  horaEnElClub,
  hoyEnElClub,
  mananaEnElClub,
  mesCortoEnElClub,
  minutosDe,
  proximosDias,
  rangoDeDias,
} from './reloj-del-club';

/**
 * La grilla llega en UTC y se muestra en la hora del club. Formatearla con la
 * zona del navegador haría que el mismo bloque se lea distinto según dónde esté
 * el socio, y con un desfase fijo se leería mal medio año.
 */
describe('reloj del club', () => {
  it('muestra la hora de Santiago, no la del navegador', () => {
    // 12:00Z en agosto son las 08:00 en el club.
    expect(horaEnElClub('2026-08-17T12:00:00.000Z')).toBe('08:00');
  });

  it('en verano el mismo instante es otra hora', () => {
    // En enero Chile está en UTC-3: las 12:00Z son las 09:00.
    expect(horaEnElClub('2026-01-15T12:00:00.000Z')).toBe('09:00');
  });

  it('el domingo que Chile cambia la hora muestra la del club', () => {
    // 5 de abril, ya en UTC-4: las 13:00Z son las 09:00.
    expect(horaEnElClub('2026-04-05T13:00:00.000Z')).toBe('09:00');
    // 6 de septiembre, ya en UTC-3: las 13:00Z son las 10:00.
    expect(horaEnElClub('2026-09-06T13:00:00.000Z')).toBe('10:00');
  });

  it('hoy es el día del club, aunque en UTC ya sea mañana', () => {
    // Las 22:00 del 17 en Santiago son las 02:00 del 18 en UTC. Sin la zona, la
    // grilla saltaría al día siguiente cada noche a las nueve.
    expect(hoyEnElClub(new Date('2026-08-18T02:00:00.000Z'))).toBe('2026-08-17');
  });

  it('fecha un instante en el día del club, no en el de UTC', () => {
    // Las 22:00 de un lunes en Santiago son las 02:00 del martes en UTC. Cortar
    // el ISO daría martes: un día más que el que la persona escribió.
    expect(fechaEnElClub('2026-08-18T02:00:00.000Z')).toBe('2026-08-17');
  });

  it('nombra el día sin correrlo al anterior', () => {
    // Leer la fecha a medianoche UTC daría el día anterior en Santiago, y el
    // encabezado diría un día distinto del que muestra la grilla.
    expect(diaEnPalabras('2026-08-17')).toContain('lunes');
    expect(diaEnPalabras('2026-08-17')).toContain('17');
  });

  it('dice un instante con el día y la hora del club (T336)', () => {
    // 02:30 UTC del sábado es todavía el viernes a las 23:30 en Santiago (UTC-3).
    expect(diaYHoraEnPalabras('2026-10-17T02:30:00.000Z')).toBe(
      'viernes, 16 de octubre, a las 23:30',
    );
  });

  it.each([
    ['el mismo mes', '2027-01-10', '2027-01-16', 'Del 10 al 16 de enero de 2027'],
    ['meses distintos', '2027-01-28', '2027-02-03', 'Del 28 de enero al 3 de febrero de 2027'],
    [
      'años distintos',
      '2026-12-28',
      '2027-01-03',
      'Del 28 de diciembre de 2026 al 3 de enero de 2027',
    ],
    ['un solo día', '2027-01-10', '2027-01-10', '10 de enero de 2027'],
    // El mismo mes de otro año no es el mismo mes.
    [
      'el mismo mes de años distintos',
      '2026-01-10',
      '2027-01-16',
      'Del 10 de enero de 2026 al 16 de enero de 2027',
    ],
    // Una columna DATE viaja a veces con la hora pegada.
    ['las dos formas de la fecha', '2027-01-10', '2027-01-10T00:00:00.000Z', '10 de enero de 2027'],
  ])('dice un rango de días sin repetir lo que comparten: %s', (_, inicio, fin, frase) => {
    expect(rangoDeDias(inicio, fin)).toBe(frase);
  });

  it('abrevia el mes a tres letras y sin punto', () => {
    expect(mesCortoEnElClub('2026-08-17T15:00:00.000Z')).toBe('ago');
    // Septiembre es el que Intl abrevia con cuatro letras, "sept": el bloque de
    // fecha tiene ancho para tres.
    expect(mesCortoEnElClub('2026-09-07T15:00:00.000Z')).toBe('sep');
  });

  it('el mes es el del club, no el del navegador', () => {
    // 23:00 del 31 de agosto en Santiago ya es el 1 de septiembre en UTC. Quien
    // mire su tarjeta a esa hora tiene que leer el mes en que juega.
    expect(mesCortoEnElClub('2026-09-01T03:00:00.000Z')).toBe('ago');
  });

  it('escribe los montos en pesos chilenos, sin decimales', () => {
    // Sin espacios: según la versión de ICU el símbolo va pegado o separado por
    // un espacio duro, y no es eso lo que este test tiene que fijar.
    expect(enPesos(12000).replace(/\s/g, '')).toBe('$12.000');
  });
});

describe('La tira de días', () => {
  it('empieza en hoy y los dos primeros se llaman por su nombre', () => {
    const dias = proximosDias(7, new Date('2026-08-21T15:00:00.000Z'));

    expect(dias).toHaveLength(7);
    expect(dias[0]).toMatchObject({ fecha: '2026-08-21', etiqueta: 'Hoy', numero: '21' });
    expect(dias[1]).toMatchObject({ fecha: '2026-08-22', etiqueta: 'Mañana' });
    expect(dias[2].etiqueta).toBe('dom');
  });

  it('mañana es el día siguiente del club, aunque en UTC ya sea otro (T268)', () => {
    // 23:30 del 31 de agosto en Santiago son las 03:30 del 1 de septiembre en UTC.
    expect(mananaEnElClub(new Date('2026-09-01T03:30:00.000Z'))).toBe('2026-09-01');
    expect(mananaEnElClub(new Date('2026-08-31T15:00:00.000Z'))).toBe('2026-09-01');
  });

  it('cruza el fin de mes sin inventar un día 32', () => {
    const dias = proximosDias(3, new Date('2026-08-30T15:00:00.000Z'));

    expect(dias.map((d) => d.fecha)).toEqual(['2026-08-30', '2026-08-31', '2026-09-01']);
  });

  it('el domingo que Chile adelanta la hora no se salta un día', () => {
    // El cambio es a medianoche del primer domingo de septiembre: ese día tiene
    // 23 horas, y una tira que sumara 24 se saltaría el lunes.
    const dias = proximosDias(3, new Date('2026-09-05T15:00:00.000Z'));

    expect(dias.map((d) => d.fecha)).toEqual(['2026-09-05', '2026-09-06', '2026-09-07']);
  });
});

/**
 * Una fecha civil viaja de dos formas y las dos tienen que llegar al mismo día.
 *
 * Prisma serializa una columna `DATE` como un instante ISO completo, así que el mismo
 * dato llega como "2026-11-10" desde un formulario y como "2026-11-10T00:00:00.000Z"
 * desde la API. Concatenarle la hora a la segunda daba una fecha inválida, y el bloque
 * que la mostraba desaparecía sin un solo error a la vista.
 */
describe('diaEnPalabras', () => {
  it('lee la fecha civil como la escribe un formulario', () => {
    expect(diaEnPalabras('2026-11-10')).toContain('10 de noviembre');
  });

  it('**y también como la manda la API, con hora incluida**', () => {
    expect(diaEnPalabras('2026-11-10T00:00:00.000Z')).toContain('10 de noviembre');
  });

  it('no se corre un día: a medianoche UTC en Santiago todavía es ayer', () => {
    expect(diaEnPalabras('2026-11-10')).toContain('martes');
  });
});

describe('minutosDe', () => {
  it('lee lo que dura un bloque o una reserva de su inicio y su fin (T83b)', () => {
    expect(minutosDe({ inicio: '2026-10-05T22:00:00.000Z', fin: '2026-10-05T23:30:00.000Z' })).toBe(
      90,
    );
    expect(minutosDe({ inicio: '2026-10-05T22:00:00.000Z', fin: '2026-10-05T23:00:00.000Z' })).toBe(
      60,
    );
  });
});

/** T294. El día que llega en `?fecha=`: Clases y su página de agendar vuelven al mismo día. */
describe('diaDeLaUrl', () => {
  const MEDIODIA = new Date('2026-10-15T15:00:00.000Z');

  it('usa el día que viene en la URL', () => {
    expect(diaDeLaUrl('2026-10-20', MEDIODIA)).toBe('2026-10-20');
  });

  it('sin día, o con algo que no es un día, es hoy en el club', () => {
    expect(diaDeLaUrl(undefined, MEDIODIA)).toBe('2026-10-15');
    expect(diaDeLaUrl('mañana', MEDIODIA)).toBe('2026-10-15');
    expect(diaDeLaUrl('2026-10-20T00:00', MEDIODIA)).toBe('2026-10-15');
  });
});
