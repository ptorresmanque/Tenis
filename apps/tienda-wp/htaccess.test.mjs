// T417. WordPress reescribe su bloque del .htaccess (insert_with_markers) buscando su marca de
// inicio como texto en CUALQUIER línea. Hasta el 2026-12-01, un comentario de htaccess.tienda la
// nombraba: WordPress tomó desde ese comentario como su bloque y borró en el servidor todas las
// reglas que venían después (HTTPS y "solo con su nombre").
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const htaccess = readFileSync(new URL('./htaccess.tienda', import.meta.url), 'utf8');

test('htaccess.tienda no escribe las marcas del bloque de WordPress', () => {
  assert.doesNotMatch(htaccess, /# (BEGIN|END) WordPress/);
});
