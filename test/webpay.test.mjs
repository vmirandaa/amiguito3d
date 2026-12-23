// Pago con Webpay contra el Webpay simulado (tools/fake-webpay.mjs) y el servidor real: la reserva queda oculta hasta
// que el sitio confirma el pago al volver el cliente; pagada aparece como "pagada"; rechazada, anulada o sin tiempo
// nunca aparece. Se corre con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeTripo, siteEnv } from '../tools/fake-tripo.mjs';
import { startFakeWebpay, webpayEnv } from '../tools/fake-webpay.mjs';
import { webpaySetup, webpayFormOrigin, readWebpayReturn, settleWebpayPayment, PAY_STATUS } from '../lib/webpay.mjs';
import { freePort } from '../tools/ports.mjs';
import { startSite } from '../tools/sitio-prueba.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ordersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-webpay-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('cobrar de verdad exige SITE_URL con https; el ambiente de pruebas y el simulador no', () => {
  const keys = { WEBPAY_COMMERCE_CODE: '597055555532', WEBPAY_API_KEY: 's' };
  assert.equal(webpaySetup({}), null);
  assert.equal(webpaySetup({ WEBPAY_API_KEY: 's' }), null);
  assert.match(webpaySetup(keys).off, /SITE_URL/);
  assert.match(webpaySetup({ ...keys, SITE_URL: 'http://amiguito3d.cl' }).off, /https/);
  assert.equal(webpaySetup({ ...keys, SITE_URL: 'https://amiguito3d.cl/' }).siteUrl, 'https://amiguito3d.cl');
  // El ambiente de prueba de Transbank acepta tarjetas de prueba: olvidado en el sitio publicado, daría por pagadas
  // reservas que nadie pagó. Solo se activa a propósito, con WEBPAY_PRUEBA=true.
  const integration = { ...keys, WEBPAY_API_BASE: 'https://webpay3gint.transbank.cl/' };
  assert.match(webpaySetup(integration).off, /WEBPAY_PRUEBA/);
  assert.match(webpaySetup({ ...integration, SITE_URL: 'https://amiguito3d.cl' }).off, /WEBPAY_PRUEBA/);
  const testing = { ...integration, WEBPAY_PRUEBA: 'true' };
  assert.equal(webpaySetup(testing).apiBase, 'https://webpay3gint.transbank.cl');
  // A dónde puede enviar el navegador el formulario de pago: solo a Transbank; con el simulador local, cualquier http.
  assert.equal(webpayFormOrigin({}), '');
  assert.equal(webpayFormOrigin(testing), 'https://webpay3gint.transbank.cl');
  assert.equal(webpayFormOrigin({ ...keys, WEBPAY_API_BASE: 'http://127.0.0.1:5000' }), 'http:');
});

test('dos confirmaciones del mismo pago a la vez son una sola consulta', async (t) => {
  let puts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    puts += 1;
    await sleep(20);
    return new Response(JSON.stringify({ response_code: 0, status: 'AUTHORIZED', buy_order: 'F-1', amount: 5 }));
  });
  const config = { commerceCode: '1', apiKey: 's', apiBase: 'http://127.0.0.1:9' };
  const [a, b] = await Promise.all([settleWebpayPayment(config, 'x'), settleWebpayPayment(config, 'x')]);
  assert.deepEqual([a.status, b.status, puts], [PAY_STATUS.PAID, PAY_STATUS.PAID, 1]);
  await settleWebpayPayment(config, 'x');
  assert.equal(puts, 2, 'terminada la primera, se vuelve a preguntar');
});

test('si el banco autoriza durante la consulta anterior, quien vuelve de pagar no recibe esa respuesta vieja', async (t) => {
  let authorized = false;
  let busy = 0;
  t.mock.method(globalThis, 'fetch', async (url, { method }) => {
    const paid = method === 'PUT' && authorized; // consultar (GET) dice INITIALIZED hasta que se confirma
    busy += 1;
    assert.equal(busy, 1, 'nunca dos a la vez para el mismo pago');
    await sleep(20);
    busy -= 1;
    const body = { buy_order: 'F-1', amount: 5, status: 'INITIALIZED' };
    if (method === 'PUT' && !paid) return new Response('{"error_message":"Invalid status"}', { status: 422 });
    return new Response(JSON.stringify(paid ? { ...body, status: 'AUTHORIZED', response_code: 0 } : body));
  });
  const config = { commerceCode: '1', apiKey: 's', apiBase: 'http://127.0.0.1:9' };
  const review = settleWebpayPayment(config, 'y');
  authorized = true;
  assert.equal((await settleWebpayPayment(config, 'y')).status, PAY_STATUS.PAID);
  assert.equal((await review).status, PAY_STATUS.PENDING);
});

