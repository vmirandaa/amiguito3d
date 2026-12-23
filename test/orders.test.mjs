// Prueba de una reserva completa: precio, archivos copiados y línea guardada. Se corre con: npm test
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import http from 'node:http';
import { listen } from '../tools/ports.mjs';

// Todo en una carpeta temporal, sin tocar pedidos/ ni las fotos de un servidor que esté corriendo.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-prueba-'));
process.env.ORDERS_DIR = path.join(dir, 'pedidos');
process.env.PORT = '0';
// Sin clave de Tripo: el .env local puede tener la real y una reserva pediría un 3D de verdad.
process.env.TRIPO_API_KEY = ' ';
// Correos apagados: el .env local no pisa una variable ya definida, y mailConfig lee " " como vacía.
process.env.SMTP_HOST = ' ';
// Sin datos bancarios salvo en la prueba de transferencia (el .env local puede tenerlos).
process.env.BANK_NAME = ' ';
// Sin Webpay: con claves en el .env local, una reserva de prueba crearía una transacción en Transbank.
process.env.WEBPAY_COMMERCE_CODE = ' ';
const {
  handleOrder,
  handleTracking,
  handleWebpayReturn,
  readOrders,
  findOrder,
  saveOrderState,
  saveOrderDetails,
  notifyStatusChange,
  purgeOldPhotos,
  purgeOldOrderData,
  purgeUnpaidOrders,
  confirmRecentPayments,
  expireTransfers,
  checkOrderModels,
  startOrderModel,
  retryOrderModel
} = await import('../lib/orders.mjs');
const { tasks } = await import('../lib/previews.mjs');
const { startFakeWebpay, webpayEnv } = await import('../tools/fake-webpay.mjs');
const { startFakeTripo } = await import('../tools/fake-tripo.mjs');
const { webpayConfig, createWebpayPayment } = await import('../lib/webpay.mjs');
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const catalog = JSON.parse(fs.readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));

const photoDir = path.join(dir, 'vista-previa');
fs.mkdirSync(photoDir);
fs.writeFileSync(path.join(photoDir, 'vista-1.png'), 'imagen');
fs.writeFileSync(path.join(photoDir, 'foto-1.jpg'), 'foto');
tasks.set('tarea', {
  state: 'done',
  imagePath: path.join(photoDir, 'vista-1.png'),
  imageTaskId: 'imagen-1',
  photoDir,
  photos: [{ file: 'foto-1.jpg', label: 'Front' }],
  petName: 'Luna',
  species: 'perro',
  petNotes: '',
  provider: 'tripo',
  ref: {}
});

// Llama a handleOrder como lo haría el servidor y devuelve { status, body }.
function order(body) {
  const request = Readable.from([Buffer.from(JSON.stringify(body))]);
  request.headers = {};
  return new Promise((resolve) => {
    const response = {
      writeHead(status) {
        this.status = status;
      },
      end(text) {
        resolve({ status: this.status, body: JSON.parse(text) });
      }
    };
    handleOrder(request, response);
  });
}
const valid = {
  taskId: 'tarea',
  size: 'L',
  finish: 'pintada',
  format: 'alcancia',
  base: 'base-nombre',
  baseName: 'Luna',
  quantity: 2,
  name: 'Ana',
  email: 'ana@prueba.test',
  region: 'Valparaíso',
  commune: 'Viña del Mar',
  address: 'Calle Falsa 123',
  phone: '+56 9 1234 5678'
};

test('una reserva guarda el precio que calcula el servidor, el modelo y las fotos', async () => {
  const { status, body } = await order(valid);
  assert.equal(status, 201);
  const [saved] = await readOrders();
  assert.equal(saved.code, body.code);
  const size = catalog.tallas.find((item) => item.id === 'L');
  const alcancia = catalog.extras.formatos.find((item) => item.id === 'alcancia');
  const base = catalog.extras.bases.find((item) => item.id === 'base-nombre');
  assert.equal(saved.unitPrice, size.precio + size.pintada + alcancia.precio + base.precio);
  assert.equal(saved.price, saved.unitPrice * 2);
  assert.equal(saved.extrasText, 'alcancía · base con nombre «Luna»');
  // Se guarda la vista previa 2D y la tarea de la que sale el 3D. Sin forma de pago configurada, el 3D espera a que
  // el taller la marque pagada: una reserva gratis no gasta créditos.
  assert.equal(saved.hasPreview, true);
  assert.equal(saved.imageTaskId, 'imagen-1');
  assert.equal(saved.modelState, 'pago');
  assert.deepEqual(saved.photos, [{ file: body.code + '-foto-1.jpg', label: 'Front' }]);
  assert.ok(fs.existsSync(path.join(dir, 'pedidos', body.code + '-foto-1.jpg')));

  // La misma vista previa no se reserva dos veces: devuelve el mismo código.
  const again = await order(valid);
  assert.equal(again.body.code, body.code);
  assert.equal((await readOrders()).length, 1);
});

test('una reserva sin vista previa lista o con datos inválidos se rechaza', async () => {
  assert.equal((await order({ ...valid, taskId: 'no-existe' })).status, 409);
  // Mientras se genera otra vista previa ("Probar otra"), se pide esperar en vez de decir que ya no está.
  tasks.set('generando', { ...tasks.get('tarea'), state: 'waiting', orderCode: undefined });
  assert.match((await order({ ...valid, taskId: 'generando' })).body.error, /Espera a que termine/);
  assert.equal((await order({ ...valid, size: 'XXL' })).status, 400);
  assert.equal((await order({ ...valid, email: 'sin-arroba' })).status, 400);
  // Nombre y dirección van en el correo al cliente: con un enlace, el formulario serviría para mandar publicidad.
  assert.equal((await order({ ...valid, name: 'Gana premios en www.oferta.cl' })).status, 400);
  assert.equal((await order({ ...valid, address: 'https://oferta.example' })).status, 400);
  // Un correo con ? o & metía asunto y texto en el enlace mailto: del panel.
  assert.equal((await order({ ...valid, email: 'a@b.cl?body=hola&subject=x' })).status, 400);
  assert.equal((await order({ ...valid, quantity: 99 })).status, 400);
});

test('dos envíos casi juntos de la misma vista previa crean una sola reserva', async () => {
  tasks.set('tarea-doble', { ...tasks.get('tarea'), orderCode: undefined, ordering: false });
  const before = (await readOrders()).length;
  const results = await Promise.all([
    order({ ...valid, taskId: 'tarea-doble', email: 'doble@prueba.test' }),
    order({ ...valid, taskId: 'tarea-doble', email: 'doble@prueba.test' })
  ]);
  // La segunda espera a la primera y recibe el mismo código, sin error.
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 201]);
  const codes = results.map((result) => result.body.code);
  assert.equal(codes[0], codes[1]);
  assert.equal((await readOrders()).length, before + 1);
});

