// Servidor de AMIGUITO 3D: npm start. Atiende las páginas del sitio y la API; cada tema está en lib/:
//   config.mjs          .env, carpetas, puerto y servicio 3D
//   previews.mjs        fotos → servicio 3D → modelo
//   orders.mjs          reservas y seguimiento para clientes
//   admin.mjs           ingreso y panel de reservas
//   static.mjs          páginas, estilos e imágenes
import http from 'node:http';
import fs from 'node:fs';
import { HOST, PORT, HOUR, PHOTO_TMP, provider, CONTACT_PHONE, overdueLimits, bankDetails } from './lib/config.mjs';
import { mailConfig, sendOverdueAlert, mailsDone } from './mailer.mjs';
import { ProviderError } from './providers/shared.mjs';
import { sendJson } from './lib/http.mjs';
import { issuePass } from './lib/pass.mjs';
import { handleGenerate, handleStatus, handleImage, handleAgain, handleChoose } from './lib/previews.mjs';
import {
  handleOrder,
  handleTracking,
  handleTrackingModel,
  handleTrackingPreview,
  checkOrderModels,
  purgeOldPhotos,
  purgeOldOrderData,
  purgeUnpaidOrders,
  expireTransfers,
  confirmRecentPayments,
  handleWebpayReturn,
  readOrders
} from './lib/orders.mjs';
import { overdueReason } from './lib/order-rules.mjs';
import { webpaySetup, webpayConfig } from './lib/webpay.mjs';
import { handleAdminLogin, handleAdminLogout, handleAdmin, adminAccounts } from './lib/admin.mjs';
import { serveStatic } from './lib/static.mjs';
import { handleContact, purgeOldContacts } from './lib/contact.mjs';
import { handleHealth } from './lib/health.mjs';
import { turnstileConfig } from './lib/turnstile.mjs';

// Rutas fijas de la API: "MÉTODO /ruta" → función que la atiende.
// Rutas de una vista previa: /api/<acción>/<id>.
const TASK_ROUTES = {
  'GET status': (id, request, response) => handleStatus(id, response),
  'GET image': (id, request, response) =>
    handleImage(id, response, URL.parse(request.url, 'http://x')?.searchParams.get('n') ?? null),
  'POST choose': handleChoose,
  'POST again': handleAgain
};
const ROUTES = {
  'GET /api/pass': (request, response) => sendJson(response, 200, { pass: issuePass() }),
  'GET /api/health': handleHealth,
  // Datos públicos del negocio que las páginas muestran (el número de WhatsApp vive en .env, no en el código).
  // payments: qué formas de pago se ofrecen, para que las páginas digan cómo se paga.
  'GET /api/site': (request, response) =>
    sendJson(response, 200, {
      phone: CONTACT_PHONE,
      turnstile: turnstileConfig()?.siteKey || '',
      payments: { webpay: Boolean(webpayConfig()), transfer: Boolean(bankDetails()) }
    }),
  'POST /api/contact': handleContact,
  'POST /api/generate': handleGenerate,
  'POST /api/order': handleOrder,
  // Webpay: regreso del cliente después de pagar, anular o quedarse sin tiempo. Transbank lo trae por GET o por
  // POST según el caso; aquí se confirma el pago (no hay aviso de servidor a servidor).
  'GET /api/webpay/return': handleWebpayReturn,
  'POST /api/webpay/return': handleWebpayReturn,
  'POST /api/tracking': handleTracking,
  'POST /api/tracking/model': handleTrackingModel,
  'POST /api/tracking/preview': handleTrackingPreview,
  'POST /api/admin/login': handleAdminLogin,
  'POST /api/admin/logout': handleAdminLogout
};