test('al volver de Webpay solo se confirma si llega token_ws sin TBK_TOKEN', () => {
  const back = (query) => readWebpayReturn(new URLSearchParams(query));
  assert.deepEqual(back('token_ws=abc'), { token: 'abc' });
  // Anuló la compra: llega TBK_TOKEN y no se confirma.
  assert.deepEqual(back('TBK_TOKEN=abc&TBK_ORDEN_COMPRA=F-0000AAAA&TBK_ID_SESION=F-0000AAAA'), { code: 'F-0000AAAA' });
  // Error en el formulario de pago: llegan los dos y tampoco se confirma.
  assert.deepEqual(back('token_ws=abc&TBK_TOKEN=abc&TBK_ORDEN_COMPRA=F-0000AAAA'), { code: 'F-0000AAAA' });
  // Se acabó el tiempo: no llega ningún token.
  assert.deepEqual(back('TBK_ORDEN_COMPRA=F-0000AAAA&TBK_ID_SESION=F-0000AAAA'), { code: 'F-0000AAAA' });
  assert.deepEqual(back(''), { code: '' });
});

let tripo;
let webpay;
let site;
after(async () => {
  await site?.stop();
  if (tripo?.server.listening) await tripo.close();
  if (webpay?.server.listening) await webpay.close();
  fs.rmSync(ordersDir, { recursive: true, force: true });
});