test('findOrder trae una reserva con su estado, igual que readOrders', async () => {
  const [first] = await readOrders();
  assert.deepEqual(await findOrder(first.code), first);
  assert.equal(await findOrder('F-00000000'), null);
  assert.equal(await findOrder('no es un código'), null);
});

test('el estado se guarda sin dejar archivos a medio escribir', async () => {
  const [saved] = await readOrders();
  await saveOrderState(saved.code, 'pagada');
  assert.equal((await readOrders())[0].status, 'pagada');
  assert.deepEqual(
    fs.readdirSync(path.join(dir, 'pedidos')).filter((file) => file.endsWith('.tmp')),
    []
  );
});

test('el regalo se guarda limpio y recortado, y sin la casilla no se guarda nada', async () => {
  tasks.set('tarea-regalo', { ...tasks.get('tarea'), orderCode: undefined });
  const { status, body } = await order({
    ...valid,
    taskId: 'tarea-regalo',
    gift: true,
    giftTo: '<b>Javi</b>\n' + 'x'.repeat(500),
    giftMessage: 'Feliz\u0000 cumple ' + 'y'.repeat(400)
  });
  assert.equal(status, 201);
  const saved = (await readOrders()).find((item) => item.code === body.code);
  assert.equal(saved.gift, true);
  assert.equal(saved.giftTo.length, 80);
  assert.ok(saved.giftTo.startsWith('<b>Javi</b> xxx'));
  assert.equal(saved.giftMessage.length, 200);
  assert.ok(saved.giftMessage.startsWith('Feliz cumple'));

  tasks.set('tarea-sin-regalo', { ...tasks.get('tarea'), orderCode: undefined });
  const plain = await order({
    ...valid,
    taskId: 'tarea-sin-regalo',
    email: 'sin-regalo@prueba.test',
    gift: 'true',
    giftTo: 'Alguien'
  });
  const other = (await readOrders()).find((item) => item.code === plain.body.code);
  assert.equal(other.gift, false);
  assert.equal(other.giftTo, '');
});

// Crea una reserva nueva con su propia vista previa (cada vista previa se reserva una sola vez), con un correo
// propio: con el mismo, el tope de reservas sin pagar por correo se llenaría.
async function newOrder(id) {
  const taskDir = path.join(dir, 'vista-' + id);
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, 'vista-1.png'), 'imagen');
  fs.writeFileSync(path.join(taskDir, 'foto-1.jpg'), 'foto');
  tasks.set(id, {
    ...tasks.get('tarea'),
    photoDir: taskDir,
    imagePath: path.join(taskDir, 'vista-1.png'),
    imageTaskId: 'imagen-1',
    orderCode: undefined
  });
  const { body } = await order({ ...valid, taskId: id, email: id + '@prueba.test' });
  return body.code;
}
const statesFile = () => path.join(dir, 'pedidos', 'estados.json');
const readOrderLine = (file, code) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .find((order) => order.code === code);
const readStates = () => JSON.parse(fs.readFileSync(statesFile(), 'utf8'));

test('dos cambios casi juntos no hacen volver a un estado anterior', async () => {
  const code = await newOrder('carrera');
  await saveOrderState(code, 'pagada');
  // Los dos leen "pagada" al empezar; la regla se decide en la fila de guardado, no antes.
  const [shipped, making] = await Promise.all([saveOrderState(code, 'enviada'), saveOrderState(code, 'fabricacion')]);
  assert.equal(shipped.changed, true);
  assert.deepEqual(making, { changed: false, previous: 'enviada', blocked: true });
  assert.equal(readStates()[code].status, 'enviada');
});

test('cada cambio de estado queda en el historial; repetir el mismo no cambia nada', async () => {
  const code = await newOrder('historial');
  assert.deepEqual(await saveOrderState(code, 'pagada'), { changed: true, previous: 'nueva', blocked: false });
  const first = readStates()[code];
  assert.deepEqual(await saveOrderState(code, 'pagada'), { changed: false, previous: 'pagada', blocked: false });
  assert.deepEqual(readStates()[code], first);
  await saveOrderState(code, 'enviada');
  await saveOrderDetails(code, { shipping: { carrier: 'Starken', number: '123' }, notes: 'nota' });
  await saveOrderState(code, 'cancelada');
  const saved = readStates()[code];
  assert.deepEqual(
    saved.history.map((entry) => entry.status),
    ['pagada', 'enviada', 'cancelada']
  );
  assert.deepEqual(saved.shipping, { carrier: 'Starken', number: '123' });
  assert.equal(saved.notes, 'nota');
  assert.equal(saved.updatedAt, saved.history.at(-1).at);
  const listed = (await readOrders()).find((item) => item.code === code);
  assert.equal(listed.internalNotes, 'nota');
  assert.equal(listed.statusUpdatedAt, saved.updatedAt);
});

test('una reserva antigua en "contactada" se lee como nueva también al comparar con lo que ve el panel', async () => {
  const code = await newOrder('contactada');
  fs.writeFileSync(statesFile(), JSON.stringify({ ...readStates(), [code]: { status: 'contactada' } }));
  assert.equal((await saveOrderState(code, 'pagada', { status: 'nueva', shipping: null })).changed, true);
});

test('una reserva antigua sin historial ni envío se lee igual', async () => {
  const code = await newOrder('antigua');
  const states = readStates();
  states[code] = { status: 'fabricacion', updatedAt: '2026-01-02T10:00:00.000Z' };
  fs.writeFileSync(statesFile(), JSON.stringify(states));
  const listed = (await readOrders()).find((item) => item.code === code);
  assert.equal(listed.status, 'fabricacion');
  assert.deepEqual(listed.history, []);
  assert.equal(listed.shipping, null);
  assert.equal(listed.internalNotes, '');
});

test('el aviso al cliente sale solo si el estado cambió a pagada, en fabricación, enviada o cancelada', () => {
  let calls = 0;
  const send = async () => {
    calls += 1;
    return { configured: false };
  };
  const someOrder = { code: 'F-00000001' };
  assert.equal(notifyStatusChange(someOrder, 'pagada', { changed: true }, send), true);
  assert.equal(notifyStatusChange(someOrder, 'pagada', { changed: false }, send), false);
  assert.equal(notifyStatusChange(someOrder, 'nueva', { changed: true }, send), false);
  assert.equal(notifyStatusChange(someOrder, 'fabricacion', { changed: true }, send), true);
  assert.equal(notifyStatusChange(someOrder, 'enviada', { changed: true }, send), true);
  assert.equal(notifyStatusChange(someOrder, 'cancelada', { changed: true }, send), true);
  assert.equal(calls, 4);
});

