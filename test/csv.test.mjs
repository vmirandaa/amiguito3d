// Pruebas del CSV del panel (para Excel en español). Se corren con: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCsv, csvCell, csvDate } from '../js/csv.js';

test('el CSV lleva BOM, separador ";" y saltos de línea de Windows', () => {
  assert.equal(
    toCsv([
      ['Código', 'Mascota'],
      ['F-1', 'Ñandú']
    ]),
    '﻿"Código";"Mascota"\r\n"F-1";"Ñandú"\r\n'
  );
});

test('las comillas, los ";" y los saltos de línea quedan dentro de su celda', () => {
  assert.equal(csvCell('dice "hola"; y\nsigue'), '"dice ""hola""; y\nsigue"');
});

test('las celdas que parecen fórmulas se neutralizan con un apóstrofo', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  for (const start of ['+', '-', '@', '\t']) assert.equal(csvCell(start + '1').charAt(1), "'");
  assert.equal(csvCell(22990), '"22990"');
  assert.equal(csvCell(null), '""');
});

test('los números largos o con cero delante quedan completos en Excel', () => {
  assert.equal(csvCell('712345678901'), '"=""712345678901"""');
  assert.equal(csvCell('0012345678'), '"=""0012345678"""');
  for (const same of ['56912345678', '0', 'ST-0012345678901', 990990]) assert.equal(csvCell(same), '"' + same + '"');
});

test('la fecha sale como Excel la reconoce, y vacía si viene dañada (nunca "Invalid Date")', () => {
  assert.match(csvDate('2026-11-26T18:00:00.000Z'), /^2026-11-2\d \d\d:\d\d$/);
  for (const bad of ['no es fecha', undefined, null, '']) assert.equal(csvDate(bad), '', String(bad));
});
