import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { Privacidad } from './privacidad';

/**
 * D9. Este test no revisa la redacción, que es del club: revisa que no se pierda
 * nada de lo que la política tiene que tener a la vista. Hasta el 15-10-2027 rige
 * la Ley 19.628 (ver el comentario de privacidad.ts).
 */
describe('Política de privacidad', () => {
  function texto(): string {
    TestBed.resetTestingModule();
    const fixture = TestBed.createComponent(Privacidad);
    fixture.detectChanges();

    return (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
  }

  it('lleva versión y fecha', () => {
    expect(texto()).toMatch(/Versión \d+\.\d+ · vigente desde el \d{1,2} de \w+ de \d{4}/);
  });

  it.each([
    ['el responsable y su RUT', 'Fedal SpA, RUT 77.950.109-4'],
    ['el representante legal', 'Jonatan Illanes Bravo'],
    ['el domicilio', 'Lircay lt 42, Temuco'],
    ['el canal para ejercer los derechos', 'contacto@fedal.cl'],
    ['la ley que rige hoy', 'Ley 19.628'],
    ['el plazo de respuesta del art. 16', '2 días hábiles'],
    ['el tribunal ante el que se reclama', 'juez de letras en lo civil de Temuco'],
    ['quién procesa los pagos', 'Transbank'],
    ['dónde se alojan los datos', 'Haulmer'],
    ['la transferencia internacional', 'Estados Unidos'],
    ['las decisiones automatizadas', 'Decisiones automatizadas'],
    ['cuánto se guardan los pagos', '6 años'],
    // Versión 1.1 (T118): lo que trajo la quinta parte.
    ['el mapa de "El club" y a quién se lo pide el navegador', 'OpenStreetMap'],
    ['los botones para llegar, que abren otro servicio', 'Waze'],
    ['la confirmación de la reserva', 'confirmación de tu reserva'],
    ['el aviso de cada cambio de una reserva', 'cada cambio de tu reserva'],
    ['el recordatorio de la cuota', 'recordatorio de tu cuota'],
    ['el aviso al rival de un partido interno', 'partido interno'],
    ['que el socio vuelve a ver a sus invitados', 'te los sugerimos'],
    // T119: el ranking interno, anterior a la quinta parte, no tenía su tratamiento.
    ['el ranking interno y quién lo ve', 'Juegas partidos internos'],
    ['que un partido cuenta solo confirmado', 'solo cuando tu rival lo confirma'],
    ['cuánto se guardan los partidos internos', 'Partidos internos y ranking interno'],
    // Versión 1.2 (T138): lo que trajo la sexta parte.
    ['el correo del inscrito en un torneo', 'teléfono, correo, el club o lugar de dónde vienes'],
    ['que el estado del pago se publica', 'si tu inscripción está pagada o pendiente'],
    ['que ni el teléfono ni el correo se publican', 'El teléfono y el correo no se publican'],
    ['la confirmación de la inscripción', 'la confirmación de tu inscripción'],
    ['el resultado del pago de la inscripción', 'el pago de tu inscripción quedó confirmado o rechazado'],
    ['el aviso del cuadro armado', 'el cuadro se armó o cambió'],
    ['el aviso de la programación de un partido', 'programa, cambia o quita la hora'],
    ['el aviso a los administradores con el comprobante', 'comprobante de transferencia que llega'],
    ['que el teléfono es chileno', '+56 y nueve dígitos'],
    // Versión 1.3 (T385): los días de gracia de la cuota.
    ['que la cuota bloquea después de la gracia', 'después de los días de gracia que fija el club'],
    ['que la incorporación impaga bloquea', 'si debes la incorporación'],
    // Versión 1.4: rige la Ley 19.628 (la 21.719 se postergó) y la tienda del club.
    ['el derecho de información', 'Información:'],
    ['el derecho de modificación', 'Modificación:'],
    ['el derecho de eliminación', 'Eliminación:'],
    ['el derecho de bloqueo', 'Bloqueo:'],
    ['que los derechos son gratis', 'te da derecho, gratis y en cualquier momento'],
    ['el cupón de socio de la tienda', 'cupón de socio'],
    ['la tienda en línea del club', 'tienda.fedal.cl'],
    ['cuánto queda el correo en la lista de la tienda', 'Correo en la lista de socios'],
    // Versión 1.5 (T423): queda registro de lo que cada uno acepta.
    ['que se guarda lo que aceptaste', 'Aceptas esta política'],
    ['qué se guarda de la aceptación', 'las palabras exactas de la casilla'],
    ['que no se guarda la IP con la aceptación', 'Junto con eso no guardamos tu dirección IP'],
    ['cuánto se guarda la aceptación', 'El mismo tiempo que lo que aceptaste'],
    ['cómo retirar el consentimiento de la cuenta', 'Si retiras el de tu cuenta'],
  ])('nombra %s', (_, frase) => {
    expect(texto()).toContain(frase);
  });

  it('la versión 1.5 es la que nombra lo nuevo', () => {
    expect(texto()).toContain('Versión 1.5');
  });

  it('la oposición y la portabilidad van como compromiso del club, no como derecho legal', () => {
    const t = texto();
    const compromiso = t.indexOf('aunque la ley no nos obliga');

    expect(compromiso).toBeGreaterThan(-1);
    for (const extra of ['Oposición:', 'Portabilidad:']) {
      expect(t.indexOf(extra)).toBeGreaterThan(compromiso);
    }
  });

  it.each([
    ['el plazo de la Ley 21.719', '30 días corridos'],
    ['la Agencia, que todavía no funciona', 'Agencia de Protección de Datos Personales'],
    ['el encargado de prevención de la Ley 21.719', 'encargado de prevención'],
    ['el delegado de protección de datos de la Ley 21.719', 'delegado de protección'],
  ])('ya no nombra %s, que no rige hasta el 15-10-2027', (_, frase) => {
    expect(texto()).not.toContain(frase);
  });

  it('ya no dice que la cuota impaga bloquea desde el primer día (T385)', () => {
    // Con la gracia (SPEC-cuotas.md § Días de gracia), el socio sigue reservando unos días.
    expect(texto()).not.toContain('Si tu cuota está impaga o tu ficha');
  });

  it('el cupo de invitados se describe como funciona desde A5: por reservas', () => {
    expect(texto()).toContain('reservas con invitados por mes');
    expect(texto()).not.toContain('e invitados por mes');
  });

  it('el correo de contacto se puede apretar', () => {
    TestBed.resetTestingModule();
    const fixture = TestBed.createComponent(Privacidad);
    fixture.detectChanges();

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('a[href="mailto:contacto@fedal.cl"]'),
    ).not.toBeNull();
  });
});
