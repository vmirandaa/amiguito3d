// Pago con Flow contra el Flow simulado (tools/fake-flow.mjs) y el servidor real: la reserva queda oculta hasta que
// Flow confirma el pago; pagada aparece como "pagada"; rechazada nunca aparece. Se corre con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startFakeTripo, siteEnv } from '../tools/fake-tripo.mjs';
import { startFakeFlow, flowEnv } from '../tools/fake-flow.mjs';
import { flowSignature, flowSetup } from '../lib/flow.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ordersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-flow-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

test('firma de Flow: parámetros ordenados, "nombrevalor" pegados, HMAC-SHA256 en hex, sin "s"', () => {
  const params = { currency: 'CLP', apiKey: 'clave', amount: 5000, s: 'se-ignora' };
  const expected = createHmac('sha256', 'secreto').update('amount5000apiKeyclavecurrencyCLP').digest('hex');
  assert.equal(flowSignature(params, 'secreto'), expected);
});

test('cobrar de verdad exige SITE_URL con https; el sandbox y el simulador no', () => {
  const keys = { FLOW_API_KEY: 'k', FLOW_SECRET_KEY: 's' };
  assert.equal(flowSetup({}), null);
  assert.match(flowSetup(keys).off, /SITE_URL/);
  assert.match(flowSetup({ ...keys, SITE_URL: 'http://amiguito3d.cl' }).off, /https/);
  assert.equal(flowSetup({ ...keys, SITE_URL: 'https://amiguito3d.cl/' }).siteUrl, 'https://amiguito3d.cl');
  assert.equal(flowSetup({ ...keys, FLOW_API_BASE: 'https://sandbox.flow.cl/api' }).off, undefined);
});

let tripo;
let flow;
let site;
after(async () => {
  if (site && site.exitCode === null && site.signalCode === null) {
    const exited = new Promise((resolve) => site.once('exit', resolve));
    site.kill();
    await exited;
  }
  if (tripo?.server.listening) await tripo.close();
  if (flow?.server.listening) await flow.close();
  fs.rmSync(ordersDir, { recursive: true, force: true });
});

