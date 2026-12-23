// Cuentas de administrador en .env: ADMIN_USER y ADMIN_PASSWORD (una), y ADMIN_ACCOUNTS para sumar más
// (usuario:clave,usuario2:clave2). Todas ven y pueden hacer lo mismo.
// Al ingresar se crea una sesión guardada en una cookie HttpOnly; el panel no envía la clave en cada pedido.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { ORDERS_DIR, provider, overdueLimits } from './config.mjs';
import {
  sendJson,
  sendFile,
  readSmallJson,
  readRequestBody,
  clientIp,
  readCookie,
  tooManyFailures,
  noteFailure
} from './http.mjs';
import { safeEqual } from './pass.mjs';
import { ORDER_STATES } from '../js/rules.js';
import {
  readOrders,
  findOrder,
  saveOrderState,
  saveOrderDetail,
  saveOrderDetails,
  notifyStatusChange,
  sendShippedMail,
  retryOrderModel,
  checkOrderModels
} from './orders.mjs';
import { countPreviewsThisMonth } from './previews.mjs';
import { readContacts, markContact } from './contact.mjs';
import { servicesStatus } from './services.mjs';
import {
  cleanText,
  cleanNote,
  asText,
  overdueReason,
  receiptType,
  receiptFileType,
  receiptFiles,
  receiptName
} from './order-rules.mjs';
import { sendReceiptEmail } from '../mailer.mjs';
import { transferPaid, RECEIPT_MAX_BYTES } from '../js/rules.js';

const NOTES_MAX = 1000;
const CONFLICT = 'Otra cuenta o pestaña lo cambió entre medio.';

const SESSION_COOKIE = 'amiguito_admin';
const SESSION_TTL = 12 * 60 * 60 * 1000;
const adminSessions = new Map();
const adminFailures = new Map();
const PHOTO_TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const ADMIN_OFF =
  'El acceso de administrador está desactivado. Define ADMIN_USER y ADMIN_PASSWORD (o ADMIN_ACCOUNTS) en el archivo .env y reinicia el servidor.';

// Lista de cuentas: la de ADMIN_USER/ADMIN_PASSWORD más las de ADMIN_ACCOUNTS, separadas por coma, cada una
// "usuario:clave" (la clave puede llevar ":" pero no ","). Las que no tienen clave se ignoran.
let warnedAccounts = false;
export function adminAccounts(env = process.env) {
  const entries = String(env.ADMIN_ACCOUNTS || '')
    .split(',')
    .filter((entry) => entry.trim());
  // Un trozo sin "usuario:" casi siempre es una clave con coma, que la cortó en dos: la cuenta de antes quedaría con
  // media clave, más fácil de adivinar. Se ignora toda la lista y se avisa (una vez, sin mostrar nada de la clave).
  const broken = entries.findIndex((entry) => entry.indexOf(':') < 1);
  if (broken >= 0 && env === process.env && !warnedAccounts) {
    warnedAccounts = true;
    console.error(
      'ADMIN_ACCOUNTS: el trozo ' + (broken + 1) + ' no es usuario:clave (¿una clave con coma?). Se ignora la lista.'
    );
  }
  const accounts = (broken >= 0 ? [] : entries).map((entry) => {
    const at = entry.indexOf(':');
    return { user: entry.slice(0, at).trim(), password: entry.slice(at + 1).trim() };
  });
  accounts.unshift({ user: env.ADMIN_USER?.trim() || '', password: env.ADMIN_PASSWORD?.trim() || '' });
  return accounts.filter((account) => account.user && account.password);
}
function adminConfigured() {
  return adminAccounts().length > 0;
}
function adminSession(request) {
  const token = readCookie(request, SESSION_COOKIE);
  const session = token && adminSessions.get(token);
  if (!session) return null;
  if (session.expires < Date.now()) {
    adminSessions.delete(token);
    return null;
  }
  return token;
}
// Con COOKIE_SECURE=true la cookie solo viaja por HTTPS: actívalo al publicar el sitio.
function sessionCookie(token, maxAgeSeconds) {
  const secure = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
  return SESSION_COOKIE + '=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + maxAgeSeconds + secure;
}

