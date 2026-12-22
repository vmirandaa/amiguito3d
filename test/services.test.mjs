// "Estado de los servicios" del panel contra los simuladores: nunca llama a Tripo, a Transbank ni a un correo real.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { freePort, listen } from '../tools/ports.mjs';
import { startFakeTripo } from '../tools/fake-tripo.mjs';
import { startFakeWebpay, webpayEnv } from '../tools/fake-webpay.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-servicios-'));
// Todo definido antes de importar lib/: el .env local puede tener las claves reales y no pisa lo ya definido.
const blank = { TRIPO_API_KEY: ' ', SMTP_HOST: ' ', WEBPAY_COMMERCE_CODE: ' ' };
Object.assign(process.env, blank, { ORDERS_DIR: dir, PORT: '0' });
const { servicesStatus } = await import('../lib/services.mjs');
const { verifyMail } = await import('../mailer.mjs');
// Correo mínimo: acepta el ingreso, o lo rechaza con mailAccepts = false. Anota si alguien intenta enviar.
let mailAccepts = true;
let mailsSent = 0;
const smtp = net.createServer((socket) => {
  socket.on('error', () => {});
  socket.write('220 falso\r\n');
  socket.on('data', (chunk) => {
    const line = chunk.toString();
    if (/^EHLO/i.test(line)) socket.write('250-falso\r\n250 AUTH PLAIN\r\n');
    else if (/^AUTH/i.test(line)) socket.write(mailAccepts ? '235 ok\r\n' : '535 no\r\n');
    else if (/^QUIT/i.test(line)) socket.end('221 chao\r\n');
    else {
      if (/^MAIL/i.test(line)) mailsSent += 1;
      socket.write('250 ok\r\n');
    }
  });
});
const smtpPort = await listen(smtp, 0);
const smtpEnv = { SMTP_HOST: '127.0.0.1', SMTP_USER: 'yo@prueba.test', SMTP_PASS: 'secreto-correo' };
const tripo = await startFakeTripo();
const webpay = await startFakeWebpay();
after(async () => {
  await tripo.close();
  await webpay.close();
  smtp.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

let clock = 0;
// Cada llamada salta el minuto en que se reutiliza la revisión anterior.
const check = async () =>
  Object.fromEntries((await servicesStatus((clock += 200_000))).map((service) => [service.id, service]));

test('sin configurar no es un error, y el disco se prueba igual', async () => {
  const status = await check();
  assert.deepEqual(
    Object.values(status).map((service) => service.state),
    ['off', 'off', 'off', 'ok']
  );
});

test('conectados: normal, con el saldo de Tripo y el último pago de Webpay, sin crear ni enviar nada', async () => {
  const codes = ['F-0000A001', 'F-0000B002'];
  const dates = ['2026-12-18T10:05:00.000Z', '2026-12-20T10:05:00.000Z'];
  const orders = codes.map((code) => ({ code, createdAt: dates[0], payment: 'webpay', email: 'a@b.test' }));
  fs.writeFileSync(path.join(dir, 'pedidos.jsonl'), orders.map((order) => JSON.stringify(order) + '\n').join(''));
  const states = codes.map((code, i) => {
    const history = [
      { status: 'pagada', at: dates[i] },
      { status: 'enviada', at: '2026-12-21T10:00:00.000Z' }
    ];
    return [code, { status: 'enviada', paidAt: dates[i], history }];
  });
  fs.writeFileSync(path.join(dir, 'estados.json'), JSON.stringify(Object.fromEntries(states)));
  Object.assign(process.env, { TRIPO_API_KEY: 'simulada', TRIPO_API_BASE: tripo.apiBase }, webpayEnv(webpay));
  Object.assign(process.env, smtpEnv, { SMTP_PORT: String(smtpPort) });
  const status = await check();
  for (const service of Object.values(status)) assert.equal(service.state, 'ok', service.id + ': ' + service.detail);
  assert.match(status.tripo.detail, /1\.?000 créditos/);
  assert.equal(status.webpay.lastPaymentAt, dates[1]);
  assert.equal(tripo.tasks.size, 0);
  assert.equal(webpay.payments.size, 0);
  assert.equal(mailsSent, 0);
  mailAccepts = false;
  assert.match((await check()).mail.detail, /rechazó el usuario o la clave/);
});

test('con fallas: dice el motivo y desde cuándo, sin mostrar claves; al volver, se limpia', async () => {
  tripo.forceKey = 'sin-creditos';
  process.env.WEBPAY_API_KEY = 'llave-equivocada';
  Object.assign(process.env, smtpEnv, { SMTP_PORT: String(await freePort()) });
  const status = await check();
  assert.match(status.tripo.detail, /No alcanza/);
  assert.match(status.webpay.detail, /rechazó las claves/);
  assert.match(status.mail.detail, /comunicación/);
  for (const id of ['tripo', 'webpay', 'mail']) assert.equal(status[id].state, 'error');
  assert.doesNotMatch(JSON.stringify(status), /secreto-correo|llave-equivocada/);
  assert.equal((await check()).tripo.since, status.tripo.since);

  tripo.forceKey = 'clave-mala';
  assert.match((await check()).tripo.detail, /rechazó la clave/);
  tripo.forceKey = '';
  const back = await check();
  assert.equal(back.tripo.state, 'ok');
  assert.equal(back.tripo.since, undefined);
});

test('dentro del mismo minuto se reutiliza la revisión', async () => {
  const now = (clock += 120_000);
  const first = servicesStatus(now);
  assert.equal(servicesStatus(now + 30_000), first);
  const later = servicesStatus(now + 61_000);
  assert.notEqual(later, first);
  await Promise.all([first, later]); // que terminen antes de apagar los simuladores
});

test('verifyMail nunca lanza, y un error sin mensaje sigue siendo error', async () => {
  const verifyWith = (verify) => verifyMail({ config: {}, transport: { verify } });
  assert.deepEqual(await verifyWith(async () => true), { ok: true });
  const silent = Object.assign(new AggregateError([], ''), { code: 'ESOCKET' });
  assert.deepEqual(await verifyWith(() => Promise.reject(silent)), { ok: false, code: 'ESOCKET', error: 'ESOCKET' });
});

test('otras respuestas: 503 de Tripo se informa al tiro, un 404 que no es de Webpay es falla, y el disco', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const other = http.createServer((request, response) => {
    if (request.url === '/v3/cuelga/account/balance') return; // nunca responde
    response.writeHead(request.url.startsWith('/v3/') ? 503 : 404, { 'content-type': 'application/json' });
    response.end('{"error_message":"Resource not found"}');
  });
  const url = 'http://127.0.0.1:' + (await listen(other, 0));
  t.after(() => other.closeAllConnections());
  t.after(() => other.close());
  Object.assign(process.env, webpayEnv(webpay), { TRIPO_API_BASE: url + '/v3', WEBPAY_API_BASE: url, SMTP_PASS: ' ' });
  // La carpeta de reservas pasa a ser un archivo: no se puede escribir en ella.
  fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(dir, '');
  const start = Date.now();
  const status = await check();
  assert.ok(Date.now() - start < 4000, 'no espera los reintentos');
  assert.match(status.tripo.detail, /comunicación/);
  assert.match(status.webpay.detail, /comunicación/);
  assert.match(status.disk.detail, /No se pueden guardar/);

  // Sin respuesta: a los 15 s se da por fallado, y el motivo nuevo llega a la consola.
  process.env.TRIPO_API_BASE = url + '/v3/cuelga';
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waiting = check();
  t.mock.timers.tick(15_000);
  assert.match((await waiting).tripo.detail, /No respondió en 15 segundos/);
  assert.ok(errors.mock.calls.some((call) => /tripo.*No respondió/.test(call.arguments[0])));
});
