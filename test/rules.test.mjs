// Pruebas de las reglas que comparten el navegador y el servidor (js/rules.js). Se corren con: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ORDER_CODE, maxQuantity, canPaint, extrasPrice, unitPrice, receiptSearchText } from '../js/rules.js';

const catalog = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
const sizeM = catalog.tallas.find((size) => size.id === 'M');

test('el código de reserva es F- y ocho caracteres hexadecimales en mayúscula', () => {
  assert.ok(ORDER_CODE.test('F-ABCDEF12'));
  assert.ok(!ORDER_CODE.test('F-abcdef12'));
  assert.ok(!ORDER_CODE.test('ABCDEF12'));
  assert.ok(!ORDER_CODE.test('F-ABCDEF123'));
});

test('la cantidad máxima sale del catálogo, o 10 si no la indica', () => {
  assert.equal(maxQuantity(catalog.extras), catalog.extras.cantidadMaxima);
  assert.equal(maxQuantity({}), 10);
  assert.equal(maxQuantity(undefined), 10);
});

test('una talla se puede pintar solo si tiene recargo de pintura', () => {
  assert.equal(canPaint(sizeM), true);
  assert.equal(canPaint({ precio: 1000 }), false);
  assert.equal(canPaint({ precio: 1000, pintada: 0 }), false);
  assert.equal(canPaint(undefined), false);
});

test('los recargos de los extras se suman, y los que faltan no suman', () => {
  assert.equal(extrasPrice([{ precio: 1000 }, { precio: 500 }, null]), 1500);
  assert.equal(extrasPrice([{ precio: 0 }, undefined, {}]), 0);
});

test('el precio de una figura suma la talla, la pintura si corresponde y los extras', () => {
  const extras = [{ precio: 7990 }, { precio: 0 }, { precio: 3990 }];
  assert.equal(unitPrice(sizeM, false, extras), sizeM.precio + 7990 + 3990);
  assert.equal(unitPrice(sizeM, true, extras), sizeM.precio + sizeM.pintada + 7990 + 3990);
  assert.equal(unitPrice(sizeM, false, []), sizeM.precio);
});

test('el buscador del panel encuentra las reservas por su boleta: enviada, sin enviar o faltante', () => {
  const transfer = { payment: 'transfer', status: 'pagada' };
  assert.match(receiptSearchText(transfer), /^sin boleta/);
  assert.match(receiptSearchText({ ...transfer, receipt: { mailed: true } }), /^boleta enviada$/);
  assert.match(receiptSearchText({ ...transfer, receipt: { mailed: false } }), /^boleta sin enviar/);
  const named = { ...transfer, receipt: { mailed: true, name: 'Boleta 123.pdf', file: 'F-0000AAAA-boleta.pdf' } };
  assert.match(receiptSearchText(named), /Boleta 123\.pdf/);
  assert.match(receiptSearchText(named), /F-0000AAAA-boleta\.pdf/);
  // "sin boleta" no debe encontrar las que ya la tienen.
  assert.doesNotMatch(receiptSearchText({ ...transfer, receipt: { mailed: false } }), /sin boleta/);
  for (const order of [
    { payment: 'webpay', status: 'pagada' },
    { ...transfer, status: 'nueva' },
    { ...transfer, status: 'cancelada' },
    { ...transfer, dataDeletedAt: '2026-01-01' },
    { status: 'pagada' }
  ])
    assert.equal(receiptSearchText(order), '', JSON.stringify(order));
});

// Con las cookies bloqueadas, leer localStorage lanza SecurityError: api.js debe cargar igual (sin demo).
test('api.js carga aunque el almacenamiento esté bloqueado', async () => {
  const saved = ['location', 'localStorage'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { hostname: 'amiguito3d.cl' } });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new DOMException('Access is denied for this document.', 'SecurityError');
    }
  });
  try {
    assert.equal((await import('../js/api.js')).DEMO, false);
  } finally {
    for (const [key, descriptor] of saved)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
  }
});