export async function handleAdminLogin(request, response) {
  const ip = clientIp(request);
  if (!adminConfigured()) return sendJson(response, 503, { error: ADMIN_OFF });
  // El cuerpo se lee antes de revisar el límite: desde la revisión hasta anotar el fallo no se espera nada, así
  // muchos intentos simultáneos no alcanzan a pasar todos con el contador en cero.
  const body = await readSmallJson(request);
  if (tooManyFailures(adminFailures, ip, 10))
    return sendJson(response, 429, { error: 'Demasiados intentos. Espera unos minutos.' });
  const user = asText(body?.user).trim();
  const password = asText(body?.password);
  // Usuario y clave se comparan siempre los dos: el tiempo de respuesta no delata si el usuario existe.
  const ok = adminAccounts().some((account) => {
    const userOk = safeEqual(user, account.user);
    const passwordOk = safeEqual(password, account.password);
    return userOk && passwordOk;
  });
  if (!ok) {
    noteFailure(adminFailures, ip);
    return sendJson(response, 401, { error: 'Usuario o clave incorrectos.' });
  }
  for (const [token, session] of adminSessions) if (session.expires < Date.now()) adminSessions.delete(token);
  const token = randomBytes(32).toString('hex');
  adminSessions.set(token, { expires: Date.now() + SESSION_TTL });
  response.setHeader('set-cookie', sessionCookie(token, SESSION_TTL / 1000));
  sendJson(response, 200, { ok: true });
}
export function handleAdminLogout(request, response) {
  const token = adminSession(request);
  if (token) adminSessions.delete(token);
  response.setHeader('set-cookie', sessionCookie('', 0));
  sendJson(response, 200, { ok: true });
}