test(
  'pago al reservar: oculta hasta pagar, pagada al confirmar, rechazada nunca aparece',
  { timeout: 60_000 },
  async () => {
    tripo = await startFakeTripo({ delayMs: 300 });
    flow = await startFakeFlow();
    const port = await freePort();
    const env = siteEnv(tripo, {
      ...flowEnv(flow),
      PORT: String(port),
      HOST: '127.0.0.1',
      ORDERS_DIR: ordersDir,
      SMTP_HOST: ' ',
      SMTP_USER: ' ',
      SITE_URL: ' ',
      TRUST_PROXY: ' ',
      COOKIE_SECURE: ' ',
      PREVIEW_LIMIT_PER_HOUR: '0',
      PREVIEW_LIMIT_PER_DAY: '0',
      PREVIEW_DAILY_BUDGET: '0',
      BANK_NAME: ' '
    });
    site = spawn(process.execPath, ['server.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    site.stdout.on('data', (chunk) => (log += chunk));
    site.stderr.on('data', (chunk) => (log += chunk));
    for (let i = 0; i < 50 && !log.includes('AMIGUITO 3D disponible'); i += 1) await sleep(100);
    assert.match(log, /AMIGUITO 3D disponible/, 'el servidor no arrancó:\n' + log);
    const base = 'http://127.0.0.1:' + port;
    const json = (url, body) =>
      fetch(base + url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });

    // Dos vistas previas listas (una para pagar, otra para rechazar).
    const photo = fs.readFileSync(path.join(root, 'assets', 'images', 'corgi-photo.jpg'));
    const passes = [];
    for (let i = 0; i < 2; i += 1) passes.push((await (await fetch(base + '/api/pass')).json()).pass);
    await sleep(4300);
    const previews = [];
    for (const pass of passes) {
      const form = new FormData();
      form.append('images', new Blob([photo], { type: 'image/jpeg' }), 'corgi.jpg');
      form.append('image_label', 'Front');
      form.append('species', 'perro');
      form.append('tail', 'visible');
      const { id } = await (
        await fetch(base + '/api/generate', { method: 'POST', headers: { 'x-amiguito-pass': pass }, body: form })
      ).json();
      for (let i = 0; i < 100; i += 1) {
        if ((await (await fetch(base + '/api/status/' + id)).json()).status === 'done') break;
        await sleep(100);
      }
      previews.push(id);
    }
    const order = (taskId) => ({
      taskId,
      size: 'S',
      finish: 'blanco',
      name: 'Ana',
      email: 'ana@example.test',
      region: 'Valparaíso',
      commune: 'Viña del Mar',
      address: 'Calle Falsa 123',
      phone: '+56 9 1234 5678',
      payment: 'flow'
    });
    const track = async (code) => json('/api/tracking', { code, email: 'ana@example.test' });

    // Reservar con Flow: llega la dirección de pago y la reserva todavía no existe para el cliente.
    const reserved = await (await json('/api/order', order(previews[0]))).json();
    assert.match(reserved.code, /^F-[0-9A-F]{8}$/);
    assert.match(reserved.payUrl, /\/pagar\?token=/);
    assert.equal((await track(reserved.code)).status, 404, 'por pagar: oculta');
    const token = new URL(reserved.payUrl).searchParams.get('token');
    assert.equal(flow.payments.get(token).amount, 17_990, 'Flow cobra el precio calculado en el servidor');
    assert.match(await (await fetch(reserved.payUrl)).text(), /Flow simulado/);
    // Volver atrás y reservar otra vez con la misma figura reutiliza el pago abierto: no hay un segundo cobro.
    assert.deepEqual(await (await json('/api/order', order(previews[0]))).json(), reserved);
    assert.equal(flow.payments.size, 1);

    // Pagar: Flow avisa al sitio y el cliente vuelve al creador con "pago=ok".
    const paid = await fetch(flow.url + '/pagar', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token, accion: 'pagar' })
    });
    assert.match(await paid.text(), /\/api\/flow\/return/);
    const back = await fetch(base + '/api/flow/return', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      redirect: 'manual'
    });
    assert.equal(back.status, 303);
    assert.equal(back.headers.get('location'), '/crear.html?pago=ok&codigo=' + reserved.code);
    const tracked = await (await track(reserved.code)).json();
    assert.equal(tracked.status, 'pagada');
    assert.equal(tracked.history.length, 1, 'el aviso repetido (confirmación y regreso) la marca una sola vez');
    // El 3D se pide recién pagada, una sola vez aunque Flow avise dos veces.
    const models = () => [...tripo.tasks.values()].filter((task) => task.type === 'image_to_model').length;
    // El servidor lo pide en segundo plano (no hace esperar al cliente): con el equipo ocupado llega unos ms después.
    for (let i = 0; i < 50 && models() === 0; i += 1) await sleep(100);
    assert.equal(models(), 1, 'pagada: se pidió su 3D');
    // La misma vista previa ya pagada no crea otro cobro.
    assert.deepEqual(await (await json('/api/order', order(previews[0]))).json(), { code: reserved.code, paid: true });

    // Rechazado: vuelve con "pago=fallido" y la reserva nunca aparece.
    const second = await (await json('/api/order', order(previews[1]))).json();
    const token2 = new URL(second.payUrl).searchParams.get('token');
    await fetch(flow.url + '/pagar', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: token2, accion: 'rechazar' })
    });
    const back2 = await fetch(base + '/api/flow/return', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: token2 }),
      redirect: 'manual'
    });
    assert.equal(back2.headers.get('location'), '/crear.html?pago=fallido');
    assert.equal((await track(second.code)).status, 404);
    assert.equal(models(), 1, 'un pago rechazado no gasta un 3D');
    // Tras el rechazo la figura deja de estar "en pago": puede elegir otra de sus vistas previas.
    assert.equal((await json('/api/choose/' + previews[1], { index: 0 })).status, 200);
    // Después de un rechazo, reintentar abre un pago nuevo (el anterior ya no sirve).
    const retry = await (await json('/api/order', order(previews[1]))).json();
    assert.notEqual(retry.payUrl, second.payUrl);
    // Si un proxy convierte el regreso en GET, el token llega en la dirección y funciona igual.
    const token3 = new URL(retry.payUrl).searchParams.get('token');
    await fetch(flow.url + '/pagar', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: token3, accion: 'pagar' })
    });
    const back3 = await fetch(base + '/api/flow/return?token=' + token3, { redirect: 'manual' });
    assert.equal(back3.headers.get('location'), '/crear.html?pago=ok&codigo=' + retry.code);

    // Un token que Flow no conoce no confirma nada.
    const bogus = await fetch(base + '/api/flow/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: 'NO-EXISTE' })
    });
    assert.notEqual(bogus.status, 200);
  }
);