test('las fotos de reservas canceladas o enviadas se borran pasado el plazo; el modelo y los datos quedan', async () => {
  const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const cases = {
    cancelada31: ['cancelada', 31],
    cancelada29: ['cancelada', 29],
    enviada91: ['enviada', 91],
    enviada89: ['enviada', 89]
  };
  const codes = {};
  for (const [id, [status, age]] of Object.entries(cases)) {
    codes[id] = await newOrder('retencion-' + id);
    await saveOrderState(codes[id], status);
    const states = readStates();
    states[codes[id]].updatedAt = daysAgo(age);
    fs.writeFileSync(statesFile(), JSON.stringify(states));
  }
  const photo = (id) => path.join(dir, 'pedidos', codes[id] + '-foto-1.jpg');

  // Con los plazos en 0 no se borra nada.
  process.env.PHOTO_RETENTION_CANCELLED_DAYS = '0';
  process.env.PHOTO_RETENTION_SHIPPED_DAYS = '0';
  assert.deepEqual(await purgeOldPhotos(), []);
  assert.ok(fs.existsSync(photo('cancelada31')));

  delete process.env.PHOTO_RETENTION_CANCELLED_DAYS;
  delete process.env.PHOTO_RETENTION_SHIPPED_DAYS;
  const purged = (await purgeOldPhotos()).map((item) => item.code).sort();
  assert.deepEqual(purged, [codes.cancelada31, codes.enviada91].sort());
  assert.ok(!fs.existsSync(photo('cancelada31')));
  assert.ok(!fs.existsSync(photo('enviada91')));
  assert.ok(fs.existsSync(photo('cancelada29')));
  assert.ok(fs.existsSync(photo('enviada89')));
  const listed = (await readOrders()).find((item) => item.code === codes.cancelada31);
  assert.deepEqual(listed.photos, []);
  assert.ok(listed.photosDeletedAt);
  assert.equal(listed.hasPreview, true);
  assert.equal(listed.name, 'Ana');
  // Una segunda pasada no vuelve a borrar ni a anotar nada.
  assert.deepEqual(await purgeOldPhotos(), []);
});

test('un año después de enviada o cancelada se borran el modelo y los datos personales; el resto de la reserva queda', async () => {
  const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const codes = {};
  for (const [id, status, age] of [
    ['vieja', 'enviada', 366],
    ['cancelada', 'cancelada', 400],
    ['reciente', 'enviada', 364],
    ['pagada', 'pagada', 500]
  ]) {
    codes[id] = await newOrder('anual-' + id);
    await saveOrderState(codes[id], status);
    await saveOrderDetails(codes[id], { notes: 'nota del taller', shipping: { carrier: 'X', number: '1' } });
    fs.writeFileSync(path.join(dir, 'pedidos', codes[id] + '-boleta.pdf'), '%PDF-1.4');
    const states = readStates();
    states[codes[id]].updatedAt = daysAgo(age);
    states[codes[id]].model3d = { taskId: 't', doneAt: daysAgo(age) };
    fs.writeFileSync(statesFile(), JSON.stringify(states));
  }
  // Una reserva nueva que llega mientras se reescribe pedidos.jsonl no se pierde.
  const [purged, arriving] = await Promise.all([purgeOldOrderData(), newOrder('anual-llega')]);
  assert.deepEqual(purged.map((item) => item.code).sort(), [codes.vieja, codes.cancelada].sort());
  assert.ok(await findOrder(arriving));
  const gone = await findOrder(codes.vieja);
  for (const field of ['name', 'email', 'petName', 'notes', 'baseName']) assert.equal(gone[field], '', field);
  assert.equal(gone.extrasText, 'alcancía · base con nombre');
  assert.equal(gone.modelState, '', 'su 3D no está "en camino"');
  assert.equal(gone.hasPreview, false);
  assert.deepEqual(gone.photos, []);
  assert.equal(gone.price > 0 && gone.size !== '', true, 'quedan talla y precio');
  assert.equal(gone.internalNotes, '');
  assert.equal(gone.shipping, null);
  assert.ok(gone.dataDeletedAt);
  assert.ok(!fs.existsSync(path.join(dir, 'pedidos', codes.vieja + '-foto-1.jpg')));
  // La boleta lleva datos del cliente: se va con ellos, aunque el estado ya no la nombre.
  assert.ok(!fs.existsSync(path.join(dir, 'pedidos', codes.vieja + '-boleta.pdf')));
  assert.ok(fs.existsSync(path.join(dir, 'pedidos', codes.reciente + '-boleta.pdf')));
  // Mi pedido ya no la encuentra con el correo de antes.
  assert.equal((await track(JSON.stringify({ code: codes.vieja, email: 'ana@prueba.test' }))).status, 404);
  const kept = await findOrder(codes.reciente);
  assert.equal(kept.name, 'Ana');
  assert.equal(kept.hasPreview, true);
  assert.equal((await findOrder(codes.pagada)).hasPreview, true);
  // Con el plazo en 0 no se borra nada, y una segunda pasada no vuelve a tocar nada.
  process.env.ORDER_RETENTION_DAYS = '0';
  assert.deepEqual(await purgeOldOrderData(), []);
  delete process.env.ORDER_RETENTION_DAYS;
  assert.deepEqual(await purgeOldOrderData(), []);
});

test('una transferencia que no llega en 7 días se cancela sola y avisa; si la plata sí llegó, se puede marcar pagada', async () => {
  const file = path.join(dir, 'pedidos', 'pedidos.jsonl');
  const day = 24 * 60 * 60 * 1000;
  const add = (code, age, fields) =>
    fs.appendFileSync(
      file,
      JSON.stringify({
        code,
        createdAt: new Date(Date.now() - age * day).toISOString(),
        name: 'Ana',
        email: 'ana@prueba.test',
        measure: '8 cm',
        price: 17990,
        payment: 'transfer',
        photos: [],
        ...fields
      }) + '\n'
    );
  const [late, early, paid, manual] = ['F-0000AA01', 'F-0000AA02', 'F-0000AA03', 'F-0000AA04'];
  add(late, 7.1);
  add(early, 4);
  add(paid, 30);
  add(manual, 30, { payment: undefined }); // sin forma de pago: la coordina el taller, no se cancela sola
  await saveOrderState(paid, 'pagada');
  const mails = [];
  const send = async (order, status) => {
    mails.push([order.code, status, Boolean(order.expiredAt)]);
    return { configured: true, sent: true };
  };
  const ours = (codes) => codes.filter((code) => code.startsWith('F-0000AA'));
  // La primera vez solo se anota el aviso, aunque ya pasaran los 7 días (servidor detenido, respaldo restaurado).
  const now = Date.now();
  assert.deepEqual(ours(await expireTransfers(now, send)), []);
  assert.deepEqual(ours(await expireTransfers(now + 0.9 * day, send)), []);
  assert.equal((await findOrder(late)).status, 'nueva');
  assert.deepEqual(ours(await expireTransfers(now + 1.01 * day, send)), [late]);
  assert.deepEqual(ours(await expireTransfers(now + 1.02 * day, send)), [], 'una sola vez');
  assert.deepEqual(
    mails.filter(([code]) => code.startsWith('F-0000AA')),
    [[late, 'cancelada', true]]
  );
  const status = async (code) => (await findOrder(code)).status;
  assert.deepEqual(
    [await status(late), await status(early), await status(paid), await status(manual)],
    ['cancelada', 'nueva', 'pagada', 'nueva']
  );
  // La plata sí había llegado: a pagada se puede, a otro estado no. Cancelada después a mano, queda así.
  assert.equal((await saveOrderState(late, 'nueva')).blocked, true);
  assert.equal((await saveOrderState(late, 'pagada')).changed, true);
  assert.equal((await findOrder(late)).expiredAt, null);
  assert.equal((await saveOrderState(late, 'cancelada')).changed, true);
  assert.equal((await saveOrderState(late, 'pagada')).blocked, true);
  // Con los datos ya borrados no se retoma.
  assert.deepEqual(ours(await expireTransfers(now + 2.5 * day, send)), []);
  assert.deepEqual(ours(await expireTransfers(now + 4 * day, send)), [early]);
  await saveOrderDetails(early, { dataDeletedAt: new Date().toISOString() });
  assert.equal((await saveOrderState(early, 'pagada')).blocked, true);
});