// Todo lo que está bajo /api/admin/ (salvo ingresar y salir) exige una sesión activa.
export async function handleAdmin(request, response, pathname) {
  if (!adminConfigured()) return sendJson(response, 503, { error: ADMIN_OFF });
  if (!adminSession(request))
    return sendJson(response, 401, { error: 'Tu sesión de administrador no está activa. Ingresa de nuevo.' });
  if (request.method === 'GET' && pathname === '/api/admin/session') return sendJson(response, 200, { ok: true });

  if (request.method === 'GET' && pathname === '/api/admin/orders') {
    return sendJson(response, 200, {
      orders: (await readOrders()).map((order) => ({ ...order, overdue: overdueReason(order, overdueLimits()) })),
      states: ORDER_STATES,
      previews: { month: await countPreviewsThisMonth(), creditsEach: provider.creditsPerPreview() }
    });
  }
  if (request.method === 'GET' && pathname === '/api/admin/services')
    return sendJson(response, 200, { services: await servicesStatus() });
  if (request.method === 'GET' && pathname === '/api/admin/contact')
    return sendJson(response, 200, { contacts: await readContacts() });
  const contactMatch = pathname.match(/^\/api\/admin\/contact\/(\d{1,7})$/);
  if (request.method === 'POST' && contactMatch) {
    const body = await readSmallJson(request);
    if (typeof body?.replied !== 'boolean') return sendJson(response, 400, { error: 'Solicitud no válida.' });
    if (!(await readContacts()).some((contact) => contact.id === contactMatch[1]))
      return sendJson(response, 404, { error: 'No existe ese mensaje.' });
    await markContact(contactMatch[1], body.replied);
    return sendJson(response, 200, { replied: body.replied });
  }
  const modelMatch = pathname.match(/^\/api\/admin\/model\/(F-[0-9A-F]{8})$/);
  if (request.method === 'GET' && modelMatch) {
    const download = { 'content-disposition': 'attachment; filename="' + modelMatch[1] + '.glb"' };
    if (await sendFile(response, path.join(ORDERS_DIR, modelMatch[1] + '.glb'), 'model/gltf-binary', download)) return;
    return sendJson(response, 404, { error: 'Esta reserva no tiene copia del modelo.' });
  }
  const previewMatch = pathname.match(/^\/api\/admin\/preview\/(F-[0-9A-F]{8})$/);
  if (request.method === 'GET' && previewMatch) {
    const cache = { 'cache-control': 'private, max-age=3600' };
    if (await sendFile(response, path.join(ORDERS_DIR, previewMatch[1] + '-vista.png'), 'image/png', cache)) return;
    return sendJson(response, 404, { error: 'Esta reserva no tiene vista previa.' });
  }
  // La boleta guardada de una reserva por transferencia, para revisarla desde la tarjeta.
  const receiptMatch = pathname.match(/^\/api\/admin\/receipt\/(F-[0-9A-F]{8})$/);
  if (request.method === 'GET' && receiptMatch) {
    const file = (await findOrder(receiptMatch[1]))?.receipt?.file;
    const type = receiptFileType(file);
    const inline = { 'content-disposition': 'inline; filename="' + file + '"', 'cache-control': 'private, no-store' };
    if (
      type &&
      file.startsWith(receiptMatch[1]) &&
      (await sendFile(response, path.join(ORDERS_DIR, file), type, inline))
    )
      return;
    return sendJson(response, 404, { error: 'Esta reserva no tiene boleta guardada.' });
  }
  // Acciones sobre una reserva: /api/admin/orders/<código>/<acción>.
  const [, code, action] =
    pathname.match(/^\/api\/admin\/orders\/(F-[0-9A-F]{8})\/(model|status|shipping|notes|receipt)$/) || [];
  const post = request.method === 'POST';
  // El 3D falló (o no se pudo pedir): el taller lo vuelve a pedir desde la tarjeta.
  if (post && action === 'model') {
    const order = await findOrder(code);
    if (!order?.imageTaskId)
      return sendJson(response, 404, { error: 'Esta reserva no tiene una vista previa para generar el 3D.' });
    if (order.modelState !== 'error')
      return sendJson(response, 409, { error: 'El 3D de esta reserva no está fallado.' });
    await retryOrderModel(order.code, order.imageTaskId);
    return sendJson(response, 202, { modelState: 'generando' });
  }
  const photoMatch = pathname.match(/^\/api\/admin\/photo\/(F-[0-9A-F]{8}-foto-[1-5]\.(jpg|png|webp))$/);
  if (request.method === 'GET' && photoMatch) {
    // Una foto de reserva no cambia: el navegador del taller la guarda una hora y no la vuelve a pedir al redibujar.
    const cache = { 'cache-control': 'private, max-age=3600' };
    if (await sendFile(response, path.join(ORDERS_DIR, photoMatch[1]), PHOTO_TYPE[photoMatch[2]], cache)) return;
    return sendJson(response, 404, { error: 'No se encontró la foto.' });
  }
  if (post && action === 'status') {
    const body = await readSmallJson(request);
    if (!body) return sendJson(response, 400, { error: 'Solicitud no válida.' });
    if (!ORDER_STATES.includes(body.status)) return sendJson(response, 400, { error: 'Estado no válido.' });
    const order = await findOrder(code);
    if (!order) return sendJson(response, 404, { error: 'No existe esa reserva.' });
    const change = await saveOrderState(order.code, body.status, body.base);
    const overdueNow = async () => overdueReason(await findOrder(order.code), overdueLimits());
    if (change.conflict) {
      const current = { ...change.conflict, overdue: await overdueNow() };
      return sendJson(response, 409, { error: CONFLICT, code: 'cambio', current });
    }
    if (change.blocked) return sendJson(response, 409, { error: 'Una reserva no puede volver a un estado anterior.' });
    // "Enviada" sin número de seguimiento espera a que se guarde el envío (ruta /shipping), para ir con el número. Este
    // aviso se espera antes de responder, como la boleta: el taller necesita saber si salió.
    const shipped = body.status === 'enviada';
    if (shipped && change.changed && order.shipping?.number) await sendShippedMail(order);
    const overdue = await overdueNow();
    sendJson(response, 200, { code: order.code, status: body.status, changed: change.changed, overdue });
    // Los demás avisos al cliente van después de responder, como el de una reserva nueva: si fallan, el estado ya quedó.
    if (!shipped) notifyStatusChange(order, body.status, change);
    // Transferencia (o sin forma de pago) recién marcada pagada: la revisión pide su 3D ahora, sin esperar los 15 s.
    if (change.changed && order.payment !== 'webpay') checkOrderModels();
    return;
  }
  // Empresa y número de seguimiento del envío.
  if (post && action === 'shipping') {
    const body = await readSmallJson(request);
    if (!body) return sendJson(response, 400, { error: 'Solicitud no válida.' });
    const order = await findOrder(code);
    if (!order) return sendJson(response, 404, { error: 'No existe esa reserva.' });
    const shipping = { carrier: cleanText(body.carrier, 60), number: cleanText(body.number, 60) };
    const { conflict } = await saveOrderDetail(order.code, 'shipping', shipping, body.base);
    if (conflict !== undefined) return sendJson(response, 409, { error: CONFLICT, code: 'cambio', current: conflict });
    // Primer número de seguimiento de una reserva ya enviada: recién ahora sale el aviso de "enviada" (ver /status).
    // Borrar el número y volver a escribirlo, o dos pestañas que lo guardan a la vez, no lo repiten.
    // Si ese aviso falló, guardar el envío otra vez lo reintenta. Con el estado leído después de guardar: otra cuenta pudo
    // marcarla enviada en ese mismo momento, sin ver todavía el número.
    const now = await findOrder(code);
    if (now?.status === 'enviada' && shipping.number) await sendShippedMail({ ...now, shipping });
    // Con el estado guardado: quien tenía la tarjeta desactualizada se entera igual de que ya estaba enviada.
    const saved = await findOrder(code);
    const overdue = overdueReason(saved, overdueLimits());
    return sendJson(response, 200, { code, shipping, status: saved?.status, overdue });
  }
  // Boleta de una reserva pagada por transferencia (las de Webpay reciben su comprobante de Transbank): el cuerpo es el
  // archivo tal cual (PDF, JPG o PNG). Se guarda en pedidos/ y se envía adjunta al cliente; subir otra la reemplaza.
  if (post && action === 'receipt') {
    const order = await findOrder(code);
    if (!order) return sendJson(response, 404, { error: 'No existe esa reserva.' });
    if (order.payment !== 'transfer' || !transferPaid(order))
      return sendJson(response, 409, {
        error: 'La boleta se envía solo en reservas por transferencia que ya están pagadas.'
      });
    // Pasado el borrado anual ya no hay correo a quién enviarla, y el archivo quedaría fuera de ese borrado.
    if (order.dataDeletedAt || !order.email)
      return sendJson(response, 409, { error: 'Los datos de esta reserva ya se borraron: no hay a quién enviarla.' });
    const bytes = await readRequestBody(request, RECEIPT_MAX_BYTES);
    const kind = receiptType(bytes);
    if (!kind) return sendJson(response, 400, { error: 'La boleta debe ser un archivo PDF, JPG o PNG.' });
    // Lo que el panel tenía a la vista: si otra cuenta envió una boleta entre medio (o mientras subía esta), no se pisa ni
    // sale otro correo. shortcut: dos envíos en el mismo instante pasarían los dos; si ocurre, anotarla en la fila de guardado.
    const base = request.headers['x-receipt-base'];
    const current = (await findOrder(code))?.receipt || null;
    if (base !== undefined && base !== (current?.sentAt || ''))
      return sendJson(response, 409, {
        error:
          'Esta reserva ya tiene una boleta guardada que no tenías a la vista (puede ser la tuya, si se cortó la conexión). Mira abajo cuál es y si salió antes de enviar otra.',
        code: 'cambio',
        current
      });
    const file = order.code + '-boleta.' + kind.ext;
    const target = path.join(ORDERS_DIR, file);
    await fs.promises.writeFile(target + '.tmp', bytes);
    await fs.promises.rename(target + '.tmp', target);
    // Se anota antes de enviar: si el servidor se cae durante el envío, el panel igual sabe que hay una boleta guardada.
    const name = receiptName(request.headers['x-file-name']);
    const receipt = { file, ...(name && { name }), sentAt: new Date().toISOString(), mailed: false };
    await saveOrderDetails(order.code, { receipt });
    // Si la anterior era de otro tipo (un PNG y ahora un PDF), no queda huérfana.
    for (const old of receiptFiles(order.code))
      if (old !== file) await fs.promises.rm(path.join(ORDERS_DIR, old), { force: true });
    // A diferencia de los avisos de estado, aquí se espera el envío: el taller necesita saber si la boleta salió.
    const mail = await sendReceiptEmail(order, {
      filename: 'boleta-' + order.code + '.' + kind.ext,
      content: bytes,
      contentType: kind.type
    });
    if (mail.configured && !mail.sent)
      console.error('Reserva ' + order.code + ': FALLÓ el envío de la boleta. ' + (mail.error || ''));
    if (mail.sent) await saveOrderDetails(order.code, { receipt: Object.assign(receipt, { mailed: true }) });
    return sendJson(response, 200, { code, receipt, mail: mail.sent ? 'sent' : mail.configured ? 'failed' : 'off' });
  }
  // Notas internas del taller: solo se ven en el panel.
  if (post && action === 'notes') {
    // Hasta 1000 letras, que con tildes y comillas pueden ocupar más de 2 KB, y otras tantas de la nota anterior (base).
    const body = await readSmallJson(request, 16 * 1024);
    // Sin el campo de texto (cuerpo raro) se rechaza: tomarlo como nota vacía borraba la guardada.
    if (typeof body?.notes !== 'string')
      return sendJson(response, 400, { error: 'La nota no se pudo leer o es demasiado larga.' });
    if (!(await findOrder(code))) return sendJson(response, 404, { error: 'No existe esa reserva.' });
    const notes = cleanNote(body.notes, NOTES_MAX);
    const { conflict } = await saveOrderDetail(code, 'notes', notes, body.base);
    if (conflict !== undefined) return sendJson(response, 409, { error: CONFLICT, code: 'cambio', current: conflict });
    return sendJson(response, 200, { code, notes });
  }
  return sendJson(response, 404, { error: 'No encontrado.' });
}
