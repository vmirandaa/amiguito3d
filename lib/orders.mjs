// Reservas: se registran en pedidos/pedidos.jsonl (una por línea) con una copia del modelo y de las fotos.
// Su estado (nueva, contactada, pagada…) se guarda aparte, en pedidos/estados.json, y lo cambia el panel.
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { sendOrderEmails, sendStatusEmail } from '../mailer.mjs';
import { ORDER_CODE, ORDER_STATES, STATUS_MAIL } from '../js/rules.js';
import { ROOT, ORDERS_DIR, ORDERS_FILE, STATES_FILE, DAY, envNumber } from './config.mjs';
import {
  sendJson,
  sendFile,
  readRequestBody,
  readSmallJson,
  readJsonFile,
  clientIp,
  tooManyFailures,
  noteFailure
} from './http.mjs';
import { buildOrder, asText } from './order-rules.mjs';
import { tasks, PHOTO_LABELS } from './previews.mjs';

// Hasta foto-5: las reservas anteriores al límite de 4 fotos pueden tener cinco.
const PHOTO_FILE = /^F-[0-9A-F]{8}-foto-[1-5]\.(jpg|png|webp)$/;
const trackFailures = new Map();
// Lo que pedidos.jsonl agrega o reescribe va en fila: si el borrado anual reescribiera el archivo mientras llega una
// reserva nueva, esa línea se perdería.
let ordersQueue = Promise.resolve();
function withOrdersFile(work) {
  const run = ordersQueue.then(work);
  ordersQueue = run.catch(() => {});
  return run;
}

function loadCatalog() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'catalog.json'), 'utf8'));
}

// Registra la reserva en pedidos/pedidos.jsonl y guarda una copia del modelo y de las fotos para fabricarla.
export async function handleOrder(request, response) {
  let body;
  try {
    body = JSON.parse((await readRequestBody(request, 20 * 1024)).toString('utf8'));
  } catch (error) {
    return sendJson(response, error.status || 400, { error: 'No se pudo leer la reserva.' });
  }
  const task = tasks.get(asText(body?.taskId));
  if (!task || task.state !== 'done' || !task.modelPath)
    return sendJson(response, 409, {
      error: 'La vista previa ya no está disponible. Genérala de nuevo para reservar.'
    });
  const built = buildOrder(loadCatalog(), body, task);
  if (built.error) return sendJson(response, 400, { error: built.error });
  if (task.orderCode) return sendJson(response, 200, { code: task.orderCode });

  // Dos envíos casi juntos (dos pestañas, un reintento con red lenta) pasarían los dos el control de arriba antes
  // de que el primero termine: se marca al tiro y el segundo espera su turno en vez de crear otra reserva.
  if (task.ordering) {
    // Mientras se guarda la primera, la segunda espera y recibe el mismo código (o el mismo error).
    const code = await task.ordering;
    return code
      ? sendJson(response, 200, { code })
      : sendJson(response, 500, { error: 'No pudimos guardar tu reserva. Inténtalo de nuevo.' });
  }
  let order;
  let saved;
  task.ordering = new Promise((resolve) => (saved = resolve));
  try {
    // Un código nuevo que ninguna reserva use: si se repitiera, se pisarían el modelo y las fotos de la otra.
    const taken = new Set((await readOrders()).map((order) => order.code));
    let code;
    do code = 'F-' + randomUUID().slice(0, 8).toUpperCase();
    while (taken.has(code));
    const files = await copyOrderFiles(task, code);
    order = { code, createdAt: new Date().toISOString(), ...built.order, ...files };
    try {
      await withOrdersFile(() => fs.promises.appendFile(ORDERS_FILE, JSON.stringify(order) + '\n', 'utf8'));
    } catch (error) {
      // Sin la línea no hay reserva (disco lleno, sin permiso): sus copias quedarían sueltas en pedidos/.
      const copies = [files.modelFile, ...files.photos.map((photo) => photo.file)].filter(Boolean);
      await Promise.all(copies.map((file) => fs.promises.rm(path.join(ORDERS_DIR, file), { force: true })));
      throw error;
    }
    task.orderCode = code;
    saved(code);
  } finally {
    saved(null); // si falló: la que espera responde error (si ya se resolvió, no cambia nada)
    task.ordering = null;
  }
  console.log(
    'Nueva reserva ' +
      order.code +
      ' · ' +
      order.measure +
      (order.finish === 'pintada' ? ' pintada' : '') +
      (order.extrasText ? ' · ' + order.extrasText : '') +
      (order.quantity > 1 ? ' · ' + order.quantity + ' unidades' : '') +
      ' · ' +
      order.photos.length +
      ' foto(s)' +
      (order.modelFile ? '' : ' · SIN COPIA DEL MODELO')
  );
  sendJson(response, 201, { code: order.code });
  // El aviso por correo va después de responder: si falla, la reserva ya quedó guardada.
  sendOrderEmails(order).then((mail) => {
    if (!mail.configured) return;
    if (mail.shop && mail.customer) console.log('Correos de la reserva ' + order.code + ' enviados.');
    else
      console.error(
        'Reserva ' +
          order.code +
          ': aviso al taller ' +
          (mail.shop ? 'enviado' : 'FALLÓ') +
          ', confirmación al cliente ' +
          (mail.customer ? 'enviada' : 'FALLÓ') +
          '. ' +
          (mail.error || '')
      );
  });
}

