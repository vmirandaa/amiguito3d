// Prueba de punta a punta por el servidor real (node server.mjs) contra el simulador de Tripo: vista previa,
// reserva, seguimiento y panel. Nunca usa la clave real ni envía correos. Se corre con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startFakeTripo, siteEnv } from '../tools/fake-tripo.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ordersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-e2e-'));
const ADMIN = { user: 'admin-prueba', password: 'clave-prueba-' + Date.now() };

// Un puerto libre: se abre en 0, se lee cuál asignó el sistema y se cierra.
function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}
function portIsClosed(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => (socket.destroy(), resolve(false)));
    socket.once('error', () => resolve(true));
  });
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let fake;
let site;
let sitePort;
async function stopAll() {
  // Terminado por señal, exitCode queda en null: se mira también signalCode.
  if (site && site.exitCode === null && site.signalCode === null) {
    const exited = new Promise((resolve) => site.once('exit', resolve));
    site.kill();
    await exited;
  }
  if (fake?.server.listening) await fake.close();
}
// Por si la prueba falla a mitad de camino: nada queda escuchando.
after(async () => {
  await stopAll();
  fs.rmSync(ordersDir, { recursive: true, force: true });
  // Fotos temporales de la vista previa (lib/config.mjs PHOTO_TMP).
  if (sitePort) fs.rmSync(path.join(os.tmpdir(), 'amiguito-photos-' + sitePort), { recursive: true, force: true });
});

