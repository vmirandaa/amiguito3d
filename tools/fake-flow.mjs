// Simulador de Flow para probar el pago sin cuenta ni cobros. Imita lo que usa lib/flow.mjs:
// POST /api/payment/create y GET /api/payment/getStatus (con la firma "s" revisada), más una página /pagar con
// tres botones (pagar, rechazar, anular) que avisa al sitio (urlConfirmation) y devuelve al cliente (urlReturn).
// Lo arranca tools/fake-tripo.mjs --site junto al sitio (npm run dev:fake).
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { flowSignature, FLOW_STATUS } from '../lib/flow.mjs';

const API_KEY = 'flow-simulada';
const SECRET_KEY = 'secreto-simulado';

// Las variables para que el sitio use este simulador.
export function flowEnv(fake) {
  return { FLOW_API_KEY: API_KEY, FLOW_SECRET_KEY: SECRET_KEY, FLOW_API_BASE: fake.url + '/api' };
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
// el sitio le pasa en urlReturn, así el celular la puede abrir.
export function startFakeFlow({ port = 0, host = '127.0.0.1', log = () => {} } = {}) {
  const payments = new Map(); // token → pago
  const fake = { payments };
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const html = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  };
  const readForm = (req) =>
    new Promise((resolve) => {
      let text = '';
      req.on('data', (chunk) => (text += chunk));
      req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(text))));
    });
  const signed = (params) => params.apiKey === API_KEY && params.s === flowSignature(params, SECRET_KEY);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/api/payment/create') {
      const params = await readForm(req);
      if (!signed(params)) return json(res, 401, { code: 108, message: 'Firma inválida' });
      if (!params.commerceOrder || !(Number(params.amount) > 0) || !params.urlConfirmation || !params.urlReturn)
        return json(res, 400, { code: 1605, message: 'Faltan datos' });
      const token = randomUUID().replace(/-/g, '').toUpperCase();
      const payment = {
        ...params,
        amount: Number(params.amount),
        token,
        flowOrder: payments.size + 1,
        status: FLOW_STATUS.PENDING
      };
      payments.set(token, payment);
      log('pago creado ' + params.commerceOrder + ' por $' + params.amount);
      const publicHost = new URL(params.urlReturn).hostname;
      return json(res, 200, {
        url: 'http://' + publicHost + ':' + fake.port + '/pagar',
        token,
        flowOrder: payment.flowOrder
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/payment/getStatus') {
      const params = Object.fromEntries(url.searchParams);
      if (!signed(params)) return json(res, 401, { code: 108, message: 'Firma inválida' });
      const payment = payments.get(params.token);
      if (!payment) return json(res, 400, { code: 105, message: 'Token inválido' });
      return json(res, 200, {
        flowOrder: payment.flowOrder,
        commerceOrder: payment.commerceOrder,
        status: payment.status,
        subject: payment.subject,
        currency: 'CLP',
        amount: payment.amount,
        payer: payment.email
      });
    }
    if (req.method === 'GET' && url.pathname === '/pagar') {
      const payment = payments.get(url.searchParams.get('token'));
      if (!payment) return html(res, 404, page('Pago no encontrado', '<p>Este pago no existe.</p>'));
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
          'Flow simulado',
          '<h1 style="font-size:22px">Flow simulado</h1><p>Esto reemplaza a Flow en las pruebas: no se cobra nada.</p>' +
            '<p><strong>' +
            escape(payment.subject) +
            '</strong><br>Total: $' +
            payment.amount.toLocaleString('es-CL') +
            '</p>' +
            '<form method="post" action="/pagar"><input type="hidden" name="token" value="' +
            escape(payment.token) +
            '">' +
            button('pagar', 'Pagar') +
            button('rechazar', 'Simular tarjeta rechazada') +
            button('anular', 'Cancelar el pago') +
            '</form>'
        )
      );
    }
    if (req.method === 'POST' && url.pathname === '/pagar') {
      const form = await readForm(req);
      const payment = payments.get(form.token);
      if (!payment) return html(res, 404, page('Pago no encontrado', '<p>Este pago no existe.</p>'));
      payment.status =
        form.accion === 'pagar'
          ? FLOW_STATUS.PAID
          : form.accion === 'rechazar'
            ? FLOW_STATUS.REJECTED
            : FLOW_STATUS.CANCELLED;
      log('pago ' + payment.commerceOrder + ': ' + form.accion);
      // Como Flow: primero el aviso al servidor del sitio, después el cliente vuelve al sitio con un POST.
      try {
        await fetch(payment.urlConfirmation, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: payment.token })
        });
      } catch (error) {
        log('no se pudo avisar al sitio: ' + error.message);
      }
      return html(
        res,
        200,
        page(
          'Volviendo al sitio',
          '<form id="volver" method="post" action="' +
            escape(payment.urlReturn) +
            '"><input type="hidden" name="token" value="' +
            escape(payment.token) +
            '"><p>Volviendo al sitio…</p><button>Volver al sitio</button></form>' +
            '<script>document.getElementById("volver").submit()</script>'
        )
      );
    }
    json(res, 404, { message: 'No existe' });
  });
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      fake.port = server.address().port;
      fake.url = 'http://127.0.0.1:' + fake.port;
      fake.server = server;
      fake.close = () => new Promise((done) => server.close(() => done()));
      resolve(fake);
    });
  });
}
