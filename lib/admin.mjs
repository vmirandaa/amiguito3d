// Cuentas de administrador en .env: ADMIN_USER y ADMIN_PASSWORD (una), y ADMIN_ACCOUNTS para sumar más
// (usuario:clave,usuario2:clave2). Todas ven y pueden hacer lo mismo.
// Al ingresar se crea una sesión guardada en una cookie HttpOnly; el panel no envía la clave en cada pedido.
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { ORDERS_DIR, provider, overdueLimits } from './config.mjs';
import { sendJson, sendFile, readSmallJson, clientIp, readCookie, tooManyFailures, noteFailure } from './http.mjs';
import { safeEqual } from './pass.mjs';
import { ORDER_STATES } from '../js/rules.js';
import {
  readOrders,
  findOrder,
  saveOrderState,
  saveOrderDetails,
  claimShippedMail,
  notifyStatusChange,
  retryOrderModel,
  checkOrderModels
} from './orders.mjs';
import { countPreviewsThisMonth } from './previews.mjs';
import { readContacts, markContact } from './contact.mjs';
import { cleanText, cleanNote, asText, overdueReason } from './order-rules.mjs';

const NOTES_MAX = 1000;

const SESSION_COOKIE = 'amiguito_admin';
const SESSION_TTL = 12 * 60 * 60 * 1000;
const adminSessions = new Map();
const adminFailures = new Map();
const PHOTO_TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const ADMIN_OFF =
  'El acceso de administrador está desactivado. Define ADMIN_USER y ADMIN_PASSWORD (o ADMIN_ACCOUNTS) en el archivo .env y reinicia el servidor.';

// Lista de cuentas: la de ADMIN_USER/ADMIN_PASSWORD más las de ADMIN_ACCOUNTS, separadas por coma, cada una
// "usuario:clave" (la clave puede llevar ":" pero no ","). Las que no tienen usuario o clave se ignoran.
export function adminAccounts(env = process.env) {
  const accounts = String(env.ADMIN_ACCOUNTS || '')
    .split(',')
    .map((entry) => {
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
  if (tooManyFailures(adminFailures, ip, 10))
    return sendJson(response, 429, { error: 'Demasiados intentos. Espera unos minutos.' });
  const body = await readSmallJson(request);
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
  // El 3D falló (o no se pudo pedir): el taller lo vuelve a pedir desde la tarjeta.
  const retryMatch = pathname.match(/^\/api\/admin\/orders\/(F-[0-9A-F]{8})\/model$/);
  if (request.method === 'POST' && retryMatch) {
    const order = await findOrder(retryMatch[1]);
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
  const statusMatch = pathname.match(/^\/api\/admin\/orders\/(F-[0-9A-F]{8})\/status$/);
  if (request.method === 'POST' && statusMatch) {
    const body = await readSmallJson(request);
    if (!body) return sendJson(response, 400, { error: 'Solicitud no válida.' });
    if (!ORDER_STATES.includes(body?.status)) return sendJson(response, 400, { error: 'Estado no válido.' });
    const order = await findOrder(statusMatch[1]);
    if (!order) return sendJson(response, 404, { error: 'No existe esa reserva.' });
    const change = await saveOrderState(order.code, body.status);
    if (change.blocked) return sendJson(response, 409, { error: 'Una reserva no puede volver a un estado anterior.' });
    // "Enviada" sin número de seguimiento espera a que se guarde el envío (ruta /shipping), para ir con el número.
    // Con número, sale una sola vez en la vida de la reserva, aunque después se edite el envío.
    const notify =
      body.status !== 'enviada' || (change.changed && order.shipping?.number && (await claimShippedMail(order.code)));
    sendJson(response, 200, { code: order.code, status: body.status, changed: change.changed });
    // El aviso al cliente va después de responder, como el de una reserva nueva: si falla, el estado ya quedó.
    if (notify) notifyStatusChange(order, body.status, change);
    // Transferencia recién marcada pagada: la revisión pide su 3D ahora, sin esperar los 15 s.
    if (change.changed && order.payment === 'transfer') checkOrderModels();
    return;
  }
  // Empresa y número de seguimiento del envío.
  const shippingMatch = pathname.match(/^\/api\/admin\/orders\/(F-[0-9A-F]{8})\/shipping$/);
  if (request.method === 'POST' && shippingMatch) {
    const body = await readSmallJson(request);
    if (!body) return sendJson(response, 400, { error: 'Solicitud no válida.' });
    const order = await findOrder(shippingMatch[1]);
    if (!order) return sendJson(response, 404, { error: 'No existe esa reserva.' });
    const shipping = { carrier: cleanText(body.carrier, 60), number: cleanText(body.number, 60) };
    await saveOrderDetails(order.code, { shipping });
    // Primer número de seguimiento de una reserva ya enviada: recién ahora sale el aviso de "enviada" (ver /status).
    // Borrar el número y volver a escribirlo, o dos pestañas que lo guardan a la vez, no lo repiten.
    if (order.status === 'enviada' && shipping.number && (await claimShippedMail(order.code)))
      notifyStatusChange({ ...order, shipping }, 'enviada', { changed: true });
    return sendJson(response, 200, { code: shippingMatch[1], shipping });
  }
  // Notas internas del taller: solo se ven en el panel.
  const notesMatch = pathname.match(/^\/api\/admin\/orders\/(F-[0-9A-F]{8})\/notes$/);
  if (request.method === 'POST' && notesMatch) {
    // Hasta 1000 letras, que con tildes y comillas pueden ocupar más de 2 KB.
    const body = await readSmallJson(request, 8 * 1024);
    // Sin el campo de texto (cuerpo raro) se rechaza: tomarlo como nota vacía borraba la guardada.
    if (typeof body?.notes !== 'string')
      return sendJson(response, 400, { error: 'La nota no se pudo leer o es demasiado larga.' });
    if (!(await findOrder(notesMatch[1]))) return sendJson(response, 404, { error: 'No existe esa reserva.' });
    const notes = cleanNote(body.notes, NOTES_MAX);
    await saveOrderDetails(notesMatch[1], { notes });
    return sendJson(response, 200, { code: notesMatch[1], notes });
  }
  return sendJson(response, 404, { error: 'No encontrado.' });
}