test('si estados.json está dañado, un cambio no lo reemplaza (se perderían los estados de todas las reservas)', async () => {
  const code = await newOrder('estados-danados');
  await saveOrderState(code, 'pagada');
  const good = fs.readFileSync(statesFile(), 'utf8');
  const damaged = good.slice(0, -5); // por ejemplo, editado a mano y guardado a medias
  fs.writeFileSync(statesFile(), damaged);
  await assert.rejects(saveOrderState(code, 'enviada'));
  await assert.rejects(saveOrderDetails(code, { notes: 'x' }));
  assert.equal(fs.readFileSync(statesFile(), 'utf8'), damaged, 'el archivo queda como estaba, para repararlo');
  fs.writeFileSync(statesFile(), good);
  // Arreglado el archivo, se sigue guardando normal.
  assert.equal((await saveOrderState(code, 'enviada')).changed, true);
});

// Llama a handleTracking con el cuerpo tal cual (texto) y devuelve { status, body }.
function track(text, ip = 'seguimiento-' + Math.random()) {
  const request = Readable.from([Buffer.from(text)]);
  request.headers = {};
  request.socket = { remoteAddress: ip };
  return new Promise((resolve) => {
    handleTracking(request, {
      writeHead(status) {
        this.status = status;
      },
      end(body) {
        resolve({ status: this.status, body: JSON.parse(body) });
      }
    });
  });
}
test('el seguimiento con JSON dañado, vacío o que no es un objeto responde 400; con datos que no calzan, 404', async () => {
  for (const text of ['{dañado', '', 'null', '"F-00000001"']) assert.equal((await track(text)).status, 400, text);
  const code = await newOrder('seguimiento');
  assert.equal((await track(JSON.stringify({ code, email: 'otro@prueba.test' }))).status, 404);
  const found = await track(JSON.stringify({ code, email: 'SEGUIMIENTO@prueba.test ' }));
  assert.equal(found.status, 200);
  assert.equal(found.body.code, code);
  assert.equal(found.body.email, undefined, 'el correo no sale en el seguimiento');
});

test('si el panel cambia el estado mientras la retención la revisa, sus fotos no se borran', async () => {
  const code = await newOrder('retencion-carrera');
  await saveOrderState(code, 'enviada');
  const states = readStates();
  states[code].updatedAt = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString();
  fs.writeFileSync(statesFile(), JSON.stringify(states));
  // Justo después de que la retención lee los estados (la ve enviada hace 100 días), el panel la cancela.
  const realRead = fs.promises.readFile;
  let changed = null;
  const spy = mock.method(fs.promises, 'readFile', async (...args) => {
    const result = await realRead.apply(fs.promises, args);
    if (!changed && args[0] === statesFile()) changed = saveOrderState(code, 'cancelada');
    return result;
  });
  let purged;
  try {
    purged = await purgeOldPhotos();
  } finally {
    spy.mock.restore();
  }
  await changed;
  assert.ok(!purged.some((item) => item.code === code));
  assert.ok(fs.existsSync(path.join(dir, 'pedidos', code + '-foto-1.jpg')));
  const listed = await findOrder(code);
  assert.equal(listed.status, 'cancelada');
  assert.equal(listed.photosDeletedAt, null);
  assert.equal(listed.photos.length, 1);
});

test('si la reserva no se puede anotar, no quedan copias sueltas del modelo ni de las fotos', async () => {
  tasks.set('tarea-disco-lleno', { ...tasks.get('tarea'), orderCode: undefined });
  const files = () => fs.readdirSync(path.join(dir, 'pedidos')).sort();
  const before = files();
  const full = Object.assign(new Error('ENOSPC: no queda espacio'), { code: 'ENOSPC' });
  const spy = mock.method(fs.promises, 'appendFile', async () => {
    throw full;
  });
  const request = Readable.from([Buffer.from(JSON.stringify({ ...valid, taskId: 'tarea-disco-lleno' }))]);
  request.headers = {};
  try {
    await assert.rejects(handleOrder(request, { writeHead() {}, end() {} }), /ENOSPC/);
  } finally {
    spy.mock.restore();
  }
  assert.deepEqual(files(), before);
  // La vista previa sigue disponible para reintentar.
  assert.equal((await order({ ...valid, taskId: 'tarea-disco-lleno', email: 'disco@prueba.test' })).status, 201);
});

test('las reservas que esperan el pago de Webpay no se ven, y pasada una hora sin pagar se borran con sus archivos', async () => {
  const ordersFile = path.join(dir, 'pedidos', 'pedidos.jsonl');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const line = (code, createdAt) =>
    JSON.stringify({ code, createdAt, price: 17990, payment: 'webpay', modelFile: code + '.glb', photos: [] }) + '\n';
  fs.appendFileSync(ordersFile, line('F-0000F001', old) + line('F-0000F002', new Date().toISOString()));
  fs.writeFileSync(path.join(dir, 'pedidos', 'F-0000F001.glb'), 'modelo');
  assert.equal(await findOrder('F-0000F001'), null, 'por pagar: oculta');
  assert.ok(!(await readOrders()).some((order) => order.code.startsWith('F-0000F00')));
  assert.ok(await findOrder('F-0000F001', { all: true }));

  // Con su pago en Webpay pero sin Webpay configurado, no se puede revisar si se pagó: se conserva.
  fs.appendFileSync(
    ordersFile,
    JSON.stringify({ code: 'F-0000F003', createdAt: old, price: 17990, payment: 'webpay', payToken: 't', photos: [] }) +
      '\n'
  );
  assert.deepEqual(await purgeUnpaidOrders(Date.now(), null), ['F-0000F001']);
  assert.ok(await findOrder('F-0000F003', { all: true }), 'la que tiene pago en Webpay sigue');
  assert.equal(await findOrder('F-0000F001', { all: true }), null, 'la vieja se borró');
  assert.ok(!fs.existsSync(path.join(dir, 'pedidos', 'F-0000F001.glb')));
  assert.ok(await findOrder('F-0000F002', { all: true }), 'la reciente sigue esperando su pago');
  assert.ok((await readOrders()).length > 0, 'las demás reservas siguen');
});