test(
  'pago al reservar: oculta hasta pagar, pagada al confirmar; rechazada, anulada o sin tiempo nunca aparece',
  { timeout: 60_000 },
  async () => {
    tripo = await startFakeTripo({ delayMs: 300 });
    webpay = await startFakeWebpay();
    const port = await freePort();
    const env = siteEnv(tripo, {
      ...webpayEnv(webpay),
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
    site = await startSite(env);
    const base = 'http://127.0.0.1:' + port;
    const json = (url, body) =>
      fetch(base + url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });

    // Dos vistas previas listas (una para pagar, otra para los pagos que no resultan).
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
      payment: 'webpay'
    });
    const track = async (code) => json('/api/tracking', { code, email: 'ana@example.test' });

    const form = (fields) => ({
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
      redirect: 'manual'
    });
    // Lo que hace el cliente en la página de Webpay; devuelve a dónde lo manda de vuelta (pagó o lo rechazaron).
    const atWebpay = async (token, accion) =>
      (await fetch(webpay.url + '/pagar', form({ token, accion }))).headers.get('location');
    const comeBack = async (url) => (await fetch(url, { redirect: 'manual' })).headers.get('location');
    const models = () => [...tripo.tasks.values()].filter((task) => task.type === 'image_to_model').length;

    // La política de contenido deja enviar el formulario de pago al simulador.
    const csp = (await fetch(base + '/crear.html')).headers.get('content-security-policy');
    assert.match(csp, /form-action 'self' http:(;|$)/);

    // Un token que Webpay no conoce no confirma nada, y tras 20 desde la misma conexión ya no se consultan. Todo lo que
    // sigue pasa con ese límite lleno: a quien paga de verdad (aquí, con la misma dirección) no le puede afectar.
    const unknown = () => comeBack(base + '/api/webpay/return?token_ws=NO-EXISTE');
    for (let i = 0; i < 20; i += 1) assert.equal(await unknown(), '/crear.html?pago=fallido');
    assert.equal(await unknown(), '/crear.html?pago=error');

    // Reservar con Webpay: llegan la dirección de pago y el token, y la reserva todavía no existe para el cliente.
    const reserved = await (await json('/api/order', order(previews[0]))).json();
    assert.match(reserved.code, /^F-[0-9A-F]{8}$/);
    assert.match(reserved.payUrl, /\/webpayserver\/initTransaction$/);
    assert.match(reserved.token, /^[0-9a-f]{64}$/);
    assert.equal((await track(reserved.code)).status, 404, 'por pagar: oculta');
    const created = webpay.payments.get(reserved.token);
    assert.equal(created.amount, 17_990, 'Webpay cobra el precio calculado en el servidor');
    assert.equal(created.buy_order, reserved.code);
    assert.equal(created.return_url, base + '/api/webpay/return');
    // El navegador llega a la página de pago con un formulario POST que lleva token_ws.
    assert.match(await (await fetch(reserved.payUrl, form({ token_ws: reserved.token }))).text(), /Webpay simulado/);
    // Volver atrás y reservar otra vez con la misma figura reutiliza el pago abierto: no hay un segundo cobro.
    assert.deepEqual(await (await json('/api/order', order(previews[0]))).json(), reserved);
    assert.equal(webpay.payments.size, 1);
    // Pero si cambió algo de la reserva (otro tamaño), el pago abierto ya no sirve: se abre uno por el valor nuevo.
    const changed = await (await json('/api/order', { ...order(previews[0]), size: 'M' })).json();
    assert.notEqual(changed.token, reserved.token);
    assert.equal(webpay.payments.get(changed.token).amount, 22_990);
    const larger = await (await json('/api/order', { ...order(previews[0]), size: 'L' })).json();
    // Paga el primero, que sigue abierto en la otra pestaña: vale, y el segundo queda sin usar.

    // Pagar: el cliente vuelve con token_ws, el sitio confirma el pago y lo manda al creador con "pago=ok".
    const returnUrl = await atWebpay(reserved.token, 'pagar');
    assert.equal(returnUrl, base + '/api/webpay/return?token_ws=' + reserved.token);
    assert.equal(created.state, 'autorizada', 'sin confirmar todavía: Transbank no avisa al servidor');
    assert.equal((await track(reserved.code)).status, 404, 'pagó en el banco, pero aún no vuelve: sigue oculta');
    assert.equal(await comeBack(returnUrl), '/crear.html?pago=ok&codigo=' + reserved.code);
    assert.equal(created.state, 'confirmada');
    // Recargar la página de regreso no la da por perdida ni la marca dos veces.
    assert.equal(await comeBack(returnUrl), '/crear.html?pago=ok&codigo=' + reserved.code);
    const tracked = await (await track(reserved.code)).json();
    assert.equal(tracked.status, 'pagada');
    assert.equal(tracked.history.length, 1, 'volver dos veces la marca una sola vez');
    // El 3D se pide recién pagada, una sola vez.
    // El servidor lo pide en segundo plano (no hace esperar al cliente): con el equipo ocupado llega unos ms después.
    for (let i = 0; i < 50 && models() === 0; i += 1) await sleep(100);
    assert.equal(models(), 1, 'pagada: se pidió su 3D');
    // La misma vista previa ya pagada no crea otro cobro.
    assert.deepEqual(await (await json('/api/order', order(previews[0]))).json(), { code: reserved.code, paid: true });

    // Rechazado por el banco: vuelve con token_ws, la confirmación dice que no y la reserva nunca aparece.
    const second = await (await json('/api/order', order(previews[1]))).json();
    assert.equal(await comeBack(await atWebpay(second.token, 'rechazar')), '/crear.html?pago=fallido');
    assert.equal((await track(second.code)).status, 404);
    assert.equal(models(), 1, 'un pago rechazado no gasta un 3D');
    // Tras el rechazo la figura deja de estar "en pago": puede elegir otra de sus vistas previas.
    assert.equal((await json('/api/choose/' + previews[1], { index: 0 })).status, 200);

    // Anuló la compra: vuelve con TBK_TOKEN (sin token_ws) y no se confirma nada. Por GET, o por POST como avisa la
    // documentación de Transbank.
    const third = await (await json('/api/order', order(previews[1]))).json();
    assert.notEqual(third.token, second.token, 'después de un rechazo, reintentar abre un pago nuevo');
    const abortUrl = await atWebpay(third.token, 'anular');
    assert.match(abortUrl, /TBK_TOKEN=/);
    assert.equal(await comeBack(abortUrl), '/crear.html?pago=fallido');
    const aborted = await fetch(
      base + '/api/webpay/return',
      form({ TBK_TOKEN: third.token, TBK_ORDEN_COMPRA: third.code, TBK_ID_SESION: third.code })
    );
    assert.equal(aborted.headers.get('location'), '/crear.html?pago=fallido');
    assert.equal(webpay.payments.get(third.token).state, 'anulada', 'una compra anulada no se confirma');

    // Se le acabó el tiempo en el formulario: vuelve sin ningún token, solo con el código de la reserva.
    const fourth = await (await json('/api/order', order(previews[1]))).json();
    assert.notEqual(fourth.token, third.token);
    assert.equal(
      await comeBack(base + '/api/webpay/return?TBK_ORDEN_COMPRA=' + fourth.code + '&TBK_ID_SESION=' + fourth.code),
      '/crear.html?pago=fallido'
    );
    assert.equal((await track(fourth.code)).status, 404);

    // Pagó, pero cerró el navegador antes de volver al sitio: al reservar de nuevo se confirma ese pago, sin otro cobro.
    const fifth = await (await json('/api/order', order(previews[1]))).json();
    const lateReturn = await atWebpay(fifth.token, 'pagar');
    const payments = webpay.payments.size;
    assert.deepEqual(await (await json('/api/order', order(previews[1]))).json(), { code: fifth.code, paid: true });
    assert.equal(webpay.payments.size, payments);
    assert.equal((await (await track(fifth.code)).json()).status, 'pagada');
    // Y si vuelve al sitio después, ya confirmado, también ve su reserva pagada y no el error del límite.
    assert.equal(await comeBack(lateReturn), '/crear.html?pago=ok&codigo=' + fifth.code);
    assert.equal(await unknown(), '/crear.html?pago=error', 'el límite seguía lleno');

    // Pagó también otro de los formularios de la primera figura: vale como pagada, pero el taller tiene que revisarla.
    const states = () => JSON.parse(fs.readFileSync(path.join(ordersDir, 'estados.json'), 'utf8'));
    assert.equal(await comeBack(await atWebpay(changed.token, 'pagar')), '/crear.html?pago=ok&codigo=' + changed.code);
    assert.ok(states()[changed.code].paymentReview, 'segundo pago por la misma figura');
    assert.equal(states()[reserved.code].paymentReview, undefined);
    // Webpay cobró otro monto: no se confirma, y al cliente no se le dice que quedó pagada.
    const wrong = await atWebpay(larger.token, 'pagar');
    webpay.payments.get(larger.token).amount = 1;
    assert.equal(await comeBack(wrong), '/crear.html?pago=revisar&codigo=' + larger.code);
    assert.equal(states()[larger.code].paidAt, undefined);
  }
);