async function route(request, response) {
  // Una dirección como "//x" se lee como otro servidor y no se puede armar: se trata como página que no existe.
  const pathname = URL.parse(request.url, 'http://' + HOST + ':' + PORT)?.pathname ?? '/404';
  // HEAD es un GET sin cuerpo (lo usan los monitores); Node no manda el cuerpo por su cuenta.
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  const fixed = ROUTES[method + ' ' + pathname];
  if (fixed) return await fixed(request, response);
  if (pathname.startsWith('/api/admin/')) return await handleAdmin(request, response, pathname);
  const [, action, id] = pathname.match(/^\/api\/(status|image|choose|again)\/([0-9a-f-]{36})$/i) || [];
  const taskRoute = action && TASK_ROUTES[method + ' ' + action.toLowerCase()];
  if (taskRoute) return await taskRoute(id, request, response);
  if (method !== 'GET') return sendJson(response, 405, { error: 'Método no permitido.' });
  const wantsHtml = String(request.headers.accept || '').includes('text/html') && !pathname.startsWith('/api/');
  return await serveStatic(
    pathname,
    response,
    wantsHtml,
    request.headers['if-modified-since'],
    request.headers['accept-encoding']
  );
}

const server = http.createServer(async (request, response) => {
  try {
    await route(request, response);
  } catch (error) {
    // Al cliente solo le llega un mensaje pensado para él: el del servicio 3D o uno de los nuestros (con status).
    // Lo demás (rutas del disco, errores de Node en inglés) queda en la consola con un texto genérico para el cliente.
    const fromProvider = error instanceof ProviderError;
    console.error((fromProvider ? provider.name + ': ' : 'Error en ' + request.url + ': ') + error.message);
    const status = fromProvider ? (error.status === 429 ? 429 : 502) : error.status || 500;
    const message = fromProvider ? error.userMessage : error.status && error.message;
    if (!response.headersSent)
      sendJson(response, status, { error: message || 'No pudimos procesar la solicitud. Inténtalo de nuevo.' });
    else response.destroy();
  }
});
// Caddy reutiliza conexiones inactivas hasta 2 min: si Node las cerrara antes (5 s por defecto) habría 502 sueltos.
server.keepAliveTimeout = 125_000;
server.headersTimeout = 126_000;
// Sin tope para la solicitud entera: el de Node (5 min) cuenta también la espera de turno de las fotos, y cortaba
// subidas legítimas en cola. La lectura de fotos tiene su propio tope desde que obtiene turno (lib/previews.mjs).
server.requestTimeout = 0;
// systemctl restart manda SIGTERM: se deja terminar lo que está en curso (también los correos), con un tope de 10 s.
process.on('SIGTERM', () => {
  server.close(async () => {
    await mailsDone();
    process.exit(0);
  });
  server.closeIdleConnections();
  // Las ocupadas se cierran cerca de un segundo después de responder, y no a los 125 s.
  server.keepAliveTimeout = 1;
  setTimeout(() => process.exit(0), 10_000).unref();
});
server.listen(PORT, HOST, () => {
  // Fotos temporales de un arranque anterior: sus vistas previas vivían en memoria y ya no existen. Va aquí, ya con el
  // puerto propio: un segundo servidor en el mismo puerto no arranca, y borraba las fotos del que estaba atendiendo.
  fs.rmSync(PHOTO_TMP, { recursive: true, force: true });
  console.log('AMIGUITO 3D disponible en http://' + HOST + ':' + PORT);
  adminAccounts(); // avisa al arrancar si ADMIN_ACCOUNTS está mal escrita
  console.log(
    `Servicio 3D: ${provider.name}` +
      (provider.configured()
        ? ' (configurado).'
        : ` (falta ${provider.keyName} en .env: las vistas previas están desactivadas).`)
  );
  const webpay = webpaySetup();
  console.log(
    !webpay
      ? 'Pago con Webpay desactivado: sin cobro en línea (faltan WEBPAY_COMMERCE_CODE y WEBPAY_API_KEY).'
      : webpay.off
        ? 'Pago con Webpay DESACTIVADO: ' + webpay.off
        : 'Pago con Webpay activado (' + webpay.apiBase + ').'
  );
  if (turnstileConfig()) console.log('Turnstile activado.');
  else if (process.env.TURNSTILE_SITE_KEY?.trim() || process.env.TURNSTILE_SECRET_KEY?.trim())
    console.log('Turnstile DESACTIVADO: faltan TURNSTILE_SITE_KEY o TURNSTILE_SECRET_KEY.');
  console.log(
    mailConfig()
      ? 'Avisos por correo activados.'
      : 'Avisos por correo desactivados: faltan SMTP_HOST, SMTP_USER o SMTP_PASS.'
  );
});