test('antes de borrar una reserva sin pagar se intenta confirmar en Webpay: pagada sin volver al sitio se confirma, con otro monto queda para revisar, lo demás se borra', async () => {
  const fake = await startFakeWebpay();
  try {
    const webpay = webpayConfig(webpayEnv(fake));
    const ordersFile = path.join(dir, 'pedidos', 'pedidos.jsonl');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    // Cómo quedó cada pago en Webpay: pagó en el banco y nunca volvió al sitio, ni siquiera entró, lo rechazaron…
    const cases = {
      'F-0000E001': 'autorizada',
      'F-0000E002': 'creada',
      'F-0000E003': 'rechazada',
      'F-0000E004': 'autorizada',
      'F-0000E005': 'anulada'
    };
    for (const [code, state] of Object.entries(cases)) {
      const { token } = await createWebpayPayment(webpay, { code, amount: 17990, baseUrl: 'http://127.0.0.1:9' });
      fake.payments.get(token).state = state;
      // La E004 se pagó por 17.990 pero la reserva vale otra cosa: no se confirma, queda para revisar.
      const price = code === 'F-0000E004' ? 22990 : 17990;
      fs.appendFileSync(
        ordersFile,
        JSON.stringify({ code, createdAt: old, price, payment: 'webpay', payToken: token, photos: [] }) + '\n'
      );
    }
    const ours = (codes) => codes.filter((code) => code.startsWith('F-0000E')).sort();
    // Webpay no responde (red caída): no se borra nada a ciegas, se reintenta en la siguiente revisión.
    const down = await purgeUnpaidOrders(Date.now(), { ...webpay, apiBase: 'http://127.0.0.1:9' });
    assert.deepEqual(ours(down), []);
    assert.ok(await findOrder('F-0000E003', { all: true }));

    const gone = await purgeUnpaidOrders(Date.now(), webpay);
    assert.deepEqual(ours(gone), ['F-0000E002', 'F-0000E003', 'F-0000E005'], 'se borran las que no se pagaron');
    assert.equal((await findOrder('F-0000E001')).status, 'pagada', 'pagada sin volver al sitio: confirmada');
    assert.equal(fake.payments.get(readOrderLine(ordersFile, 'F-0000E001').payToken).state, 'confirmada');
    assert.ok(readStates()['F-0000E004'].paymentReview, 'otro monto: marcada para revisar');
    // No se confirma, pero el taller la ve en el panel (como nueva) para revisarla y marcarla a mano.
    assert.equal((await findOrder('F-0000E004'))?.status, 'nueva', 'otro monto: visible, sin confirmar');
    assert.equal(readStates()['F-0000E004'].paidAt, undefined);
    // La que está para revisar no se borra nunca, y la pagada tampoco.
    assert.deepEqual(ours(await purgeUnpaidOrders(Date.now() + 8 * 24 * 60 * 60 * 1000, webpay)), []);
    assert.ok(await findOrder('F-0000E004', { all: true }));
  } finally {
    await fake.close();
  }
});

test('pagó en Webpay y cerró la página: el servidor confirma solo los pagos abiertos hace poco', async () => {
  const fake = await startFakeWebpay();
  try {
    const webpay = webpayConfig(webpayEnv(fake));
    const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
    const cases = {
      'F-0000D001': { state: 'autorizada', createdAt: minutesAgo(2), price: 17990 },
      'F-0000D002': { state: 'creada', createdAt: minutesAgo(1), price: 17990 }, // todavía en el formulario
      'F-0000D003': { state: 'autorizada', createdAt: minutesAgo(40), price: 17990 }, // Transbank ya no dejaría
      'F-0000D004': { state: 'autorizada', createdAt: minutesAgo(3), price: 22990 } // pagó otro monto
    };
    for (const [code, { state, createdAt, price }] of Object.entries(cases)) {
      const { token } = await createWebpayPayment(webpay, { code, amount: 17990, baseUrl: 'http://127.0.0.1:9' });
      fake.payments.get(token).state = state;
      const line = { code, createdAt, price, payment: 'webpay', payToken: token, photos: [] };
      fs.appendFileSync(path.join(dir, 'pedidos', 'pedidos.jsonl'), JSON.stringify(line) + '\n');
    }
    // Sin respuesta de Webpay no cambia nada ni lanza; dos revisiones a la vez son una sola.
    await confirmRecentPayments(Date.now(), { ...webpay, apiBase: 'http://127.0.0.1:9' });
    assert.equal(await findOrder('F-0000D001'), null);
    assert.equal(confirmRecentPayments(Date.now(), webpay), confirmRecentPayments(Date.now(), webpay));
    await confirmRecentPayments(Date.now(), webpay);
    assert.equal((await findOrder('F-0000D001')).status, 'pagada');
    assert.equal((await findOrder('F-0000D001')).history.length, 1, 'una sola vez');
    assert.equal(await findOrder('F-0000D002'), null);
    assert.equal(await findOrder('F-0000D003'), null);
    assert.ok(readStates()['F-0000D004'].paymentReview, 'otro monto: para revisar');
    assert.equal(readStates()['F-0000D004'].paidAt, undefined);
    // Si termina de pagar, la revisión siguiente la confirma.
    fake.payments.get(readOrderLine(path.join(dir, 'pedidos', 'pedidos.jsonl'), 'F-0000D002').payToken).state =
      'autorizada';
    await confirmRecentPayments(Date.now(), webpay);
    assert.equal((await findOrder('F-0000D002')).status, 'pagada');
  } finally {
    await fake.close();
  }
});

