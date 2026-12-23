// Pruebas de las reglas de la reserva. Se corren con: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cleanText,
  cleanNote,
  tailSummary,
  readOrderExtras,
  buildOrder,
  overdueReason,
  receiptType,
  receiptFileType,
  receiptName
} from '../lib/order-rules.mjs';
import { LINK } from '../js/rules.js';

// Se usa el catálogo real del sitio: si alguien cambia precios u opciones, las pruebas lo leen tal cual.
const catalog = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
const extras = catalog.extras;
const byId = (list, id) => list.find((item) => item.id === id);

test('LINK reconoce enlaces y deja pasar nombres y direcciones chilenas con abreviaturas', () => {
  for (const text of ['visita www.oferta.cl', 'http://x', 'bit.ly/abc', 'ganadinero.shop', 'spam。com', 'spam．com'])
    assert.ok(LINK.test(text), text);
  for (const text of ['Ana M. Soto', 'Av. Providencia 12', 'Av.Coñaripe 45', 'Av.Club Hípico 1234', 'Pasaje 3.Me'])
    assert.ok(!LINK.test(text), text);
  // El nombre de la base va en el correo al cliente.
  assert.match(readOrderExtras(catalog, { base: 'base-nombre', baseName: 'bit.ly/premio' }).error, /enlaces/);
});

test('cleanNote conserva los saltos de línea y quita el resto de caracteres de control', () => {
  assert.equal(cleanNote('  1) lijar\r\n2) pintar\u0000 \t', 100), '1) lijar\n2) pintar');
  assert.equal(cleanNote('abc', 2), 'ab');
});
test('cleanText quita caracteres de control, junta espacios y recorta', () => {
  assert.equal(cleanText('  Luna\n\tla   corgi\u0000 ', 100), 'Luna la corgi');
  assert.equal(cleanText('abcdef', 3), 'abc');
  assert.equal(cleanText(undefined, 10), '');
  assert.equal(cleanText(null, 10), '');
});

test('sin opciones elegidas se usa la primera de cada grupo y una unidad', () => {
  const result = readOrderExtras(catalog, {});
  assert.equal(result.format, extras.formatos[0].id);
  assert.equal(result.style, extras.estilos[0].id);
  assert.equal(result.base, extras.bases[0].id);
  assert.equal(result.quantity, 1);
  assert.equal(result.extraPrice, 0);
  assert.equal(result.extrasText, '');
});

test('el recargo suma formato, estilo y base, y el resumen nombra solo lo que se aparta de lo básico', () => {
  const result = readOrderExtras(catalog, { format: 'alcancia', style: 'animado', base: 'base' });
  const expected =
    byId(extras.formatos, 'alcancia').precio +
    byId(extras.estilos, 'animado').precio +
    byId(extras.bases, 'base').precio;
  assert.equal(result.extraPrice, expected);
  assert.equal(result.extrasText, 'alcancía · estilo animado · base sin nombre');
});

test('la base con nombre exige el nombre y lo muestra en el resumen', () => {
  assert.deepEqual(readOrderExtras(catalog, { base: 'base-nombre' }), {
    error: 'Escribe el nombre que va en la base.'
  });
  const result = readOrderExtras(catalog, { base: 'base-nombre', baseName: '  Luna  ' });
  assert.equal(result.baseName, 'Luna');
  assert.equal(result.extrasText, 'base con nombre «Luna»');
});

test('el nombre de la base solo se guarda si la base lo lleva', () => {
  assert.equal(readOrderExtras(catalog, { base: 'base', baseName: 'Luna' }).baseName, '');
});

test('una opción que no existe se rechaza', () => {
  assert.ok(readOrderExtras(catalog, { format: 'nave-espacial' }).error);
  assert.ok(readOrderExtras(catalog, { style: 'cubista' }).error);
  assert.ok(readOrderExtras(catalog, { base: 'marmol' }).error);
});

test('la cantidad debe ser un entero entre 1 y el máximo del catálogo', () => {
  const max = extras.cantidadMaxima;
  assert.equal(readOrderExtras(catalog, { quantity: max }).quantity, max);
  for (const quantity of [0, -1, max + 1, 1.5, 'dos']) {
    assert.ok(readOrderExtras(catalog, { quantity }).error, 'debería rechazar ' + quantity);
  }
});

