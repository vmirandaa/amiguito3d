// Reservas: se registran en pedidos/pedidos.jsonl (una por línea) con una copia de la vista previa 2D y de las fotos.
// Al reservar se pide el 3D desde esa vista previa; queda en pedidos/<código>.glb cuando el servicio lo termina.
// Su estado (nueva, pagada, en fabricación…) se guarda aparte, en pedidos/estados.json, y lo cambia el panel.
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { sendOrderEmails, sendStatusEmail, sendProviderAlert } from '../mailer.mjs';
import { ORDER_CODE, ORDER_STATES, STATUS_MAIL, transferPaid, canMoveTo } from '../js/rules.js';
import { ORDERS_DIR, loadCatalog, provider, ORDERS_FILE, STATES_FILE, DAY, envNumber, bankDetails } from './config.mjs';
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
import { sendWatermarked } from './watermark.mjs';
import { tasks, PHOTO_LABELS, alertShop } from './previews.mjs';
import { ProviderError } from '../providers/shared.mjs';
import { flowConfig, createFlowPayment, getFlowPayment, FLOW_STATUS, PAYMENT_TIMEOUT_SECONDS } from './flow.mjs';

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

// Registra la reserva en pedidos/pedidos.jsonl y guarda una copia del modelo y de las fotos para fabricarla.
export async function handleOrder(request, response) {
  let body;
  try {
    body = JSON.parse((await readRequestBody(request, 20 * 1024)).toString('utf8'));
  } catch (error) {
    return sendJson(response, error.status || 400, { error: 'No se pudo leer la reserva.' });
  }
  const task = tasks.get(asText(body?.taskId));
  // Sirve la última imagen que salió bien, aunque la siguiente que pidió haya fallado; no mientras se genera otra.
  if (task?.imageTaskId && !['done', 'failed'].includes(task.state))
    return sendJson(response, 409, { error: 'Espera a que termine la vista previa en curso para reservar.' });
  if (!task?.imageTaskId)
    return sendJson(response, 409, {
      error: 'La vista previa ya no está disponible. Genérala de nuevo para reservar.'
    });
  // Estilo, formato y base son los de la imagen: lo que el cliente vio es lo que se reserva y se genera en 3D.
  const built = buildOrder(loadCatalog(), { ...body, ...task.imageOptions }, task);
  if (built.error) return sendJson(response, 400, { error: built.error });
  if (task.orderCode)
    return sendJson(response, 200, {
      code: task.orderCode,
      ...(task.paid && { paid: true }),
      // El precio de la reserva guardada, no el de este envío (otra pestaña pudo cambiar el tamaño).
      ...(task.payment === 'transfer' && { transfer: bankDetails(), price: task.orderPrice })
    });
  // Cómo paga: el que eligió, si está disponible; si no, el que haya. Sin ninguno, se reserva y el taller coordina.
  const bank = bankDetails();
  const wanted = asText(body?.payment);
  const method =
    wanted === 'flow' && flowConfig()
      ? 'flow'
      : wanted === 'transfer' && bank
        ? 'transfer'
        : bank
          ? 'transfer'
          : flowConfig()
            ? 'flow'
            : null;
  // Con Flow la reserva se guarda "por pagar": no aparece en el panel ni en Mi pedido, ni se avisa por correo, hasta
  // que Flow confirma el pago (markOrderPaid). Si nadie paga, se borra sola (purgeUnpaidOrders).
  const flow = method === 'flow' ? flowConfig() : null;

  // Dos envíos casi juntos (dos pestañas, un reintento con red lenta) pasarían los dos el control de arriba antes
  // de que el primero termine: se marca al tiro y el segundo espera su turno en vez de crear otra reserva.
  if (task.ordering) {
    // Mientras se guarda la primera, la segunda espera y recibe el mismo código (o el mismo error).
    const result = await task.ordering;
    return result
      ? sendJson(response, 200, result)
      : sendJson(response, 500, { error: 'No pudimos guardar tu reserva. Inténtalo de nuevo.' });
  }
  let order;
  let saved;
  let result;
  task.ordering = new Promise((resolve) => (saved = resolve));
  try {
    // Ya hay un pago abierto para esta figura (volvió atrás desde Flow, recargó, otra pestaña): se consulta a Flow
    // y se reutiliza en vez de abrir otro. Solo si se rechazó o se anuló se crea uno nuevo.
    if (flow && task.pending) {
      const payment = await viaFlow(getFlowPayment(flow, task.pending.token));
      if (payment.status === FLOW_STATUS.PAID) {
        const paid = await markOrderPaid(payment.commerceOrder, payment.amount);
        result = { code: task.pending.code, ...(paid ? { paid: true } : { review: true }) };
      } else if (payment.status === FLOW_STATUS.PENDING)
        result = { code: task.pending.code, payUrl: task.pending.payUrl };
      if (result) {
        saved(result);
        return sendJson(response, 200, result);
      }
      task.pending = null;
    }
    // Un código nuevo que ninguna reserva use: si se repitiera, se pisarían el modelo y las fotos de la otra.
    const taken = new Set((await readOrders({ all: true })).map((order) => order.code));
    let code;
    do code = 'F-' + randomUUID().slice(0, 8).toUpperCase();
    while (taken.has(code));
    const files = await copyOrderFiles(task, code);
    // Sin la línea no hay reserva (disco lleno, sin permiso, Flow no respondió): sus copias quedarían sueltas.
    const dropCopies = () =>
      Promise.all(
        [files.previewFile, ...files.photos.map((photo) => photo.file)]
          .filter(Boolean)
          .map((file) => fs.promises.rm(path.join(ORDERS_DIR, file), { force: true }))
      );
    order = { code, createdAt: new Date().toISOString(), ...built.order, ...files, imageTaskId: task.imageTaskId };
    if (flow) {
      // El pago se crea antes de anotar la reserva: la línea guarda su token, para consultarlo a Flow más tarde.
      let payment;
      try {
        payment = await viaFlow(
          createFlowPayment(flow, {
            code,
            amount: order.price,
            email: order.email,
            subject: 'Amiguito 3D · reserva ' + code,
            baseUrl: flow.siteUrl || 'http://' + request.headers.host
          })
        );
      } catch (error) {
        await dropCopies();
        throw error;
      }
      order = { ...order, payment: 'flow', flowToken: payment.token };
      result = { code, payUrl: payment.payUrl };
    } else {
      // Por transferencia la reserva queda "nueva" y visible: el taller la marca pagada al ver la plata en su cuenta.
      if (method === 'transfer') order = { ...order, payment: 'transfer' };
      result = method === 'transfer' ? { code, transfer: bank, price: order.price } : { code };
    }
    try {
      await withOrdersFile(() => fs.promises.appendFile(ORDERS_FILE, JSON.stringify(order) + '\n', 'utf8'));
    } catch (error) {
      await dropCopies();
      throw error;
    }
    if (flow) {
      payingTasks.set(code, task);
      task.pending = { code, payUrl: result.payUrl, token: order.flowToken };
    } else Object.assign(task, { orderCode: code, payment: method, orderPrice: order.price });
    saved(result);
  } catch (error) {
    if (!error.flow) throw error;
    console.error('Flow: no se pudo crear o revisar el pago. ' + error.message);
    return sendJson(response, 502, {
      error: 'No pudimos iniciar el pago con Flow. Inténtalo de nuevo en unos minutos.'
    });
  } finally {
    saved(null); // si falló: la que espera responde error (si ya se resolvió, no cambia nada)
    task.ordering = null;
  }
  console.log(
    (flow ? 'Reserva por pagar ' : 'Nueva reserva ') +
      order.code +
      ' · ' +
      order.measure +
      (order.finish === 'pintada' ? ' pintada' : '') +
      (order.extrasText ? ' · ' + order.extrasText : '') +
      (order.quantity > 1 ? ' · ' + order.quantity + ' unidades' : '') +
      ' · ' +
      order.photos.length +
      ' foto(s)' +
      (order.previewFile ? '' : ' · SIN COPIA DE LA VISTA PREVIA')
  );
  sendJson(response, 201, result);
  // Con Flow, el 3D se pide recién pagada (markOrderPaid); por transferencia, cuando el taller la marca pagada.
  // Así un pago rechazado, abandonado o que nunca llega no gasta créditos.
  if (!flow && method !== 'transfer') startOrderModel(order.code, order.imageTaskId);
  if (!flow) mailOrder(method === 'transfer' ? { ...order, bank } : order);
}
// Marca los errores de Flow (red caída, 4xx/5xx, JSON raro): el cliente recibe "inténtalo de nuevo", no un 500.
function viaFlow(promise) {
  return promise.catch((error) => {
    error.flow = true;
    throw error;
  });
}
// El aviso por correo va después de responder: si falla, la reserva ya quedó guardada.
function mailOrder(order) {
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

// Copia la vista previa y las fotos a la carpeta de reservas, con el código de la reserva.
// Lo que ya no está se omite: la reserva se guarda igual y el panel lo indica.
async function copyOrderFiles(task, code) {
  await fs.promises.mkdir(ORDERS_DIR, { recursive: true });
  let previewFile = null;
  try {
    await fs.promises.copyFile(task.imagePath, path.join(ORDERS_DIR, code + '-vista.png'));
    previewFile = code + '-vista.png';
  } catch {
    /* sin copia de la vista previa */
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
  return { previewFile, photos };
}

// --- El 3D de cada reserva. Se pide al reservar, desde la vista previa 2D elegida (el servicio la guarda 7 días).
// En pedidos/estados.json queda model3d: { taskId, startedAt, doneAt, failedAt, error, tries }. Las reservas que
// esperan su 3D se revisan cada poco (checkOrderModels) hasta que el modelo queda en pedidos/<código>.glb ---
const MODEL_TRIES = 3;
// Reservas cuyo 3D se está pidiendo: la revisión de cada 15 s no lo pide otra vez mientras llega la respuesta.
const startingModels = new Set();
export async function startOrderModel(code, imageTaskId) {
  if (!imageTaskId || !provider.configured() || startingModels.has(code)) return;
  startingModels.add(code);
  try {
    // La revisión pudo leer la reserva antes de que otro pedido de este 3D se guardara: si ya está en camino, nada.
    const current = (await readJsonFile(STATES_FILE, {}))[code]?.model3d;
    if (current?.taskId && !current.failedAt) return;
    const { taskId } = await provider.startModel(imageTaskId);
    await updateOrderState(code, (state) => ({
      ...state,
      model3d: { taskId, startedAt: new Date().toISOString(), tries: (state.model3d?.tries || 0) + 1 }
    }));
    console.log(provider.name + ': 3D de ' + code + ' en camino.');
  } catch (error) {
    console.error(provider.name + ': no se pudo pedir el 3D de ' + code + '. ' + error.message);
    if (error instanceof ProviderError) alertShop(error);
    // Se reintenta en la próxima revisión, hasta MODEL_TRIES veces.
    // shortcut: si el servicio lo creó pero la respuesta no llegó, el reintento lo cobra dos veces (US$ 0,20); es raro.
    await updateOrderState(code, (state) => ({
      ...state,
      model3d: { error: error.message, failedAt: new Date().toISOString(), tries: (state.model3d?.tries || 0) + 1 }
    })).catch(() => {});
  } finally {
    startingModels.delete(code);
  }
}
// El taller lo vuelve a pedir tras una falla (el servicio guarda la imagen 7 días; después ya no se puede).
export async function retryOrderModel(code, imageTaskId) {
  // Doble clic: el segundo no borra el 3D que el primero acaba de pedir.
  if (startingModels.has(code)) return;
  startingModels.add(code);
  try {
    await updateOrderState(code, (state) =>
      state.model3d?.taskId && !state.model3d.failedAt ? state : { ...state, model3d: { tries: 0 } }
    );
  } finally {
    startingModels.delete(code);
  }
  await startOrderModel(code, imageTaskId);
}
// Revisa las reservas que esperan su 3D: descarga los que terminaron y vuelve a pedir los que fallaron al pedirse.
let checkingModels = null;
export function checkOrderModels() {
  checkingModels ||= reviewOrderModels().finally(() => (checkingModels = null));
  return checkingModels;
}
async function reviewOrderModels() {
  if (!provider.configured()) return;
  // Solo las visibles: las que esperan el pago de Flow no tienen 3D hasta pagarse.
  for (const order of await readOrders()) {
    const job = order.model3d;
    if (!order.imageTaskId || order.hasModel || job?.doneAt) continue;
    if (!job?.taskId && !transferPaid(order)) continue;
    // Sin pedir todavía (pagada con Flow mientras el servidor estaba caído) o falló al pedirse: se pide.
    if (!job?.taskId) {
      if ((job?.tries || 0) < MODEL_TRIES) await startOrderModel(order.code, order.imageTaskId);
      continue;
    }
    if (job.failedAt) continue;
    try {
      const result = await provider.status({ taskId: job.taskId });
      if (result.state === 'failed') {
        console.error(provider.name + ': el 3D de ' + order.code + ' falló. ' + (result.error || ''));
        await updateOrderState(order.code, (state) => ({
          ...state,
          model3d: { ...state.model3d, failedAt: new Date().toISOString(), error: result.error || 'falló' }
        }));
      } else if (result.state === 'done') {
        const file = await fetch(result.url, { signal: AbortSignal.timeout(120_000) });
        if (!file.ok) throw new Error('HTTP ' + file.status);
        await fs.promises.writeFile(path.join(ORDERS_DIR, order.code + '.glb'), Buffer.from(await file.arrayBuffer()));
        await updateOrderState(order.code, (state) => ({
          ...state,
          model3d: { ...state.model3d, doneAt: new Date().toISOString() }
        }));
        console.log(provider.name + ': 3D de ' + order.code + ' listo.');
      }
    } catch (error) {
      console.error(provider.name + ': no se pudo revisar el 3D de ' + order.code + '. ' + error.message);
    }
  }
}

// Todas las reservas, de la más nueva a la más antigua, con su estado, sus fotos válidas y si hay copia del modelo.
// Las que esperan el pago de Flow quedan fuera, salvo con { all: true }.
const payingTasks = new Map(); // código → vista previa, mientras el cliente paga (para no cobrar dos veces)
export async function readOrders({ all = false } = {}) {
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
    if (order && (all || !awaitingPayment(order, states[order.code]))) orders.push(toOrder(order, states[order.code]));
  }
  return orders.reverse();
}
// Una reserva por su código (seguimiento y acciones del panel sobre una sola reserva).
// Arma solo esa reserva: armarlas todas revisaba en el disco el modelo de cada una y frenaba el servidor.
// Si el código se repitiera, vale la última línea, igual que en readOrders.
export async function findOrder(code, { all = false } = {}) {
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
  const state = found && (await readJsonFile(STATES_FILE, {}))[code];
  return found && (all || !awaitingPayment(found, state)) ? toOrder(found, state) : null;
}
// Una con el pago para revisar (monto distinto) sí se ve: el aviso le pide al taller revisarla y marcarla a mano.
function awaitingPayment(order, state) {
  return order.payment === 'flow' && !state?.paidAt && !state?.paymentReview;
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
function modelState(order, state) {
  if (fs.existsSync(path.join(ORDERS_DIR, order.code + '.glb'))) return 'listo';
  if (!order.imageTaskId) return '';
  const job = state?.model3d;
  if (!job?.taskId && !transferPaid({ ...order, status: state?.status || 'nueva' })) return 'pago';
  if (job?.failedAt && (job.taskId || job.tries >= MODEL_TRIES)) return 'error';
  return 'generando';
}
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
    hasModel: fs.existsSync(path.join(ORDERS_DIR, order.code + '.glb')),
    hasPreview: Boolean(order.previewFile) && fs.existsSync(path.join(ORDERS_DIR, order.code + '-vista.png')),
    model3d: state?.model3d || null,
    // listo, generando, error o '' (reservas de antes, sin 3D pedido)
    modelState: modelState(order, state),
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
// Devuelve { changed, previous } para decidir si se avisa al cliente, o { blocked } si volvía a un estado anterior:
// se decide dentro de la fila de guardado, así dos cambios casi juntos no se saltan la regla.
export async function saveOrderState(code, status) {
  let blocked = false;
  const { before } = await updateOrderState(code, (state) => {
    if (!canMoveTo(state.status, status)) {
      blocked = true;
      return state;
    }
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
  return { changed: !blocked && previous !== status, previous, blocked };
}
// Avisa al cliente por correo si el estado realmente cambió a uno de STATUS_MAIL.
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
      // Se marca solo si sigue en el mismo estado que se leyó: si el panel la cambió entre medio, se deja.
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
const PERSONAL_FIELDS = [
  'name',
  'email',
  'phone',
  'address',
  'commune',
  'region',
  'petName',
  'petNotes',
  'notes',
  'baseName',
  'giftTo',
  'giftMessage'
];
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
      // Igual que con las fotos: solo si sigue en el estado que se leyó (el panel pudo cambiarla entre medio).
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
    const files = [order.code + '.glb', order.code + '-vista.png', ...order.photos.map((photo) => photo.file)];
    await Promise.all(files.map((file) => fs.promises.rm(path.join(ORDERS_DIR, file), { force: true })));
  }
  return due.map((order) => ({ code: order.code, status: order.status }));
}

// --- Pago con Flow ---
// Algo que el taller tiene que mirar en Flow (monto distinto, dos pagos por la misma figura): se anota en el estado
// de la reserva (así se avisa una sola vez y no se borra) y llega un correo al taller.
async function reviewPayment(code, detail) {
  let first = false;
  await updateOrderState(code, (state) => {
    if (state.paymentReview) return state;
    first = true;
    return { ...state, paymentReview: new Date().toISOString() };
  });
  if (!first) return;
  console.error('Flow: revisar el pago de ' + code + '. ' + detail);
  sendProviderAlert('pago-revisar', 'Reserva ' + code + '. ' + detail);
}
// Marca pagada una reserva que esperaba a Flow, una sola vez, y recién ahí avisa al taller y al cliente.
// Solo con el monto exacto: un pago por otro valor queda para revisar. Devuelve la reserva pagada, o null.
async function markOrderPaid(code, amount) {
  const order = await findOrder(code, { all: true });
  if (!order || order.payment !== 'flow') return null;
  if (amount !== order.price) {
    await reviewPayment(code, 'Flow cobró $' + amount + ' y la reserva vale $' + order.price + '. No se confirmó.');
    return null;
  }
  let first = false;
  const at = new Date().toISOString();
  await updateOrderState(code, (state) => {
    if (state.paidAt) return state;
    first = true;
    return {
      ...state,
      paidAt: at,
      status: 'pagada',
      updatedAt: at,
      history: [...(state.history || []), { status: 'pagada', at }]
    };
  });
  if (first) {
    console.log('Nueva reserva pagada con Flow: ' + code + '.');
    const task = payingTasks.get(code);
    payingTasks.delete(code);
    // Respaldo del cobro doble: si esta figura ya tenía otra reserva pagada, el taller devuelve uno de los cobros.
    if (task?.paid && task.orderCode !== code)
      await reviewPayment(
        code,
        'La misma figura ya se pagó en la reserva ' + task.orderCode + ': devuelve uno de los cobros.'
      );
    if (task && !task.paid) Object.assign(task, { orderCode: code, paid: true, pending: null });
    mailOrder({ ...order, status: 'pagada' });
    startOrderModel(code, order.imageTaskId);
  }
  return order;
}
// El token llega en el cuerpo (POST de Flow) o en la dirección (si un proxy convirtió el regreso en GET).
async function flowPaymentFromRequest(request) {
  const flow = flowConfig();
  if (!flow) return null;
  const token =
    request.method === 'GET'
      ? new URL(request.url, 'http://x').searchParams.get('token')
      : new URLSearchParams((await readRequestBody(request, 4096)).toString('utf8')).get('token');
  if (!token) return null;
  const payment = await getFlowPayment(flow, token);
  payment.order =
    payment.status === FLOW_STATUS.PAID ? await markOrderPaid(payment.commerceOrder, payment.amount) : null;
  // Rechazado o anulado: la figura deja de estar "en pago", así puede pedir otra vista previa o elegir otra.
  const task = payingTasks.get(payment.commerceOrder);
  if ([FLOW_STATUS.REJECTED, FLOW_STATUS.CANCELLED].includes(payment.status) && task?.pending?.token === token) {
    task.pending = null;
    payingTasks.delete(payment.commerceOrder);
  }
  return payment;
}
// Flow avisa servidor a servidor (POST con el token): se consulta el pago y se responde 200 en menos de 15 s.
export async function handleFlowConfirm(request, response) {
  const payment = await flowPaymentFromRequest(request);
  sendJson(response, payment ? 200 : 400, { ok: Boolean(payment) });
}
// El navegador vuelve de Flow (POST con el token): se consulta el pago y vuelve al creador con el resultado.
// También confirma aquí: con tarjeta el aviso suele llegar antes, pero si se atrasa, el cliente no espera.
// "pago=ok" solo si la reserva quedó de verdad pagada; si Flow cobró pero no calzó, "pago=revisar".
export async function handleFlowReturn(request, response) {
  let target = '/crear.html?pago=fallido';
  try {
    const payment = await flowPaymentFromRequest(request);
    const code = encodeURIComponent(payment?.commerceOrder || '');
    if (payment?.order) target = '/crear.html?pago=ok&codigo=' + code;
    else if (payment?.status === FLOW_STATUS.PAID) target = '/crear.html?pago=revisar&codigo=' + code;
    else if (payment?.status === FLOW_STATUS.PENDING) target = '/crear.html?pago=pendiente&codigo=' + code;
  } catch (error) {
    console.error('Flow: no se pudo revisar un pago al volver. ' + error.message);
    target = '/crear.html?pago=error';
  }
  response.writeHead(303, { location: target, 'cache-control': 'no-store' });
  response.end();
}
// Reservas que nadie pagó: Flow anula el pago a la hora (PAYMENT_TIMEOUT_SECONDS). Pasadas 3 horas se le pregunta a
// Flow antes de borrar nada: si se pagó tarde se confirma; si sigue pendiente (pago en efectivo) se espera, hasta
// 7 días; si quedó para revisar, no se toca. Lo demás se borra con su modelo y sus fotos: para el cliente nunca existió.
const KEEP_PENDING = 7 * DAY;
export async function purgeUnpaidOrders(now = Date.now(), flow = flowConfig()) {
  const limit = PAYMENT_TIMEOUT_SECONDS * 3 * 1000;
  const states = await readJsonFile(STATES_FILE, {});
  const candidates = (await readOrders({ all: true })).filter(
    (order) =>
      awaitingPayment(order, states[order.code]) &&
      !states[order.code]?.paymentReview &&
      now - Date.parse(order.createdAt) > limit
  );
  const stale = [];
  for (const order of candidates) {
    // Sin Flow configurado (claves borradas, SITE_URL faltante) no se puede saber si se pagó: no se borra a ciegas.
    if (!flow && order.flowToken) continue;
    if (flow && order.flowToken) {
      let payment;
      try {
        payment = await getFlowPayment(flow, order.flowToken);
      } catch (error) {
        console.error(
          'Flow: no se pudo revisar el pago de ' + order.code + '; se reintenta en una hora. ' + error.message
        );
        continue;
      }
      if (payment.status === FLOW_STATUS.PAID) {
        await markOrderPaid(order.code, payment.amount);
        continue;
      }
      if (payment.status === FLOW_STATUS.PENDING && now - Date.parse(order.createdAt) < KEEP_PENDING) continue;
    }
    stale.push(order);
  }
  if (!stale.length) return [];
  const codes = new Set(stale.map((order) => order.code));
  await withOrdersFile(async () => {
    const lines = (await fs.promises.readFile(ORDERS_FILE, 'utf8'))
      .split('\n')
      .filter((line) => !codes.has(parseOrderLine(line)?.code));
    await fs.promises.writeFile(ORDERS_FILE + '.tmp', lines.join('\n'), 'utf8');
    await fs.promises.rename(ORDERS_FILE + '.tmp', ORDERS_FILE);
  });
  for (const order of stale) {
    payingTasks.delete(order.code);
    const files = [order.code + '.glb', order.code + '-vista.png', ...order.photos.map((photo) => photo.file)];
    await Promise.all(files.map((file) => fs.promises.rm(path.join(ORDERS_DIR, file), { force: true })));
  }
  return stale.map((order) => order.code);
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
  // Alguien espera su 3D: se revisa ya, sin esperar la próxima vuelta (la respuesta no espera la revisión).
  if (order.modelState === 'generando') checkOrderModels();
  // Campo por campo, a propósito: lo que no está aquí (notas internas, correo, fotos) no sale al cliente.
  sendJson(response, 200, {
    code: order.code,
    createdAt: order.createdAt,
    status: order.status,
    payment: order.payment || '',
    // Mientras espera la transferencia, Mi pedido vuelve a mostrar a dónde transferir.
    transfer: order.payment === 'transfer' && order.status === 'nueva' ? bankDetails() : null,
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
    hasModel: order.hasModel,
    hasPreview: order.hasPreview,
    modelState: order.modelState
  });
}
export async function handleTrackingPreview(request, response) {
  const order = await findTrackedOrder(request, response);
  if (!order) return;
  // Con la marca de agua, como en el creador. El panel del taller la recibe limpia.
  const sent = order.hasPreview && (await sendWatermarked(response, path.join(ORDERS_DIR, order.code + '-vista.png')));
  if (!sent) sendJson(response, 404, { error: 'Esta reserva no tiene vista previa.' });
}
export async function handleTrackingModel(request, response) {
  const order = await findTrackedOrder(request, response);
  if (!order) return;
  const sent =
    order.hasModel && (await sendFile(response, path.join(ORDERS_DIR, order.code + '.glb'), 'model/gltf-binary'));
  if (!sent) sendJson(response, 404, { error: 'Esta reserva no tiene una copia del modelo.' });
}