test('reserva por transferencia: visible como "nueva", con los datos bancarios en la respuesta y en Mi pedido', async () => {
  const bank = { BANK_NAME: 'Banco Prueba', BANK_ACCOUNT_NUMBER: '123', BANK_HOLDER: 'Taller', BANK_RUT: '1-9' };
  Object.assign(process.env, bank);
  const transferOrder = { ...valid, email: 'transferencia@prueba.test' };
  try {
    const id = 'transferencia';
    const taskDir = path.join(dir, 'vista-' + id);
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(path.join(taskDir, 'vista-1.png'), 'imagen');
    tasks.set(id, {
      ...tasks.get('tarea'),
      photoDir: taskDir,
      imagePath: path.join(taskDir, 'vista-1.png'),
      imageTaskId: 'imagen-1',
      orderCode: undefined
    });
    // Pide Webpay, que no está configurado: queda por transferencia, que sí lo está.
    const { status, body } = await order({ ...transferOrder, taskId: id, payment: 'webpay' });
    assert.equal(status, 201);
    assert.equal(body.transfer.bank, 'Banco Prueba');
    assert.equal(body.transfer.holder, 'Taller');
    assert.ok(body.price > 0);
    const saved = await findOrder(body.code);
    assert.equal(saved.payment, 'transfer');
    assert.equal(saved.status, 'nueva');
    // El 3D espera el pago: una transferencia que nunca llega no gasta créditos.
    assert.equal(saved.modelState, 'pago');
    // Reintentar con la misma figura devuelve la misma reserva y los datos de nuevo.
    assert.deepEqual((await order({ ...transferOrder, taskId: id })).body, body);
    // Otra pestaña con otro tamaño recibe la misma reserva con su precio guardado, no el del envío nuevo.
    assert.equal((await order({ ...transferOrder, taskId: id, size: 'S', finish: 'blanco' })).body.price, body.price);
    const tracked = await track(JSON.stringify({ code: body.code, email: transferOrder.email }));
    assert.equal(tracked.body.payment, 'transfer');
    assert.equal(tracked.body.transfer.number, '123');
    // Ya pagada, Mi pedido deja de mostrar a dónde transferir.
    await saveOrderState(body.code, 'pagada');
    const paid = (await track(JSON.stringify({ code: body.code, email: transferOrder.email }))).body;
    assert.equal(paid.transfer, null);
    assert.equal(paid.modelState, 'generando');
  } finally {
    for (const key of Object.keys(bank)) delete process.env[key];
    process.env.BANK_NAME = ' ';
  }
});

test('el seguimiento solo cuenta las búsquedas fallidas: mirar la propia reserva muchas veces no bloquea', async () => {
  const { code, email } = (await readOrders()).find((saved) => saved.email === valid.email);
  const ip = 'mira-seguido';
  for (let i = 0; i < 25; i += 1) assert.equal((await track(JSON.stringify({ code, email }), ip)).status, 200);
  // Las fallidas sí: 20 al mismo tiempo, y la siguiente (aunque sea correcta) espera.
  const wrong = JSON.stringify({ code, email: 'otro@prueba.test' });
  await Promise.all(Array.from({ length: 20 }, () => track(wrong, ip)));
  assert.equal((await track(JSON.stringify({ code, email }), ip)).status, 429);
});

test('por transferencia, un correo con 3 reservas sin pagar no puede hacer otra', async () => {
  const bank = { BANK_NAME: 'Banco Prueba', BANK_ACCOUNT_NUMBER: '123', BANK_HOLDER: 'Taller', BANK_RUT: '1-9' };
  Object.assign(process.env, bank);
  const email = 'muchas@prueba.test';
  const line = (code) =>
    JSON.stringify({ code, createdAt: new Date().toISOString(), price: 1, payment: 'transfer', email, photos: [] }) +
    '\n';
  fs.appendFileSync(
    path.join(dir, 'pedidos', 'pedidos.jsonl'),
    line('F-0000D101') + line('F-0000D102') + line('F-0000D103')
  );
  try {
    tasks.set('cuarta', { ...tasks.get('tarea'), orderCode: undefined });
    const refused = await order({ ...valid, taskId: 'cuarta', email: 'MUCHAS@prueba.test' });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /3 reservas sin pagar/);
    // El mismo buzón escrito con "+algo" también cuenta.
    assert.equal((await order({ ...valid, taskId: 'cuarta', email: 'muchas+otra@prueba.test' })).status, 409);
    // Pagada una, ya puede reservar.
    await saveOrderState('F-0000D101', 'pagada');
    assert.equal((await order({ ...valid, taskId: 'cuarta', email })).status, 201);
    // Quedan 2 sin pagar: de dos reservas simultáneas desde otras vistas previas, solo una pasa.
    await saveOrderState('F-0000D102', 'pagada');
    tasks.set('quinta', { ...tasks.get('tarea'), orderCode: undefined });
    tasks.set('sexta', { ...tasks.get('tarea'), orderCode: undefined });
    const both = await Promise.all([
      order({ ...valid, taskId: 'quinta', email }),
      order({ ...valid, taskId: 'sexta', email })
    ]);
    assert.deepEqual(both.map((result) => result.status).sort(), [201, 409]);
  } finally {
    for (const key of Object.keys(bank)) delete process.env[key];
    process.env.BANK_NAME = ' ';
  }
});

test('si pedidos.jsonl quedó sin salto de línea final, la reserva siguiente no se pega a la última', async () => {
  const ordersFile = path.join(dir, 'pedidos', 'pedidos.jsonl');
  const last = await newOrder('antes-del-corte');
  // Por ejemplo, editado a mano en el VPS o una escritura cortada.
  fs.writeFileSync(ordersFile, fs.readFileSync(ordersFile, 'utf8').trimEnd());
  const next = await newOrder('despues-del-corte');
  assert.ok(await findOrder(last), 'la última sigue');
  assert.ok(await findOrder(next), 'la nueva quedó en su propia línea');
});

// Deja una sola reserva esperando su 3D (ya pedido) y un servicio 3D configurado en `base`; devuelve cómo deshacerlo.
function onlyOrderWaitingModel(code, base) {
  const ordersFile = path.join(dir, 'pedidos', 'pedidos.jsonl');
  const kept = [fs.readFileSync(ordersFile, 'utf8'), fs.readFileSync(statesFile(), 'utf8')];
  fs.writeFileSync(ordersFile, JSON.stringify({ code, createdAt: new Date().toISOString(), imageTaskId: 'i' }) + '\n');
  fs.writeFileSync(statesFile(), JSON.stringify({ [code]: { model3d: { taskId: 't' } } }));
  Object.assign(process.env, { TRIPO_API_KEY: 'prueba', TRIPO_API_BASE: base });
  return () => {
    Object.assign(process.env, { TRIPO_API_KEY: ' ', TRIPO_API_BASE: '' });
    fs.writeFileSync(ordersFile, kept[0]);
    fs.writeFileSync(statesFile(), kept[1]);
  };
}

