// Simulador de Webpay Plus para probar el pago sin cuenta ni cobros. Imita lo que usa lib/webpay.mjs: crear,
// confirmar (PUT) y consultar (GET) una transacción, con las cabeceras Tbk-Api-Key-* revisadas, más la página de pago
// (POST /webpayserver/initTransaction con token_ws) con tres botones: pagar, tarjeta rechazada y anular la compra.
// Devuelve al cliente como Transbank: con token_ws por GET si pagó o lo rechazaron; con TBK_TOKEN por POST si anuló.
// Lo arranca tools/fake-tripo.mjs --site junto al sitio (npm run dev:fake).
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { listen } from './ports.mjs';

const COMMERCE_CODE = '597000000000';
const API_KEY = 'llave-simulada';
const API = '/rswebpaytransaction/api/webpay/v1.2/transactions';

// Las variables para que el sitio use este simulador.
export function webpayEnv(fake) {
  // SITE_URL en blanco: si el .env trae la dirección pública, el cliente volvería a ella y no a este sitio de prueba.
  return { WEBPAY_COMMERCE_CODE: COMMERCE_CODE, WEBPAY_API_KEY: API_KEY, WEBPAY_API_BASE: fake.url, SITE_URL: ' ' };
}

const escape = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const page = (title, body) =>
  '<!DOCTYPE html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>' +
  escape(title) +
  '</title><body style="font:16px system-ui;max-width:420px;margin:40px auto;padding:0 16px">' +
  body +
  '</body></html>';