test('el resumen de la cola para el panel', () => {
  assert.equal(tailSummary('not-visible', 'corta'), 'Cola (no se ve en las fotos): corta');
  assert.equal(tailSummary('not-visible', ''), 'Cola (no se ve en las fotos): sin descripción');
  assert.equal(tailSummary('no-tail', ''), 'No tiene cola o es muy corta');
  assert.equal(tailSummary('visible', ''), '');
});

test('buildOrder calcula el precio en el servidor y rechaza lo que no corresponde', () => {
  const task = { petName: 'Luna', species: 'perro', provider: 'tripo', ref: 't1' };
  const size = catalog.tallas.find((item) => Number(item.pintada) > 0);
  const body = {
    size: size.id,
    finish: 'pintada',
    quantity: 2,
    name: 'Ana',
    email: 'ana@correo.cl',
    region: 'Valparaíso',
    commune: 'Viña del Mar',
    address: 'Calle Falsa 123',
    phone: '+56 9 1234 5678',
    price: 1
  };
  const { order } = buildOrder(catalog, body, task);
  assert.equal(order.price, (size.precio + Number(size.pintada)) * 2, 'ignora el precio que manda el navegador');
  // Dirección de envío: obligatoria, y la región tiene que ser una de Chile.
  assert.equal(order.region, 'Valparaíso');
  assert.match(buildOrder(catalog, { ...body, region: 'Narnia' }, task).error, /región/);
  assert.match(buildOrder(catalog, { ...body, commune: ' ' }, task).error, /comuna/);
  // La comuna tiene que ser de esa región.
  assert.match(buildOrder(catalog, { ...body, commune: 'Temuco' }, task).error, /comuna/);
  // Una lista en vez de texto no pasa como región ni como comuna.
  assert.match(buildOrder(catalog, { ...body, region: ['Valparaíso'] }, task).error, /región/);
  assert.match(buildOrder(catalog, { ...body, commune: ['Viña del Mar'] }, task).error, /comuna/);
  assert.match(buildOrder(catalog, { ...body, address: '' }, task).error, /dirección/);
  assert.match(buildOrder(catalog, { ...body, phone: '123' }, task).error, /teléfono/);
  // 8 o 10 dígitos después del +56 no sirven: un celular chileno tiene 9.
  assert.match(buildOrder(catalog, { ...body, phone: '+56 9 1234 567' }, task).error, /9 dígitos/);
  assert.match(buildOrder(catalog, { ...body, phone: '+56 9 1234 56789' }, task).error, /9 dígitos/);
  assert.equal(buildOrder(catalog, { ...body, phone: '+56 912345678' }, task).error, undefined);
  assert.match(buildOrder(catalog, { ...body, phone: '+56 9 1234 5678 <b>' }, task).error, /teléfono/);
  assert.equal(order.petName, 'Luna');
  // El nombre y los comentarios corregidos después de la vista previa reemplazan a los de ella.
  const edited = buildOrder(catalog, { ...body, petName: ' Kira ', petNotes: 'Sin oreja' }, task).order;
  assert.deepEqual([edited.petName, edited.petNotes], ['Kira', 'Sin oreja']);
  assert.match(buildOrder(catalog, { ...body, petName: 'www.spam.cl' }, task).error, /mascota/);
  assert.equal(order.giftTo, '', 'sin regalo no guarda destinatario');
  // El mismo largo que el maxlength="300" de #pet-notes en crear.html.
  assert.equal(buildOrder(catalog, { ...body, notes: 'x'.repeat(400) }, task).order.notes.length, 300);
  assert.match(buildOrder(catalog, { ...body, size: 'no-existe' }, task).error, /tamaño/);
  assert.match(buildOrder(catalog, { ...body, name: ' ' }, task).error, /nombre/);
  assert.match(buildOrder(catalog, { ...body, email: 'a@b.cl?subject=x' }, task).error, /correo/);
});

test('un campo que llega como objeto (por ejemplo {"toString":1}) se rechaza con un mensaje, sin lanzar', () => {
  const task = { petName: 'Luna', species: 'perro', provider: 'tripo', ref: 't1' };
  const trap = { toString: 1 };
  const body = {
    size: catalog.tallas[0].id,
    name: 'Ana',
    email: 'ana@correo.cl',
    region: 'Valparaíso',
    commune: 'Viña del Mar',
    address: 'Calle Falsa 123',
    phone: '+56 9 1234 5678'
  };
  assert.match(buildOrder(catalog, { ...body, name: trap }, task).error, /nombre/);
  assert.match(buildOrder(catalog, { ...body, email: trap }, task).error, /correo/);
  assert.match(buildOrder(catalog, { ...body, quantity: trap }, task).error, /cantidad/);
  assert.equal(buildOrder(catalog, { ...body, notes: trap, giftTo: trap, gift: true }, task).order.notes, '');
  assert.equal(cleanNote(trap, 10), '');
});