test('si el disco se llena al guardar el 3D, no queda un .glb cortado que cuente como modelo listo', async () => {
  const code = 'F-0000E001';
  const service = http.createServer((request, response) => {
    if (request.url.endsWith('.glb')) return response.end('modelo completo');
    const output = { model_url: 'http://127.0.0.1:' + service.address().port + '/modelo.glb' };
    response.end(JSON.stringify({ code: 0, data: { status: 'success', output } }));
  });
  await listen(service);
  const undo = onlyOrderWaitingModel(code, 'http://127.0.0.1:' + service.address().port);
  const writeFile = fs.promises.writeFile;
  const spy = mock.method(fs.promises, 'writeFile', async (file, ...rest) => {
    if (!String(file).includes('.glb')) return writeFile(file, ...rest);
    fs.writeFileSync(file, 'mod');
    throw Object.assign(new Error('ENOSPC: no queda espacio'), { code: 'ENOSPC' });
  });
  try {
    await checkOrderModels();
    assert.equal((await findOrder(code)).hasModel, false);
    spy.mock.restore();
    // Con espacio de nuevo, la revisión siguiente lo descarga entero.
    await checkOrderModels();
    assert.equal(fs.readFileSync(path.join(dir, 'pedidos', code + '.glb'), 'utf8'), 'modelo completo');
    assert.ok((await findOrder(code)).model3d.doneAt);
  } finally {
    spy.mock.restore();
    undo();
    service.close();
  }
});

test('un error inesperado en la revisión del 3D no queda sin atrapar (botaría el servidor)', async () => {
  const undo = onlyOrderWaitingModel('F-0000E002', 'http://127.0.0.1:9');
  // JSON válido que no es un objeto: readOrders lanza al leer el estado de la reserva.
  fs.writeFileSync(statesFile(), 'null');
  try {
    await checkOrderModels();
  } finally {
    undo();
  }
});

test('si el servicio 3D no responde, los reintentos se espacian (5 y 10 min) y al agotarse sale un solo aviso al taller', async () => {
  const code = 'F-0000E003';
  const undo = onlyOrderWaitingModel(code, 'http://127.0.0.1:9');
  fs.writeFileSync(statesFile(), JSON.stringify({ [code]: { status: 'pagada' } })); // pagada, sin 3D pedido todavía
  const job = async () => (await findOrder(code)).model3d;
  // Corre la falla anterior `minutes` minutos hacia atrás, como si hubiera pasado ese tiempo.
  const backdate = (minutes) => {
    const states = JSON.parse(fs.readFileSync(statesFile(), 'utf8'));
    states[code].model3d.failedAt = new Date(Date.now() - minutes * 60_000).toISOString();
    fs.writeFileSync(statesFile(), JSON.stringify(states));
  };
  try {
    await checkOrderModels();
    assert.equal((await job()).tries, 1);
    await checkOrderModels();
    assert.equal((await job()).tries, 1, 'la revisión siguiente (15 s después) no reintenta');
    backdate(6);
    await checkOrderModels();
    assert.equal((await job()).tries, 2, 'pasados 5 minutos, reintenta');
    backdate(6);
    await checkOrderModels();
    assert.equal((await job()).tries, 2, 'el tercero espera 10 minutos');
    backdate(11);
    await checkOrderModels();
    assert.equal((await findOrder(code)).modelState, 'error');
    assert.equal((await job()).alertedAt, undefined);
    await checkOrderModels();
    const alertedAt = (await job()).alertedAt;
    assert.ok(alertedAt, 'se avisa al taller');
    await checkOrderModels();
    assert.equal((await job()).alertedAt, alertedAt, 'una sola vez, no en cada revisión');
    assert.equal((await job()).tries, 3);
  } finally {
    undo();
  }
});

test('si el taller reintenta el 3D mientras la revisión está en curso, no sale el aviso de la falla vieja', async () => {
  const code = 'F-0000E005';
  const undo = onlyOrderWaitingModel(code, 'http://127.0.0.1:9');
  const failed = { taskId: 't', failedAt: new Date().toISOString(), error: 'falló' };
  fs.writeFileSync(statesFile(), JSON.stringify({ [code]: { model3d: failed } }));
  const readFile = fs.promises.readFile;
  let swapped = false;
  // Apenas la revisión lee la reserva en error, el taller pulsa «Reintentar 3D» y el 3D nuevo queda en camino.
  const spy = mock.method(fs.promises, 'readFile', async (file, ...rest) => {
    const text = await readFile(file, ...rest);
    if (!swapped && String(file) === statesFile()) {
      swapped = true;
      const retried = { taskId: 't2', startedAt: new Date().toISOString(), tries: 1 };
      fs.writeFileSync(statesFile(), JSON.stringify({ [code]: { model3d: retried } }));
    }
    return text;
  });
  try {
    await checkOrderModels();
    assert.ok(swapped);
    const job = (await findOrder(code)).model3d;
    assert.equal(job.taskId, 't2');
    assert.equal(job.alertedAt, undefined, 'el 3D nuevo podrá avisar si falla');
  } finally {
    spy.mock.restore();
    undo();
  }
});

test('pasados 7 días (el servicio ya no tiene la imagen, código 2006), el 3D se pide desde la copia local de la vista previa', async () => {
  const fake = await startFakeTripo({ delayMs: 60_000 });
  const code = 'F-0000E004';
  const undo = onlyOrderWaitingModel(code, fake.apiBase);
  const copy = path.join(dir, 'pedidos', code + '-vista.png');
  try {
    fs.writeFileSync(
      statesFile(),
      JSON.stringify({ [code]: { model3d: { failedAt: new Date().toISOString(), tries: 3 } } })
    );
    // Sin copia local no hay de dónde pedirlo: sigue en falla.
    await retryOrderModel(code, 'i');
    assert.match((await findOrder(code)).model3d.error, /código 2006/);
    fs.copyFileSync(new URL('../assets/images/vista-previa-muestra.png', import.meta.url), copy);
    await retryOrderModel(code, 'i');
    const job = (await findOrder(code)).model3d;
    assert.ok(job.taskId && !job.failedAt, 'el 3D quedó en camino');
    assert.equal(fake.tasks.get(job.taskId).type, 'image_to_model');
  } finally {
    fs.rmSync(copy, { force: true });
    undo();
    await fake.close();
  }
});

test('con estados.json dañado no se borra ninguna reserva de Webpay (todas parecerían sin pagar)', async () => {
  const undo = onlyOrderWaitingModel('F-0000C001', 'http://127.0.0.1:9');
  const old = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
  const file = path.join(dir, 'pedidos', 'pedidos.jsonl');
  const photo = path.join(dir, 'pedidos', 'F-0000C001-foto-1.jpg');
  fs.writeFileSync(file, JSON.stringify({ code: 'F-0000C001', createdAt: old, price: 1, payment: 'webpay' }) + '\n');
  fs.writeFileSync(photo, 'foto');
  try {
    fs.writeFileSync(statesFile(), '{"F-0000C001":{"paidAt":"' + old + '" "status":"fabricacion"}}');
    await assert.rejects(purgeUnpaidOrders(), /No se pudo leer/);
    assert.match(fs.readFileSync(file, 'utf8'), /F-0000C001/);
    assert.ok(fs.existsSync(photo));
  } finally {
    undo();
    fs.rmSync(photo, { force: true });
  }
});

