// Número de WhatsApp del negocio (CONTACT_PHONE en .env). Se corre con: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whatsappNumber } from '../lib/config.mjs';
import { whatsappLink, formatPhone } from '../js/site.js';

test('acepta el número escrito de varias formas y lo deja como lo pide wa.me', () => {
  assert.equal(whatsappNumber('+56 9 1234 5678'), '56912345678');
  assert.equal(whatsappNumber('56912345678'), '56912345678');
  assert.equal(whatsappNumber('9 1234 5678'), '56912345678');
  assert.equal(whatsappNumber('+1 (415) 555-0100'), '14155550100');
});

test('vacío o inválido: sin número (y la página no muestra WhatsApp)', () => {
  for (const raw of [undefined, '', '   ', '12345', 'sin número', '+56 2 234', '1'.repeat(16)])
    assert.equal(whatsappNumber(raw), '', String(raw));
});

test('enlace con el mensaje escrito y número legible', () => {
  assert.equal(
    whatsappLink('56912345678', 'Hola, mi pedido F-1A2B3C4D & más'),
    'https://wa.me/56912345678?text=Hola%2C%20mi%20pedido%20F-1A2B3C4D%20%26%20m%C3%A1s'
  );
  assert.equal(whatsappLink('56912345678'), 'https://wa.me/56912345678');
  assert.equal(formatPhone('56912345678'), '+56 9 1234 5678');
  assert.equal(formatPhone('14155550100'), '+14155550100');
});