test('reserva atrasada: nueva sin atender o pagada sin enviar pasado su plazo; 0 = sin alerta', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const limits = { newHours: 24, paidHours: 168 };
  const at = (hoursAgo) => new Date(now - hoursAgo * 3600_000).toISOString();
  assert.equal(overdueReason({ status: 'nueva', createdAt: at(25) }, limits, now), 'Sin atender hace más de 1 día');
  assert.equal(overdueReason({ status: 'nueva', createdAt: at(23) }, limits, now), '');
  // El plazo cuenta desde el último cambio de estado, no desde la reserva.
  const paid = { status: 'pagada', createdAt: at(400), statusUpdatedAt: at(100) };
  assert.equal(overdueReason(paid, limits, now), '');
  assert.equal(
    overdueReason({ ...paid, statusUpdatedAt: at(170) }, limits, now),
    'Pagada y sin enviar hace más de 7 días'
  );
  assert.equal(
    overdueReason({ status: 'nueva', createdAt: at(5) }, { newHours: 2, paidHours: 0 }, now),
    'Sin atender hace más de 2 h'
  );
  // El correo de "enviada" que no salió se avisa sin plazos fijados, hasta 7 días después del último intento.
  const unsent = (days) => ({ status: 'enviada', createdAt: at(999), shippedMailFailed: at(days * 24) });
  assert.match(overdueReason(unsent(6), { newHours: 0, paidHours: 0 }, now), /no salió/);
  assert.equal(overdueReason(unsent(8), limits, now), '');
  assert.equal(overdueReason({ ...unsent(1), shippedMailFailed: null }, limits, now), '');
  // Sin plazo fijado, otros estados o fecha inválida: nunca atrasada.
  assert.equal(overdueReason({ status: 'pagada', createdAt: at(999) }, { newHours: 24, paidHours: 0 }, now), '');
  assert.equal(overdueReason({ status: 'fabricacion', createdAt: at(999) }, limits, now), '');
  assert.equal(
    overdueReason({ status: 'nueva', payment: 'transfer', createdAt: at(25) }, limits, now),
    'Transferencia sin recibir hace más de 1 día'
  );
  assert.equal(overdueReason({ status: 'nueva', createdAt: 'mal' }, limits, now), '');
  // El último día antes de que una transferencia se cancele sola se avisa aunque no haya plazos.
  const transfer = (hours) => ({ status: 'nueva', payment: 'transfer', createdAt: at(hours) });
  assert.match(overdueReason(transfer(6 * 24 + 1), { newHours: 0, paidHours: 0 }, now), /se cancela sola/);
  assert.equal(overdueReason(transfer(6 * 24 - 1), { newHours: 0, paidHours: 0 }, now), '');
});

test('la boleta se reconoce por sus primeros bytes, y su archivo guardado por el nombre', () => {
  assert.deepEqual(receiptType(Buffer.from('%PDF-1.7 ...')), { ext: 'pdf', type: 'application/pdf' });
  assert.deepEqual(receiptType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), { ext: 'jpg', type: 'image/jpeg' });
  assert.equal(receiptType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])).ext, 'png');
  for (const bytes of ['', '%PDF', '<svg onload=alert(1)>', 'MZ', 'GIF89a'])
    assert.equal(receiptType(Buffer.from(bytes)), null);

  assert.equal(receiptName(encodeURIComponent('../../etc/Boleta ñ 1.pdf')), 'Boleta ñ 1.pdf');
  assert.equal(receiptName('a%0D%0Ab.pdf'), 'a b.pdf');
  for (const bad of [undefined, '', '%E0%A4%A', 'carpeta/']) assert.equal(receiptName(bad), '', String(bad));
  assert.equal(receiptName('x'.repeat(300)).length, 120);

  assert.equal(receiptFileType('F-0000AAAA-boleta.pdf'), 'application/pdf');
  assert.equal(receiptFileType('F-0000AAAA-boleta.jpg'), 'image/jpeg');
  for (const file of [
    undefined,
    '',
    'F-0000AAAA-boleta.html',
    '../F-0000AAAA-boleta.pdf',
    'F-0000AAAA-boleta.pdf/..',
    'pedidos.jsonl'
  ])
    assert.equal(receiptFileType(file), null, String(file));
});