test('si el borrado anual se corta al reescribir las reservas, la pasada siguiente termina y no quedan fotos', async () => {
  const code = await newOrder('anual-cortado');
  await saveOrderState(code, 'enviada');
  const states = readStates();
  states[code].updatedAt = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString();
  fs.writeFileSync(statesFile(), JSON.stringify(states));
  const writeFile = fs.promises.writeFile;
  const spy = mock.method(fs.promises, 'writeFile', async (file, ...rest) => {
    if (String(file).includes('pedidos.jsonl')) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    return writeFile(file, ...rest);
  });
  try {
    await assert.rejects(purgeOldOrderData(), /ENOSPC/);
  } finally {
    spy.mock.restore();
  }
  assert.deepEqual(
    (await purgeOldOrderData()).map((item) => item.code),
    [code]
  );
  assert.equal((await findOrder(code)).name, '');
  assert.deepEqual(
    fs.readdirSync(path.join(dir, 'pedidos')).filter((file) => file.startsWith(code)),
    []
  );
});

test('si el servicio ya no conoce la tarea del 3D (404), la reserva queda fallada y se puede reintentar', async () => {
  const code = 'F-0000C002';
  const fake = await startFakeTripo({ delayMs: 60_000 });
  const undo = onlyOrderWaitingModel(code, fake.apiBase); // espera la tarea "t", que el simulador no tiene
  try {
    await checkOrderModels();
    assert.equal((await findOrder(code)).modelState, 'error');
  } finally {
    undo();
    await fake.close();
  }
});

test('con el disco lleno no se pide el 3D: sin poder anotarlo, cada revisión lo pediría y pagaría de nuevo', async () => {
  const code = 'F-0000E009';
  const fake = await startFakeTripo({ delayMs: 60_000 });
  const undo = onlyOrderWaitingModel(code, fake.apiBase);
  fake.tasks.set('i', { started: 0, type: 'image_to_image' });
  fs.writeFileSync(statesFile(), JSON.stringify({ [code]: { status: 'pagada' } }));
  const models = () => [...fake.tasks.values()].filter((task) => task.type === 'image_to_model').length;
  const writeFile = fs.promises.writeFile;
  const spy = mock.method(fs.promises, 'writeFile', async (file, ...rest) => {
    if (!String(file).includes('estados.json')) return writeFile(file, ...rest);
    throw Object.assign(new Error('ENOSPC: no queda espacio'), { code: 'ENOSPC' });
  });
  try {
    await startOrderModel(code, 'i');
    await startOrderModel(code, 'i');
    assert.ok(spy.mock.callCount() > 0);
    assert.equal(models(), 0);
    spy.mock.restore();
    await startOrderModel(code, 'i');
    assert.equal(models(), 1);
  } finally {
    spy.mock.restore();
    undo();
    await fake.close();
  }
});

test('el 3D no se pide para una reserva de Webpay cancelada o con el pago por revisar, ni dos veces para una pagada', async () => {
  const fake = await startFakeTripo({ delayMs: 60_000 });
  const undo = onlyOrderWaitingModel('F-0000C003', fake.apiBase);
  const at = new Date().toISOString();
  const states = {
    'F-0000C003': { status: 'cancelada', paidAt: at },
    'F-0000C004': { paymentReview: at },
    'F-0000C005': { status: 'pagada', paidAt: at }
  };
  fake.tasks.set('i', { started: 0, type: 'image_to_image' });
  const models = () => [...fake.tasks.values()].filter((task) => task.type === 'image_to_model').length;
  fs.writeFileSync(
    path.join(dir, 'pedidos', 'pedidos.jsonl'),
    Object.keys(states)
      .map((code) => JSON.stringify({ code, createdAt: at, payment: 'webpay', imageTaskId: 'i' }) + '\n')
      .join('')
  );
  fs.writeFileSync(statesFile(), JSON.stringify(states));
  try {
    await checkOrderModels();
    assert.equal(models(), 1);
    assert.equal((await findOrder('F-0000C005')).modelState, 'generando');
    // Otra revisión que leyó la reserva antes de que se guardara el pedido no lo repite.
    await startOrderModel('F-0000C005', 'i');
    assert.equal(models(), 1);
    assert.ok((await findOrder('F-0000C004')).paymentReview, 'el panel sabe que hay un pago por revisar');
  } finally {
    undo();
    await fake.close();
  }
});

test('un pago de Webpay abierto: no se reutiliza vencido, hay un tope por hora y, si venció sin volver al sitio, suelta la figura', async () => {
  const fake = await startFakeWebpay();
  Object.assign(process.env, webpayEnv(fake));
  tasks.set('pago', { ...tasks.get('tarea'), orderCode: undefined });
  const reserve = (size = 'S') =>
    new Promise((resolve) => {
      const request = Readable.from([
        Buffer.from(JSON.stringify({ ...valid, taskId: 'pago', size, payment: 'webpay' }))
      ]);
      request.headers = { host: '127.0.0.1:9' };
      const response = {
        writeHead: (status) => (response.status = status),
        end: (text) => resolve({ status: response.status, ...JSON.parse(text) })
      };
      handleOrder(request, response);
    });
  try {
    const first = await reserve();
    assert.equal((await reserve()).token, first.token, 'recién abierto se reutiliza');
    // Vuelve de pagar y Transbank todavía no lo resuelve: no se dice que no hubo cobro ni se suelta la figura.
    const back = await new Promise((resolve) =>
      handleWebpayReturn(
        { url: '/api/webpay/return?token_ws=' + first.token, method: 'GET', headers: {}, socket: {} },
        { writeHead: (status, headers) => resolve(headers.location), end() {} }
      )
    );
    assert.equal(back, '/crear.html?pago=error');
    assert.equal(tasks.get('pago').pending.token, first.token);
    tasks.get('pago').pending.at -= 5 * 60_000;
    const second = await reserve();
    assert.notEqual(second.token, first.token, 'el formulario ya venció: se abre otro');
    await confirmRecentPayments();
    assert.ok(tasks.get('pago').pending, 'todavía puede estar pagando');
    // Volvió atrás sin anular y Transbank lo sigue dando por iniciado: pasado el plazo del formulario, se suelta.
    await confirmRecentPayments(Date.now() + 11.5 * 60_000);
    assert.equal(tasks.get('pago').pending, null);
    fake.payments.get((await reserve()).token).state = 'anulada';
    await confirmRecentPayments();
    assert.equal(tasks.get('pago').pending, null);
    for (const size of ['M', 'L']) assert.equal((await reserve(size)).status, 201);
    assert.equal((await reserve('S')).status, 429, 'el sexto de la hora');
  } finally {
    process.env.WEBPAY_COMMERCE_CODE = ' ';
    tasks.delete('pago');
    await fake.close();
  }
});