test('flujo completo: vista previa, reserva, seguimiento y panel', { timeout: 60_000 }, async () => {
  fake = await startFakeTripo({ delayMs: 600 });
  sitePort = await freePort();
  // Un espacio deja vacía la variable y evita que .env la llene (lib/config.mjs no pisa las ya definidas).
  const env = siteEnv(fake, {
    PORT: String(sitePort),
    HOST: '127.0.0.1',
    ORDERS_DIR: ordersDir,
    ADMIN_USER: ADMIN.user,
    ADMIN_PASSWORD: ADMIN.password,
    SMTP_HOST: ' ',
    SMTP_USER: ' ',
    TRUST_PROXY: ' ',
    COOKIE_SECURE: ' ',
    PREVIEW_LIMIT_PER_HOUR: '0',
    PREVIEW_LIMIT_PER_DAY: '0',
    PREVIEW_DAILY_BUDGET: '0',
    // Sin datos bancarios: la reserva sin pago en línea, como antes (el .env local puede tenerlos).
    BANK_NAME: ' '
  });
  site = spawn(process.execPath, ['server.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  site.stdout.on('data', (chunk) => (log += chunk));
  site.stderr.on('data', (chunk) => (log += chunk));
  const base = 'http://127.0.0.1:' + sitePort;
  try {
    for (let i = 0; i < 50 && !log.includes('AMIGUITO 3D disponible'); i += 1) await sleep(100);
    assert.match(log, /AMIGUITO 3D disponible/, 'el servidor no arrancó:\n' + log);

    const json = (url, body, headers = {}) =>
      fetch(base + url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body)
      });
    const photo = fs.readFileSync(path.join(root, 'assets', 'images', 'corgi-photo.jpg'));
    const generate = (pass) => {
      const form = new FormData();
      form.append('images', new Blob([photo], { type: 'image/jpeg' }), 'corgi.jpg');
      form.append('image_label', 'Front');
      form.append('species', 'perro');
      form.append('petName', 'Toby');
      form.append('tail', 'visible');
      // Estilo, formato y base van con la vista previa: la reserva usa los de la imagen, no los que mande después.
      form.append('format', 'alcancia');
      form.append('style', 'realista');
      form.append('base', 'base-nombre');
      form.append('baseName', 'Toby');
      return fetch(base + '/api/generate', {
        method: 'POST',
        headers: pass ? { 'x-amiguito-pass': pass } : {},
        body: form
      });
    };

    assert.deepEqual(await (await fetch(base + '/api/health')).json(), { ok: true, ready: true, writable: true });
    // Tres pases: la vista previa que se reserva, una segunda (para el conteo del panel) y el caso sin créditos.
    // No valen en sus primeros 4 segundos.
    const passes = [];
    // Tres más: el segundo "sin créditos", la clave mala y el formulario de contacto.
    for (let i = 0; i < 6; i += 1) passes.push((await (await fetch(base + '/api/pass')).json()).pass);
    const passIssued = Date.now();

    // Casos negativos que no necesitan pase, mientras se cumplen los 4 segundos.
    assert.equal((await generate()).status, 403, 'sin pase');
    assert.equal((await fetch(base + '/api/admin/orders')).status, 401, 'panel sin sesión');
    assert.equal((await json('/api/tracking', { code: 'F-00000000', email: 'x@example.test' })).status, 404);
    await sleep(Math.max(0, 4300 - (Date.now() - passIssued)));

    // Vista previa: 202 → avanza hasta done → la imagen se entrega.
    const started = await generate(passes[0]);
    assert.equal(started.status, 202);
    const { id } = await started.json();
    const seen = new Set();
    let status;
    for (let i = 0; i < 100; i += 1) {
      status = await (await fetch(base + '/api/status/' + id)).json();
      seen.add(status.status);
      if (status.status === 'done' || status.status === 'failed') break;
      await sleep(100);
    }
    assert.equal(status.status, 'done', JSON.stringify(status));
    assert.ok(seen.has('generating'), 'pasó por "generando": ' + [...seen]);
    assert.equal(status.attempts, 1);
    const image = await fetch(base + '/api/image/' + id);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/webp');
    // Otra con la misma foto: cuenta como la segunda de 3.
    const waitDone = async () => {
      for (let i = 0; i < 100; i += 1) {
        status = await (await fetch(base + '/api/status/' + id)).json();
        if (status.status === 'done' || status.status === 'failed') return status;
        await sleep(100);
      }
    };
    const again = await json('/api/again/' + id, {
      format: 'alcancia',
      style: 'realista',
      base: 'base-nombre',
      baseName: 'Toby'
    });
    assert.equal(again.status, 202);
    const second = await waitDone();
    assert.equal(second.attempts, 2);
    assert.equal(second.images.length, 2);
    assert.equal(second.chosen, 1);
    // Elegir la primera: queda como la que se reserva, y su imagen sigue disponible por número.
    const chose = await json('/api/choose/' + id, { index: 0 });
    assert.deepEqual(await chose.json(), { chosen: 0, options: second.images[0] });
    assert.equal((await json('/api/choose/' + id, { index: 9 })).status, 400);
    assert.equal((await fetch(base + '/api/image/' + id + '?n=1')).status, 200);
    assert.equal((await (await fetch(base + '/api/status/' + id)).json()).chosen, 0);
    assert.equal((await generate(passes[2])).status, 202, 'segunda vista previa');

    // Reserva: cantidad 11 se rechaza; la válida da un código.
    const order = {
      taskId: id,
      size: 'M',
      finish: 'pintada',
      format: 'alcancia',
      style: 'realista',
      base: 'base-nombre',
      baseName: 'Toby',
      quantity: 2,
      name: 'Cliente Prueba',
      email: 'cliente@example.test',
      region: 'Valparaíso',
      commune: 'Viña del Mar',
      address: 'Calle Falsa 123',
      phone: '+56 9 1234 5678',
      gift: true,
      giftTo: 'Abuela Rosa',
      giftMessage: 'Con cariño'
    };
    assert.equal((await json('/api/order', { ...order, quantity: 11 })).status, 400, 'cantidad 11');
    const reserved = await json('/api/order', order);
    assert.equal(reserved.status, 201);
    const { code } = await reserved.json();
    assert.match(code, /^F-[0-9A-F]{8}$/);

    // Seguimiento: talla, extras y precio calculados en el servidor. (22.990 + 14.990 + 7.990 + 5.990) × 2.
    const tracking = await json('/api/tracking', { code, email: 'cliente@example.test' });
    assert.equal(tracking.status, 200);
    const tracked = await tracking.json();
    assert.equal(tracked.measure, '10 cm');
    assert.equal(tracked.finish, 'pintada');
    assert.equal(tracked.quantity, 2);
    assert.equal(tracked.price, 103_920);
    assert.equal(tracked.extrasText, 'alcancía · base con nombre «Toby»');
    assert.equal(tracked.status, 'nueva');
    assert.equal((await json('/api/tracking', { code, email: 'otro@example.test' })).status, 404, 'correo equivocado');
    // Ya reservada, no se puede pedir otra vista previa de la misma figura.
    assert.equal((await json('/api/again/' + id, {})).status, 409);

    // El 3D se pide al reservar, desde la imagen elegida, y aparece en el seguimiento cuando está listo.
    assert.equal(tracked.modelState, 'generando');
    let modelState;
    for (let i = 0; i < 60 && modelState !== 'listo'; i += 1) {
      await sleep(200);
      modelState = (await (await json('/api/tracking', { code, email: 'cliente@example.test' })).json()).modelState;
    }
    assert.equal(modelState, 'listo');
    const model = await json('/api/tracking/model', { code, email: 'cliente@example.test' });
    assert.equal(
      Buffer.from(await model.arrayBuffer())
        .subarray(0, 4)
        .toString(),
      'glTF'
    );
    const preview = await json('/api/tracking/preview', { code, email: 'cliente@example.test' });
    assert.equal(preview.headers.get('content-type'), 'image/webp');

    // Panel: ingreso, la reserva aparece, cambio de estado y se refleja en el seguimiento.
    assert.equal((await json('/api/admin/login', { ...ADMIN, password: 'mala' })).status, 401);
    const login = await json('/api/admin/login', ADMIN);
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const board = await (await fetch(base + '/api/admin/orders', { headers: { cookie } })).json();
    assert.ok(
      board.orders.some((item) => item.code === code && item.hasModel && item.hasPreview && item.photos.length === 1)
    );
    const changed = await json('/api/admin/orders/' + code + '/status', { status: 'pagada' }, { cookie });
    assert.equal(changed.status, 200);
    const after = await (await json('/api/tracking', { code, email: 'cliente@example.test' })).json();
    assert.equal(after.status, 'pagada');
    assert.ok(after.statusUpdatedAt);
    assert.deepEqual([after.gift, after.giftTo, after.giftMessage], [true, 'Abuela Rosa', 'Con cariño']);

    // Rutas nuevas del panel: sin sesión 401, reserva inexistente 404, cuerpo enorme rechazado.
    const routes = ['shipping', 'notes'];
    for (const route of routes) {
      assert.equal((await json('/api/admin/orders/' + code + '/' + route, {})).status, 401, route + ' sin sesión');
      const missing = await json('/api/admin/orders/F-00000000/' + route, { notes: 'x', carrier: 'x' }, { cookie });
      assert.equal(missing.status, 404, route + ' inexistente');
      const huge = await json('/api/admin/orders/' + code + '/' + route, { notes: 'x'.repeat(20_000) }, { cookie });
      assert.equal(huge.status, 400, route + ' enorme');
    }
    assert.equal((await json('/api/admin/orders/f-bad/notes', { notes: 'x' }, { cookie })).status, 404, 'código mal');

    // Envío, nota interna e historial: el seguimiento muestra el envío y las fechas, nunca la nota.
    assert.equal((await json('/api/admin/orders/' + code + '/status', { status: 'enviada' }, { cookie })).status, 200);
    const shipping = await json(
      '/api/admin/orders/' + code + '/shipping',
      { carrier: 'Starken', number: 'ST-998877' },
      { cookie }
    );
    assert.equal(shipping.status, 200);
    const note = await json(
      '/api/admin/orders/' + code + '/notes',
      { notes: 'NOTA-INTERNA ' + 'á'.repeat(990) },
      { cookie }
    );
    assert.equal(note.status, 200);
    assert.equal((await note.json()).notes.length, 1000);
    // Repetir el mismo estado no agrega otra entrada al historial.
    await json('/api/admin/orders/' + code + '/status', { status: 'enviada' }, { cookie });
    const trackedRaw = await (await json('/api/tracking', { code, email: 'cliente@example.test' })).text();
    assert.doesNotMatch(trackedRaw, /NOTA-INTERNA|internalNotes/);
    const shipped = JSON.parse(trackedRaw);
    assert.deepEqual(shipped.shipping, { carrier: 'Starken', number: 'ST-998877' });
    assert.deepEqual(
      shipped.history.map((entry) => entry.status),
      ['pagada', 'enviada']
    );
    const panel = await (await fetch(base + '/api/admin/orders', { headers: { cookie } })).json();
    const inPanel = panel.orders.find((item) => item.code === code);
    assert.match(inPanel.internalNotes, /^NOTA-INTERNA/);
    assert.equal(inPanel.giftTo, 'Abuela Rosa');

    // Vistas previas del mes: las tres que empezaron (otra de la misma figura también cuesta), sin IP ni datos
    // personales en el registro.
    assert.equal(panel.previews.month, 3);
    assert.equal(panel.previews.creditsEach, 5);
    const now = new Date();
    const logName =
      'vistas-previas-' + now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '.jsonl';
    const previewLog = fs.readFileSync(path.join(ordersDir, logName), 'utf8').trim().split('\n');
    assert.equal(previewLog.length, 3);
    for (const line of previewLog) assert.deepEqual(Object.keys(JSON.parse(line)).sort(), ['at', 'mode']);

    // Sin créditos en Tripo: 502 con un mensaje para el cliente, sin códigos ni nombres técnicos.
    fake.forceKey = 'sin-creditos';
    const noCredits = await generate(passes[1]);
    fake.forceKey = '';
    assert.equal(noCredits.status, 502);
    const { error } = await noCredits.json();
    assert.equal(error, 'La vista previa no está disponible en este momento. Escríbenos y te ayudamos.');
    assert.doesNotMatch(error, /tripo|2010|credit|crédito/i);
    assert.match(log, /SIN CRÉDITOS/, 'el motivo técnico queda en la consola');

    // Aviso al taller: uno por tipo cada 6 horas. Un segundo "sin créditos" no arma otro; "clave mala" sí arma el suyo.
    // (Sin SMTP, el aviso se anota en la consola en vez de enviarse.)
    fake.forceKey = 'sin-creditos';
    assert.equal((await generate(passes[3])).status, 502);
    fake.forceKey = 'clave-mala';
    const badKey = await generate(passes[4]);
    fake.forceKey = '';
    assert.equal(badKey.status, 502);
    assert.equal((await badKey.json()).error, error);
    await sleep(100);
    assert.equal(log.match(/Aviso al taller \(sin-creditos\)/g)?.length, 1, 'un solo aviso por falta de créditos');
    assert.equal(log.match(/Aviso al taller \(clave-invalida\)/g)?.length, 1, 'un aviso por clave inválida');

    // Contacto: se guarda, el panel lo lista con sesión y sin sesión responde 401.
    const contact = await fetch(base + '/api/contact', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-amiguito-pass': passes[5] },
      body: JSON.stringify({ name: 'Rosa', email: 'rosa@example.test', message: '¿Hacen dos gatos juntos?' })
    });
    assert.equal(contact.status, 201);
    assert.equal((await fetch(base + '/api/admin/contact')).status, 401);
    const inbox = await (await fetch(base + '/api/admin/contact', { headers: { cookie } })).json();
    assert.deepEqual(
      inbox.contacts.map((item) => [item.name, item.email, item.message]),
      [['Rosa', 'rosa@example.test', '¿Hacen dos gatos juntos?']]
    );
  } finally {
    await stopAll();
  }
  assert.ok(await portIsClosed(sitePort), 'el sitio sigue escuchando');
  assert.ok(await portIsClosed(Number(new URL(fake.url).port)), 'el simulador sigue escuchando');
});