// Transferencias que no llegaron, y fotos y datos que ya cumplieron su plazo: se revisan al arrancar y luego cada hora.
async function runRetention() {
  try {
    const expired = await expireTransfers();
    if (expired.length) console.log('Transferencias que no llegaron, canceladas: ' + expired.join(', ') + '.');
  } catch (error) {
    console.error('Transferencias sin pagar: no se pudo revisar. ' + error.message);
  }
  try {
    const count = await purgeOldContacts();
    if (count) console.log('Borrado anual: se borraron ' + count + ' mensaje(s) de contacto.');
  } catch (error) {
    console.error('Mensajes de contacto: no se pudo revisar el borrado anual. ' + error.message);
  }
  try {
    for (const item of await purgeOldPhotos())
      console.log(
        `Retención de fotos: se borraron ${item.photos} foto(s) de la reserva ${item.code} (${item.status}).`
      );
  } catch (error) {
    console.error('Retención de fotos: no se pudo revisar. ' + error.message);
  }
  try {
    for (const item of await purgeOldOrderData())
      console.log(`Borrado anual: se borraron el modelo y los datos personales de ${item.code} (${item.status}).`);
  } catch (error) {
    console.error('Borrado anual: no se pudo revisar. ' + error.message);
  }
  try {
    const unpaid = await purgeUnpaidOrders();
    if (unpaid.length) console.log('Reservas sin pagar borradas: ' + unpaid.join(', ') + '.');
  } catch (error) {
    console.error('Reservas sin pagar: no se pudo revisar. ' + error.message);
  }
}
runRetention();

// Reservas atrasadas: un aviso al día al taller mientras las haya (sin correo, queda en la consola).
// shortcut: el día del último aviso vive en memoria; si el servidor se reinicia, ese día puede llegar uno más.
let overdueNoticeDay = '';
async function checkOverdue() {
  try {
    const items = (await readOrders())
      .map((order) => ({ code: order.code, name: order.name, reason: overdueReason(order, overdueLimits()) }))
      .filter((item) => item.reason);
    const today = new Date().toLocaleDateString('es-CL');
    if (!items.length || overdueNoticeDay === today) return;
    const result = await sendOverdueAlert(items);
    const list = items.map((item) => item.code + ' (' + item.reason.toLowerCase() + ')').join(', ');
    // Si el correo falló, el día no se da por avisado: se reintenta en la próxima revisión (cada hora).
    if (result.configured && !result.sent) {
      console.error(
        'Reservas atrasadas: ' + list + '. FALLÓ el aviso al taller; se reintenta en una hora. ' + (result.error || '')
      );
      return;
    }
    overdueNoticeDay = today;
    console.log('Reservas atrasadas: ' + list + (result.sent ? '. Aviso enviado al taller.' : '.'));
  } catch (error) {
    console.error('Reservas atrasadas: no se pudo revisar. ' + error.message);
  }
}
checkOverdue();
setInterval(checkOverdue, HOUR).unref();
setInterval(runRetention, HOUR).unref();
// El 3D de cada reserva tarda un par de minutos en el servicio: se revisa seguido hasta que queda guardado.
checkOrderModels();
setInterval(checkOrderModels, 15_000).unref();
// Pagos de Webpay de quien cerró la página antes de volver al sitio.
confirmRecentPayments();
setInterval(confirmRecentPayments, 15_000).unref();