// Copia el modelo y las fotos de la vista previa a la carpeta de reservas, con el código de la reserva.
// Lo que ya no está se omite: la reserva se guarda igual y el panel lo indica.
async function copyOrderFiles(task, code) {
  await fs.promises.mkdir(ORDERS_DIR, { recursive: true });
  let modelFile = null;
  try {
    await fs.promises.copyFile(task.modelPath, path.join(ORDERS_DIR, code + '.glb'));
    modelFile = code + '.glb';
  } catch {
    /* sin copia del modelo */
  }
  const photos = [];
  for (const photo of task.photos || []) {
    const file = code + '-' + photo.file;
    try {
      await fs.promises.copyFile(path.join(task.photoDir, photo.file), path.join(ORDERS_DIR, file));
      photos.push({ file, label: photo.label });
    } catch {
      /* la foto temporal ya no está */
    }
  }
  return { modelFile, photos };
}

// Todas las reservas, de la más nueva a la más antigua, con su estado, sus fotos válidas y si hay copia del modelo.
export async function readOrders() {
  let text = '';
  try {
    text = await fs.promises.readFile(ORDERS_FILE, 'utf8');
  } catch {
    return [];
  }
  const states = await readJsonFile(STATES_FILE, {});
  const orders = [];
  for (const line of text.split('\n')) {
    const order = parseOrderLine(line);
    if (order) orders.push(toOrder(order, states[order.code]));
  }
  return orders.reverse();
}
// Una reserva por su código (seguimiento y acciones del panel sobre una sola reserva).
// Arma solo esa reserva: armarlas todas revisaba en el disco el modelo de cada una y frenaba el servidor.
// Si el código se repitiera, vale la última línea, igual que en readOrders.
export async function findOrder(code) {
  if (!ORDER_CODE.test(code)) return null;
  let text = '';
  try {
    text = await fs.promises.readFile(ORDERS_FILE, 'utf8');
  } catch {
    return null;
  }
  let found = null;
  for (const line of text.split('\n')) {
    if (!line.includes(code)) continue;
    const order = parseOrderLine(line);
    if (order?.code === code) found = order;
  }
  return found && toOrder(found, (await readJsonFile(STATES_FILE, {}))[code]);
}
function parseOrderLine(line) {
  if (!line.trim()) return null;
  try {
    const order = JSON.parse(line);
    return ORDER_CODE.test(order.code) ? order : null;
  } catch {
    return null; // línea dañada: se omite
  }
}
// La reserva guardada más su estado: fotos válidas, si hay copia del modelo, historial, envío y notas del taller.
function toOrder(order, state) {
  const photos = (Array.isArray(order.photos) ? order.photos : [])
    .filter((photo) => PHOTO_FILE.test(photo?.file) && photo.file.startsWith(order.code + '-'))
    .map((photo) => ({ file: photo.file, label: PHOTO_LABELS.includes(photo.label) ? photo.label : '?' }));
  return {
    ...order,
    // Fotos borradas por antigüedad (ver purgeOldPhotos): la reserva sigue, sin ellas.
    photos: state?.photosDeletedAt ? [] : photos,
    photosDeletedAt: state?.photosDeletedAt || null,
    dataDeletedAt: state?.dataDeletedAt || null,
    hasModel: Boolean(order.modelFile) && fs.existsSync(path.join(ORDERS_DIR, order.code + '.glb')),
    status: ORDER_STATES.includes(state?.status) ? state.status : 'nueva',
    statusUpdatedAt: state?.updatedAt || null,
    // Las reservas anteriores al historial no lo traen: quedan con la lista vacía.
    history: Array.isArray(state?.history) ? state.history : [],
    shipping: state?.shipping || null,
    // Notas del taller: solo para el panel. Nunca van al seguimiento ni a los correos al cliente.
    internalNotes: state?.notes || ''
  };
}
// Lo que el panel guarda de cada reserva, en pedidos/estados.json:
//   { status, updatedAt, history: [{ status, at }], shipping: { carrier, number }, notes, photosDeletedAt,
//     shippedMailAt, dataDeletedAt }
// Cada cambio lee el archivo, modifica una reserva conservando sus otros campos y lo reemplaza de una vez.
// Los cambios se hacen de a uno (en fila): dos guardados al mismo tiempo no se pisan.
let stateQueue = Promise.resolve();
function updateOrderState(code, change) {
  const run = stateQueue.then(async () => {
    // Solo un archivo que no existe se toma como vacío. Uno dañado se deja como está y el cambio falla:
    // reemplazarlo guardaría solo esta reserva y borraría el estado, historial y notas de todas las demás.
    let states = {};
    try {
      states = JSON.parse(await fs.promises.readFile(STATES_FILE, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('No se pudo leer ' + STATES_FILE + ': ' + error.message);
    }
    const before = states[code] || {};
    const after = change({ ...before });
    states[code] = after;
    await fs.promises.mkdir(ORDERS_DIR, { recursive: true });
    // Se escribe aparte y se reemplaza de una vez: un corte a mitad de camino no deja el archivo incompleto.
    await fs.promises.writeFile(STATES_FILE + '.tmp', JSON.stringify(states, null, 2), 'utf8');
    await fs.promises.rename(STATES_FILE + '.tmp', STATES_FILE);
    return { before, after };
  });
  stateQueue = run.catch(() => {});
  return run;
}
// Cambia el estado. Solo si es distinto del actual se anota en el historial y cambia updatedAt.
// Devuelve { changed, previous } para decidir si se avisa al cliente.
export async function saveOrderState(code, status) {
  const { before } = await updateOrderState(code, (state) => {
    if ((state.status || 'nueva') === status) return state;
    const at = new Date().toISOString();
    return {
      ...state,
      status,
      updatedAt: at,
      history: [...(Array.isArray(state.history) ? state.history : []), { status, at }]
    };
  });
  const previous = before.status || 'nueva';
  return { changed: previous !== status, previous };
}
// Avisa al cliente por correo si el estado realmente cambió a pagada, enviada o cancelada.
// Se llama después de responder al panel; el envío nunca lanza. Devuelve si se intentó enviar.
export function notifyStatusChange(order, status, change, send = sendStatusEmail) {
  if (!change.changed || !STATUS_MAIL.includes(status)) return false;
  send(order, status).then((mail) => {
    if (!mail.configured) return;
    if (mail.sent) console.log('Aviso de estado "' + status + '" enviado al cliente de ' + order.code + '.');
    else console.error('Reserva ' + order.code + ': FALLÓ el aviso de estado "' + status + '". ' + (mail.error || ''));
  });
  return true;
}
// Anota que salió el aviso de "va en camino". Devuelve true solo la primera vez: se decide en la misma fila de
// guardado que los demás cambios, así que dos guardados casi juntos no mandan dos correos.
export async function claimShippedMail(code) {
  let first = false;
  await updateOrderState(code, (state) => {
    if (state.shippedMailAt) return state;
    first = true;
    return { ...state, shippedMailAt: new Date().toISOString() };
  });
  return first;
}
// Guarda otros datos de la reserva (envío, notas, fotos borradas) sin tocar el estado ni su historial.
export async function saveOrderDetails(code, fields) {
  await updateOrderState(code, (state) => ({ ...state, ...fields }));
}

// --- Retención de fotos: las de reservas canceladas o enviadas se borran pasado un plazo ---
// Se borran solo las fotos; el modelo y los datos de la reserva se conservan. El plazo se cuenta desde el último
// cambio de estado. PHOTO_RETENTION_CANCELLED_DAYS (30) y PHOTO_RETENTION_SHIPPED_DAYS (90); 0 = no borrar.
export async function purgeOldPhotos(now = Date.now()) {
  const limits = {
    cancelada: envNumber('PHOTO_RETENTION_CANCELLED_DAYS', 30),
    enviada: envNumber('PHOTO_RETENTION_SHIPPED_DAYS', 90)
  };
  const purged = [];
  for (const order of await readOrders()) {
    const days = limits[order.status];
    const since = Date.parse(order.statusUpdatedAt);
    if (!days || !order.photos.length || Number.isNaN(since) || now - since < days * DAY) continue;
    // Primero se marca y después se borra: si marcar falla, las fotos siguen ahí y el panel no muestra enlaces rotos.
    // Un error en una reserva no detiene la revisión de las demás.
    try {
      // Se marca solo si sigue en el mismo estado que se leyó: si el panel la reactivó entre medio, se deja.
      let current = true;
      await updateOrderState(order.code, (state) => {
        current = state.status === order.status && (state.updatedAt || null) === order.statusUpdatedAt;
        return current ? { ...state, photosDeletedAt: new Date(now).toISOString() } : state;
      });
      if (!current) continue;
      for (const photo of order.photos) await fs.promises.rm(path.join(ORDERS_DIR, photo.file), { force: true });
      purged.push({ code: order.code, status: order.status, photos: order.photos.length });
    } catch (error) {
      console.error('Retención de fotos: no se pudo procesar ' + order.code + '. ' + error.message);
    }
  }
  return purged;
}

// --- Borrado al año: lo que promete privacidad.html ---
// Un año (ORDER_RETENTION_DAYS, 365; 0 = no borrar) después de enviada o cancelada, se borran el modelo, las fotos
// que queden, las notas y el envío del panel, y en pedidos.jsonl los datos personales. Quedan el código, la talla y
// el precio, para las cuentas. Sin correo, la reserva ya no se puede buscar en Mi pedido.
const PERSONAL_FIELDS = ['name', 'email', 'petName', 'petNotes', 'notes', 'baseName', 'giftTo', 'giftMessage'];
export async function purgeOldOrderData(now = Date.now()) {
  const days = envNumber('ORDER_RETENTION_DAYS', 365);
  if (!days) return [];
  const due = [];
  for (const order of await readOrders()) {
    const since = Date.parse(order.statusUpdatedAt);
    if (!['enviada', 'cancelada'].includes(order.status) || Number.isNaN(since) || now - since < days * DAY) continue;
    // Se revisa lo que queda, no la marca: si una pasada se cortó a medias, la siguiente termina el trabajo.
    if (!order.hasModel && !order.photos.length && !PERSONAL_FIELDS.some((field) => order[field])) continue;
    try {
      // Igual que con las fotos: solo si sigue en el estado que se leyó (el panel pudo reactivarla entre medio).
      let current = true;
      await updateOrderState(order.code, (state) => {
        current = state.status === order.status && (state.updatedAt || null) === order.statusUpdatedAt;
        if (!current) return state;
        const at = new Date(now).toISOString();
        const kept = { ...state, dataDeletedAt: at, photosDeletedAt: state.photosDeletedAt || at };
        delete kept.notes;
        delete kept.shipping;
        return kept;
      });
      if (current) due.push(order);
    } catch (error) {
      console.error('Borrado anual: no se pudo procesar ' + order.code + '. ' + error.message);
    }
  }
  if (!due.length) return [];
  const codes = new Set(due.map((order) => order.code));
  await withOrdersFile(async () => {
    const lines = (await fs.promises.readFile(ORDERS_FILE, 'utf8')).split('\n').map((line) => {
      const order = parseOrderLine(line);
      if (!codes.has(order?.code)) return line;
      for (const field of PERSONAL_FIELDS) if (field in order) order[field] = '';
      return JSON.stringify(order);
    });
    // Se escribe aparte y se reemplaza de una vez: un corte a mitad de camino no deja el archivo incompleto.
    await fs.promises.writeFile(ORDERS_FILE + '.tmp', lines.join('\n'), 'utf8');
    await fs.promises.rename(ORDERS_FILE + '.tmp', ORDERS_FILE);
  });
  for (const order of due) {
    const files = [order.code + '.glb', ...order.photos.map((photo) => photo.file)];
    await Promise.all(files.map((file) => fs.promises.rm(path.join(ORDERS_DIR, file), { force: true })));
  }
  return due.map((order) => ({ code: order.code, status: order.status }));
}

// --- Seguimiento para clientes: con el código de la reserva y el correo con que se hizo ---
async function findTrackedOrder(request, response) {
  const ip = clientIp(request);
  if (tooManyFailures(trackFailures, ip, 20)) {
    sendJson(response, 429, { error: 'Demasiados intentos. Espera unos minutos.' });
    return null;
  }
  const body = await readSmallJson(request);
  // JSON dañado, vacío o que no es un objeto: no es un intento de adivinar un código, pero igual cuenta como fallido.
  if (!body || typeof body !== 'object') {
    noteFailure(trackFailures, ip);
    sendJson(response, 400, { error: 'No pudimos leer la búsqueda. Recarga la página e inténtalo de nuevo.' });
    return null;
  }
  let code = asText(body?.code).trim().toUpperCase();
  if (/^[0-9A-F]{8}$/.test(code)) code = 'F-' + code;
  const email = asText(body?.email).trim().toLowerCase();
  const order = email ? await findOrder(code) : null;
  if (!order || String(order.email).trim().toLowerCase() !== email) {
    noteFailure(trackFailures, ip);
    sendJson(response, 404, {
      error:
        'No encontramos una reserva con ese código y correo. Revisa que estén escritos igual que en el correo de confirmación.'
    });
    return null;
  }
  return order;
}
export async function handleTracking(request, response) {
  const order = await findTrackedOrder(request, response);
  if (!order) return;
  // Campo por campo, a propósito: lo que no está aquí (notas internas, correo, fotos) no sale al cliente.
  sendJson(response, 200, {
    code: order.code,
    createdAt: order.createdAt,
    status: order.status,
    statusUpdatedAt: order.statusUpdatedAt,
    history: order.history
      .filter((entry) => ORDER_STATES.includes(entry?.status) && typeof entry.at === 'string')
      .map((entry) => ({ status: entry.status, at: entry.at })),
    shipping:
      order.shipping?.carrier || order.shipping?.number
        ? { carrier: order.shipping.carrier || '', number: order.shipping.number || '' }
        : null,
    measure: order.measure,
    finish: order.finish || 'blanco',
    extrasText: order.extrasText || '',
    quantity: order.quantity || 1,
    price: order.price,
    petName: order.petName || '',
    species: order.species || '',
    gift: Boolean(order.gift),
    giftTo: order.giftTo || '',
    giftMessage: order.giftMessage || '',
    hasModel: order.hasModel
  });
}
export async function handleTrackingModel(request, response) {
  const order = await findTrackedOrder(request, response);
  if (!order) return;
  const sent =
    order.hasModel && (await sendFile(response, path.join(ORDERS_DIR, order.code + '.glb'), 'model/gltf-binary'));
  if (!sent) sendJson(response, 404, { error: 'Esta reserva no tiene una copia del modelo.' });
}