// host: donde escucha (0.0.0.0 para abrirlo desde el celular). La página de pago usa el mismo nombre de servidor que
// el sitio le pasa en return_url, así el celular la puede abrir.
export function startFakeWebpay({ port = 0, host = '127.0.0.1', log = () => {} } = {}) {
  // token → { buy_order, session_id, amount, return_url, token, state }
  // state: creada → autorizada | rechazada | anulada; "confirmada" cuando el sitio hace commit de una autorizada.
  const payments = new Map();
  const fake = { payments };
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const html = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  };
  const readBody = (req) =>
    new Promise((resolve) => {
      let text = '';
      req.on('data', (chunk) => (text += chunk));
      req.on('end', () => resolve(text));
    });
  const readForm = async (req) => Object.fromEntries(new URLSearchParams(await readBody(req)));
  const authorized = (req) =>
    req.headers['tbk-api-key-id'] === COMMERCE_CODE && req.headers['tbk-api-key-secret'] === API_KEY;
  // Lo que responden confirmar y consultar.
  const detail = (payment, status, responseCode) => ({
    vci: 'TSY',
    amount: payment.amount,
    status,
    buy_order: payment.buy_order,
    session_id: payment.session_id,
    card_detail: { card_number: '6623' },
    transaction_date: payment.date,
    authorization_code: status === 'AUTHORIZED' ? '1213' : '000000',
    payment_type_code: 'VD',
    response_code: responseCode,
    installments_number: 0
  });
  const notFound = (res) => html(res, 404, page('Pago no encontrado', '<p>Este pago no existe.</p>'));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith(API)) {
      if (!authorized(req)) return json(res, 401, { error_message: 'Not Authorized' });
      if (req.method === 'POST' && url.pathname === API) {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { error_message: 'JSON inválido' });
        }
        const valid =
          /^[\w|=&%.,~:/?[+!@()>-]{1,26}$/.test(body?.buy_order || '') &&
          typeof body.session_id === 'string' &&
          body.session_id.length <= 61 &&
          Number.isInteger(body.amount) &&
          body.amount > 0 &&
          typeof body.return_url === 'string' &&
          body.return_url.length <= 256;
        if (!valid) return json(res, 422, { error_message: 'Invalid value for parameter' });
        const token = randomBytes(32).toString('hex');
        payments.set(token, { ...body, token, state: 'creada', date: new Date().toISOString() });
        log('pago creado ' + body.buy_order + ' por $' + body.amount);
        const publicHost = new URL(body.return_url).hostname;
        return json(res, 200, {
          token,
          url: 'http://' + publicHost + ':' + fake.port + '/webpayserver/initTransaction'
        });
      }
      const payment = payments.get(decodeURIComponent(url.pathname.slice(API.length + 1)));
      if (!payment) return json(res, 404, { error_message: 'Transaction not found' });
      // Confirmar: solo una vez, y solo lo que el cliente terminó (pagó o lo rechazó el banco).
      if (req.method === 'PUT') {
        if (payment.state === 'autorizada') {
          payment.state = 'confirmada';
          log('pago ' + payment.buy_order + ': confirmado');
          return json(res, 200, detail(payment, 'AUTHORIZED', 0));
        }
        if (payment.state === 'rechazada') return json(res, 200, detail(payment, 'FAILED', -1));
        return json(res, 422, { error_message: 'Invalid status for transaction' });
      }
      if (req.method === 'GET') {
        // Autorizada en el banco pero sin confirmar: Transbank no documenta qué responde; se asume lo más
        // conservador (sigue INITIALIZED hasta que el sitio la confirma).
        if (payment.state === 'confirmada') return json(res, 200, detail(payment, 'AUTHORIZED', 0));
        if (['creada', 'autorizada'].includes(payment.state)) return json(res, 200, detail(payment, 'INITIALIZED', -1));
        return json(res, 200, detail(payment, 'FAILED', -1));
      }
      return json(res, 405, { error_message: 'Method not allowed' });
    }
    // El formulario de pago: se llega con un POST que trae token_ws.
    if (req.method === 'POST' && url.pathname === '/webpayserver/initTransaction') {
      const payment = payments.get((await readForm(req)).token_ws);
      if (!payment) return notFound(res);
      const button = (action, label) =>
        '<button name="accion" value="' +
        action +
        '" style="display:block;width:100%;margin:8px 0;padding:12px;font-size:16px">' +
        label +
        '</button>';
      return html(
        res,
        200,
        page(
          'Webpay simulado',
          '<h1 style="font-size:22px">Webpay simulado</h1><p>Esto reemplaza a Webpay en las pruebas: no se cobra nada.</p>' +
            '<p><strong>Orden ' +
            escape(payment.buy_order) +
            '</strong><br>Total: $' +
            payment.amount.toLocaleString('es-CL') +
            '</p>' +
            '<form method="post" action="/pagar"><input type="hidden" name="token" value="' +
            escape(payment.token) +
            '">' +
            button('pagar', 'Pagar') +
            button('rechazar', 'Simular tarjeta rechazada') +
            button('anular', 'Anular la compra') +
            '</form>'
        )
      );
    }
    if (req.method === 'POST' && url.pathname === '/pagar') {
      const form = await readForm(req);
      const payment = payments.get(form.token);
      if (!payment) return notFound(res);
      if (payment.state === 'creada')
        payment.state = form.accion === 'pagar' ? 'autorizada' : form.accion === 'rechazar' ? 'rechazada' : 'anulada';
      log('pago ' + payment.buy_order + ': ' + form.accion);
      const back = new URL(payment.return_url);
      // Pagó o lo rechazaron: vuelve por GET con token_ws, y el sitio confirma.
      if (payment.state !== 'anulada') {
        back.searchParams.set('token_ws', payment.token);
        res.writeHead(302, { location: back.href });
        return res.end();
      }
      // Anuló: vuelve con TBK_TOKEN (por POST en el ambiente de pruebas de Transbank), sin token_ws.
      const fields = {
        TBK_TOKEN: payment.token,
        TBK_ORDEN_COMPRA: payment.buy_order,
        TBK_ID_SESION: payment.session_id
      };
      return html(
        res,
        200,
        page(
          'Volviendo al sitio',
          '<form id="volver" method="post" action="' +
            escape(back.href) +
            '">' +
            Object.entries(fields)
              .map(([name, value]) => '<input type="hidden" name="' + name + '" value="' + escape(value) + '">')
              .join('') +
            '<p>Volviendo al sitio…</p><button>Volver al sitio</button></form>' +
            '<script>document.getElementById("volver").submit()</script>'
        )
      );
    }
    json(res, 404, { error_message: 'No existe' });
  });
  return listen(server, port, host).then((chosen) => {
    fake.port = chosen;
    fake.url = 'http://127.0.0.1:' + fake.port;
    fake.server = server;
    fake.close = () => new Promise((done) => server.close(() => done()));
    return fake;
  });
}
