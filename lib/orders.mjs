// Reservas: se registran en pedidos/pedidos.jsonl (una por línea) con una copia de la vista previa 2D y de las fotos.
// Al pagar (sin forma de pago, al reservar) se pide el 3D desde esa vista previa; queda en pedidos/<código>.glb
// cuando el servicio lo termina.
// Su estado (nueva, pagada, en fabricación…) se guarda aparte, en pedidos/estados.json, y lo cambia el panel.
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { sendOrderEmails, sendStatusEmail, sendProviderAlert, sendModelFailedAlert } from '../mailer.mjs';
import {
  ORDER_CODE,
  ORDER_STATES,
  STATUS_MAIL,
  PAID_STATES,
  CONTACT_EMAIL,
  readyForModel,
  canMoveTo,
  TRANSFER_DAYS
} from '../js/rules.js';
import {
  ORDERS_DIR,
  loadCatalog,
  provider,
  ORDERS_FILE,
  STATES_FILE,
  DAY,
  HOUR,
  envNumber,
  bankDetails
} from './config.mjs';
import {
  sendJson,
  sendFile,
  readRequestBody,
  readSmallJson,
  readJsonFile,
  updateJsonFile,
  writeFileAtomic,
  clientIp,
  tooManyFailures,
  noteFailure,
  forgiveFailure
} from './http.mjs';
import { buildOrder, asText } from './order-rules.mjs';
import { sendWatermarked } from './watermark.mjs';
import { tasks, PHOTO_LABELS, alertShop } from './previews.mjs';
import { ProviderError } from '../providers/shared.mjs';
import { webpayConfig, createWebpayPayment, settleWebpayPayment, readWebpayReturn, PAY_STATUS } from './webpay.mjs';

// Hasta foto-5: las reservas anteriores al límite de 4 fotos pueden tener cinco.
const PHOTO_FILE = /^F-[0-9A-F]{8}-foto-[1-5]\.(jpg|png|webp)$/;
const trackFailures = new Map();
const webpayFailures = new Map();
// Los tokens de pago que entregó este servidor en el último día: quien vuelve con uno de ellos no pasa por el límite
// de intentos, aunque ya esté confirmado o después haya abierto otro pago por la misma figura.
const issuedTokens = new Map(); // token → cuándo
function rememberToken(token) {
  for (const [old, at] of issuedTokens) {
    if (Date.now() - at < DAY) break; // van en orden de llegada
    issuedTokens.delete(old);
  }
  issuedTokens.set(token, Date.now());
}
// Lo que pedidos.jsonl agrega o reescribe va en fila: si el borrado anual reescribiera el archivo mientras llega una
// reserva nueva, esa línea se perdería.
let ordersQueue = Promise.resolve();
function withOrdersFile(work) {
  const run = ordersQueue.then(work);
  ordersQueue = run.catch(() => {});
  return run;
}

// Registra la reserva en pedidos/pedidos.jsonl y copia la vista previa y las fotos; el modelo llega después como <código>.glb.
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
      code: 'sin-vista',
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
  // Se eligió otra imagen sin que esta pantalla se enterara (respuesta perdida, otra pestaña): otro diseño y precio.
  if (Number.isInteger(body.chosen) && body.chosen !== (task.chosen ?? 0))
    return sendJson(response, 409, {
      code: 'otra-vista',
      error: 'La vista previa elegida es otra. Recarga la página para verla antes de reservar.'
    });
  // Cómo paga: el que eligió, si está disponible; si no, el que haya. Sin ninguno, se reserva y el taller coordina.
  const bank = bankDetails();
  const wanted = asText(body?.payment);
  const online = webpayConfig();
  const method = wanted === 'webpay' && online ? 'webpay' : bank ? 'transfer' : online ? 'webpay' : null;
  // Con Webpay la reserva se guarda "por pagar": no aparece en el panel ni en Mi pedido, ni se avisa por correo,
  // hasta que el pago se confirma (markOrderPaid). Si nadie paga, se borra sola (purgeUnpaidOrders).
  const webpay = method === 'webpay' ? online : null;

  // Dos envíos casi juntos (dos pestañas, un reintento con red lenta) pasarían los dos el control de arriba antes
  // de que el primero termine: se marca al tiro y el segundo espera su turno en vez de crear otra reserva.
  if (task.ordering) {
    // Mientras se guarda la primera, la segunda espera y recibe el mismo código (o el mismo error).
    const result = await task.ordering;
    if (result?.error) return sendJson(response, result.status, { error: result.error });
    return result
      ? sendJson(response, 200, result)
      : sendJson(response, 500, { error: 'No pudimos guardar tu reserva. Inténtalo de nuevo.' });
  }
  let order;
  let saved;
  let result;
  let email = '';
  task.ordering = new Promise((resolve) => (saved = resolve));
  // Un rechazo llega igual a la que espera (otra pestaña, un reintento), con su motivo y no un error genérico.
  const refuse = (status, error) => {
    saved({ status, error });
    return sendJson(response, status, { error });
  };
  try {
    // Ya hay un pago abierto para esta figura (volvió atrás desde Webpay, recargó, otra pestaña). Primero se intenta
    // confirmar: si pagó y no alcanzó a volver al sitio, queda pagada aquí. Si sigue sin pagar, se reutiliza solo
    // mientras el formulario sirve (Webpay da 4 minutos) y la reserva es la misma que se está enviando
    // ahora: con otro tamaño, correo o dirección se abre un pago nuevo, por lo que se ve en pantalla.
    if (webpay && task.pending) {
      // Se copia: al quedar pagada, markOrderPaid borra task.pending.
      const { code, payUrl, token, at, print } = task.pending;
      const payment = await viaWebpay(settleWebpayPayment(webpay, token));
      if (payment.status === PAY_STATUS.PAID) {
        const paid = await markOrderPaid(code, payment.amount);
        result = { code, ...(paid ? { paid: true } : { review: true }) };
      } else if (
        payment.status === PAY_STATUS.PENDING &&
        Date.now() - at < PAY_REUSE_MS &&
        print === JSON.stringify(built.order)
      )
        result = { code, payUrl, token };
      if (result) {
        saved(result);
        return sendJson(response, 200, result);
      }
      task.pending = null;
    }
    // Cada pago nuevo de Webpay deja una reserva "por pagar" con copias de la vista previa y las fotos, que se
    // borran pasada una hora sin pagar: con una sola vista previa, un bot podría repetirlos hasta llenar el disco.
    // Cuentan solo los pagos que se abrieron en la última hora (un Transbank caído no suma).
    if (webpay) {
      task.payTimes = (task.payTimes || []).filter((time) => time > Date.now() - HOUR);
      if (task.payTimes.length >= PAY_TRIES)
        return refuse(429, 'Hiciste muchos intentos de pago seguidos. Espera un rato y vuelve a intentarlo.');
    }
    const all = await readOrders({ all: true });
    // Sin Webpay, cada reserva manda un correo de confirmación a la dirección escrita: un tope de reservas sin pagar
    // recientes por correo, para que nadie use el formulario para llenarle la casilla a otra persona.
    if (!webpay) {
      const key = mailKey(built.order.email);
      const since = Date.now() - UNPAID_WINDOW;
      const unpaid = all.filter(
        (other) =>
          other.payment !== 'webpay' &&
          mailKey(other.email) === key &&
          Date.parse(other.createdAt) > since &&
          !PAID_STATES.includes(other.status) &&
          other.status !== 'cancelada'
      );
      // Más las que se están guardando ahora mismo con el mismo correo (desde otras vistas previas): todas leyeron
      // pedidos.jsonl antes de que la primera escriba.
      if (unpaid.length + (reserving.get(key) || 0) >= UNPAID_ORDERS)
        return refuse(
          409,
          'Ya tienes ' +
            unpaid.length +
            ' reservas sin pagar con este correo. Espera a que confirmemos el pago de alguna o escríbenos a ' +
            CONTACT_EMAIL +
            '.'
        );
      reserving.set(key, (reserving.get(key) || 0) + 1);
      email = key; // el finally la descuenta
    }
    // Un código nuevo que ninguna reserva use: si se repitiera, se pisarían el modelo y las fotos de la otra.
    const taken = new Set(all.map((order) => order.code));
    let code;
    do code = 'F-' + randomUUID().slice(0, 8).toUpperCase();
    while (taken.has(code));
    const files = await copyOrderFiles(task, code);
    // Sin la línea no hay reserva (disco lleno, sin permiso, Webpay no respondió): sus copias quedarían sueltas.
    const dropCopies = () =>
      Promise.all(
        [files.previewFile, ...files.photos.map((photo) => photo.file)]
          .filter(Boolean)
          .map((file) => fs.promises.rm(path.join(ORDERS_DIR, file), { force: true }))
      );
    order = { code, createdAt: new Date().toISOString(), ...built.order, ...files, imageTaskId: task.imageTaskId };
    if (webpay) {
      // El pago se crea antes de anotar la reserva: la línea guarda su token, para confirmarlo o consultarlo después.
      let payment;
      try {
        payment = await viaWebpay(
          createWebpayPayment(webpay, {
            code,
            amount: order.price,
            baseUrl: webpay.siteUrl || 'http://' + request.headers.host
          })
        );
      } catch (error) {
        await dropCopies();
        throw error;
      }
      task.payTimes.push(Date.now());
      rememberToken(payment.token);
      order = { ...order, payment: 'webpay', payToken: payment.token };
      // El navegador va a pagar enviando un formulario a payUrl con ese token (token_ws).
      result = { code, payUrl: payment.payUrl, token: payment.token };
    } else {
      // Por transferencia la reserva queda "nueva" y visible: el taller la marca pagada al ver la plata en su cuenta.
      if (method === 'transfer') order = { ...order, payment: 'transfer' };
      result = method === 'transfer' ? { code, transfer: bank, price: order.price } : { code };
    }
    try {
      await withOrdersFile(async () => {
        // Sin salto final (edición a mano, escritura cortada), la línea nueva se pegaría a la última y se perderían las dos.
        const text = await fs.promises.readFile(ORDERS_FILE, 'utf8').catch(() => '');
        const gap = text && !text.endsWith('\n') ? '\n' : '';
        await fs.promises.appendFile(ORDERS_FILE, gap + JSON.stringify(order) + '\n', 'utf8');
      });
    } catch (error) {
      await dropCopies();
      throw error;
    }
    if (webpay) {
      payingTasks.set(code, task);
      task.pending = {
        code,
        payUrl: result.payUrl,
        token: order.payToken,
        at: Date.now(),
        print: JSON.stringify(built.order)
      };
    } else Object.assign(task, { orderCode: code, payment: method, orderPrice: order.price });
    saved(result);
  } catch (error) {
    if (!error.webpay) throw error;
    console.error('Webpay: no se pudo crear o revisar el pago. ' + error.message);
    return refuse(502, 'No pudimos iniciar el pago con Webpay. Inténtalo de nuevo en unos minutos.');
  } finally {
    saved(null); // si falló: la que espera responde error (si ya se resolvió, no cambia nada)
    task.ordering = null;
    if (email) {
      const left = reserving.get(email) - 1;
      if (left > 0) reserving.set(email, left);
      else reserving.delete(email);
    }
  }
  console.log(
    `${webpay ? 'Reserva por pagar' : 'Nueva reserva'} ${order.code} · ${order.measure}` +
      (order.finish === 'pintada' ? ' pintada' : '') +
      (order.extrasText ? ' · ' + order.extrasText : '') +
      (order.quantity > 1 ? ` · ${order.quantity} unidades` : '') +
      ` · ${order.photos.length} foto(s)` +
      (order.previewFile ? '' : ' · SIN COPIA DE LA VISTA PREVIA')
  );
  sendJson(response, 201, result);
  // Con Webpay, el 3D se pide recién pagada (markOrderPaid); por transferencia o sin forma de pago, cuando el
  // taller la marca pagada. Así un pago rechazado, abandonado o que nunca llega no gasta créditos.
  if (!webpay) mailOrder(method === 'transfer' ? { ...order, bank } : order);
}
// Cuánto se reutiliza un pago abierto: menos que lo que dura el formulario de Webpay (4 minutos en producción, 10 en el
// ambiente de prueba).
const PAY_REUSE_MS = 3 * 60 * 1000;
// Pagos nuevos de Webpay por vista previa en una hora, y reservas sin pagar por correo en 3 días.
const PAY_TRIES = 5;
const UNPAID_ORDERS = 3;
const UNPAID_WINDOW = 3 * 24 * HOUR;
const reserving = new Map(); // correo (mailKey) → reservas sin Webpay que se están guardando en este momento
// El mismo buzón escrito de otra forma: mayúsculas, "+algo" antes de la @ y, en Gmail, los puntos.
function mailKey(email) {
  const [user, domain] = String(email).toLowerCase().split('@');
  const base = user.split('+')[0];
  return domain === 'gmail.com' || domain === 'googlemail.com'
    ? base.replaceAll('.', '') + '@gmail.com'
    : base + '@' + domain;
}
// Marca los errores de Webpay (red caída, 4xx/5xx, JSON raro): el cliente recibe "inténtalo de nuevo", no un 500.
function viaWebpay(promise) {
  return promise.catch((error) => {
    error.webpay = true;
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
        `Reserva ${order.code}: aviso al taller ${mail.shop ? 'enviado' : 'FALLÓ'}, ` +
          `confirmación al cliente ${mail.customer ? 'enviada' : 'FALLÓ'}. ${mail.error || ''}`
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

// --- El 3D de cada reserva. Se pide al pagar (sin forma de pago, al reservar), desde la vista previa 2D elegida (el
// servicio la guarda 7 días; después se sube la copia <código>-vista.png).
// En pedidos/estados.json queda model3d: { taskId, startedAt, doneAt, failedAt, error, tries, alertedAt }. Las reservas
// que esperan su 3D se revisan cada poco (checkOrderModels) hasta que el modelo queda en pedidos/<código>.glb ---
const MODEL_TRIES = 3;
// Espera antes de reintentar: intentos hechos × 5 minutos desde la última falla (5 y 10 min), por si el servicio se cayó un rato.
const MODEL_RETRY_WAIT = 5 * 60_000;
// Pide el 3D con el id de la imagen; si el servicio ya la borró (código 2006, pasados 7 días), sube la copia local.
async function requestModel(code, imageTaskId) {
  try {
    return await provider.startModel(imageTaskId);
  } catch (error) {
    if (error?.code !== 2006) throw error;
    const file = path.join(ORDERS_DIR, code + '-vista.png');
    const image = await fs.promises.readFile(file).catch(() => {
      throw error;
    });
    console.log(
      provider.name + ': la imagen de ' + code + ' venció en el servicio; se pide el 3D desde la copia local.'
    );
    return provider.startModel(
      await provider.uploadImage(new Blob([image], { type: 'image/png' }), code + '-vista.png')
    );
  }
}
// Reservas cuyo 3D se está pidiendo: la revisión de cada 15 s no lo pide otra vez mientras llega la respuesta.
const startingModels = new Set();
export async function startOrderModel(code, imageTaskId) {
  if (!imageTaskId || !provider.configured() || startingModels.has(code)) return;
  startingModels.add(code);
  try {
    // La revisión pudo leer la reserva antes de que otro pedido de este 3D se guardara: si ya está en camino, nada.
    const current = (await readJsonFile(STATES_FILE, {}))[code]?.model3d;
    if (current?.taskId && !current.failedAt) return;
    // Si no se puede escribir (disco lleno), no se pide: sin anotarlo, cada revisión lo pediría y pagaría de nuevo.
    await updateOrderState(code, (state) => state);
    const { taskId } = await requestModel(code, imageTaskId);
    await updateOrderState(code, (state) => ({
      ...state,
      model3d: { taskId, startedAt: new Date().toISOString(), tries: (state.model3d?.tries || 0) + 1 }
    }));
    console.log(provider.name + ': 3D de ' + code + ' en camino.');
  } catch (error) {
    console.error(provider.name + ': no se pudo pedir el 3D de ' + code + '. ' + error.message);
    if (error instanceof ProviderError) alertShop(error);
    // Se reintenta en una revisión siguiente (con espera, ver MODEL_RETRY_WAIT), hasta MODEL_TRIES veces.
    // shortcut: si el servicio lo creó pero la respuesta no llegó, el reintento lo cobra dos veces (US$ 0,20); es raro.
    await updateOrderState(code, (state) => ({
      ...state,
      model3d: { error: error.message, failedAt: new Date().toISOString(), tries: (state.model3d?.tries || 0) + 1 }
    })).catch(() => {});
  } finally {
    startingModels.delete(code);
  }
}
// El taller lo vuelve a pedir tras una falla, sin espera (pasados 7 días, desde la copia local de la vista previa).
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
  // Se llama sin esperar: un error sin atrapar botaría el servidor.
  checkingModels ||= reviewOrderModels()
    .catch((error) => console.error('Revisión del 3D: ' + error.message))
    .finally(() => (checkingModels = null));
  return checkingModels;
}
async function reviewOrderModels() {
  if (!provider.configured()) return;
  // Solo las visibles: las que esperan el pago de Webpay no tienen 3D hasta pagarse.
  for (const order of await readOrders()) {
    const job = order.model3d;
    if (!order.imageTaskId || order.hasModel || job?.doneAt) continue;
    if (!job?.taskId && !readyForModel(order)) continue;
    // Quedó sin 3D (intentos agotados o falló en el servicio): un solo aviso al taller por reserva.
    // Se anota antes de enviar: si anotarlo falla, no se manda (si no, saldría en cada revisión).
    if (order.modelState === 'error' && !job.alertedAt) {
      let marked = false;
      await updateOrderState(order.code, (state) => {
        // La reserva se leyó al empezar la pasada: si el taller ya la reintentó entre medio, no se avisa.
        if (state.model3d?.failedAt !== job.failedAt || state.model3d.alertedAt) return state;
        marked = true;
        return { ...state, model3d: { ...state.model3d, alertedAt: new Date().toISOString() } };
      }).catch(() => (marked = false));
      if (marked)
        sendModelFailedAlert(order.code, job.taskId ? 0 : job.tries, job.error).then((mail) => {
          if (mail.sent) console.log('Aviso al taller: ' + order.code + ' quedó sin 3D.');
          else if (mail.configured) console.error('Aviso de ' + order.code + ' sin 3D: FALLÓ el envío. ' + mail.error);
        });
    }
    // Sin pedir todavía (pagada con Webpay mientras el servidor estaba caído) o falló al pedirse: se pide.
    if (!job?.taskId) {
      const tries = job?.tries || 0;
      const waited = !job?.failedAt || Date.now() - Date.parse(job.failedAt) >= tries * MODEL_RETRY_WAIT;
      if (tries < MODEL_TRIES && waited) await startOrderModel(order.code, order.imageTaskId);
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
        // Se escribe aparte y se renombra: un .glb cortado (reinicio, disco lleno) contaría como modelo listo.
        const glb = path.join(ORDERS_DIR, order.code + '.glb');
        await fs.promises.writeFile(glb + '.tmp', Buffer.from(await file.arrayBuffer()));
        await fs.promises.rename(glb + '.tmp', glb);
        await updateOrderState(order.code, (state) => ({
          ...state,
          model3d: { ...state.model3d, doneAt: new Date().toISOString() }
        }));
        console.log(provider.name + ': 3D de ' + order.code + ' listo.');
      }
    } catch (error) {
      console.error(provider.name + ': no se pudo revisar el 3D de ' + order.code + '. ' + error.message);
      // El servicio ya no conoce esa tarea (otra cuenta, o venció): no va a llegar. Queda fallado, con aviso y reintento.
      if (error instanceof ProviderError && error.status === 404)
        await updateOrderState(order.code, (state) => ({
          ...state,
          model3d: { ...state.model3d, failedAt: new Date().toISOString(), error: error.message }
        })).catch(() => {});
    }
  }
}

// Todas las reservas, de la más nueva a la más antigua, con su estado, sus fotos válidas y si hay copia del modelo.
// Las que esperan el pago de Webpay quedan fuera, salvo con { all: true }.
const payingTasks = new Map(); // código → vista previa, mientras el cliente paga (para no cobrar dos veces)
const sendingShipped = new Set(); // códigos cuyo correo de "va en camino" está saliendo (ver sendShippedMail)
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
  return order.payment === 'webpay' && !state?.paidAt && !state?.paymentReview;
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
function modelState(order, state, hasModel) {
  if (hasModel) return 'listo';
  if (state?.dataDeletedAt) return ''; // borrado anual: ese 3D ya no va a llegar
  if (!order.imageTaskId) return '';
  const job = state?.model3d;
  if (!job?.taskId && !readyForModel({ ...order, status: state?.status || 'nueva' })) return 'pago';
  if (job?.failedAt && (job.taskId || job.tries >= MODEL_TRIES)) return 'error';
  return 'generando';
}
function toOrder(order, state) {
  const photos = (Array.isArray(order.photos) ? order.photos : [])
    .filter((photo) => PHOTO_FILE.test(photo?.file) && photo.file.startsWith(order.code + '-'))
    .map((photo) => ({ file: photo.file, label: PHOTO_LABELS.includes(photo.label) ? photo.label : '?' }));
  const hasModel = fs.existsSync(path.join(ORDERS_DIR, order.code + '.glb'));
  return {
    ...order,
    // Fotos borradas por antigüedad (ver purgeOldPhotos): la reserva sigue, sin ellas.
    photos: state?.photosDeletedAt ? [] : photos,
    photosDeletedAt: state?.photosDeletedAt || null,
    dataDeletedAt: state?.dataDeletedAt || null,
    // Se canceló sola porque no llegó la transferencia (ver expireTransfers).
    expiredAt: state?.expiredAt || null,
    // Webpay cobró algo que el taller tiene que mirar (ver reviewPayment). Solo para el panel.
    paymentReview: state?.paymentReview || null,
    hasModel,
    hasPreview: Boolean(order.previewFile) && fs.existsSync(path.join(ORDERS_DIR, order.code + '-vista.png')),
    model3d: state?.model3d || null,
    // listo, generando, error o '' (reservas de antes, sin 3D pedido)
    modelState: modelState(order, state, hasModel),
    status: ORDER_STATES.includes(state?.status) ? state.status : 'nueva',
    statusUpdatedAt: state?.updatedAt || null,
    // Las reservas anteriores al historial no lo traen: quedan con la lista vacía.
    history: Array.isArray(state?.history) ? state.history : [],
    shipping: state?.shipping || null,
    // Boleta enviada desde el panel (reservas por transferencia): { file, sentAt, mailed }.
    receipt: state?.receipt || null,
    // Cuándo se intentó el correo de "va en camino" que no ha salido (ver sendShippedMail). Con los datos ya borrados no
    // hay a quién reenviarlo.
    shippedMailFailed: (!state?.dataDeletedAt && state?.shippedMailFailed) || null,
    shippedMailSending: sendingShipped.has(order.code),
    // Notas del taller: solo para el panel. Nunca van al seguimiento ni a los correos al cliente.
    internalNotes: state?.notes || ''
  };
}
// Lo que el panel guarda de cada reserva, en pedidos/estados.json:
//   { status, updatedAt, history: [{ status, at }], shipping: { carrier, number }, notes, photosDeletedAt,
//     shippedMailAt, shippedMailFailed, dataDeletedAt, expiryWarnedAt, expiredAt, paymentReview, receipt: { file, sentAt, mailed } }
// Cada cambio modifica una reserva conservando sus otros campos, en fila y sin dejar el archivo a medias
// (updateJsonFile): un archivo dañado no se reemplaza, porque borraría el estado, historial y notas de las demás.
function updateOrderState(code, change) {
  return updateJsonFile(STATES_FILE, (states) => {
    const before = states[code] || {};
    states[code] = change({ ...before });
    return { before, after: states[code] };
  });
}
// La reserva sigue en el estado que se leyó: si el panel la cambió entre medio, la limpieza la deja.
function sameState(state, order) {
  return state.status === order.status && (state.updatedAt || null) === order.statusUpdatedAt;
}
// Reescribe pedidos.jsonl línea por línea (null la quita), en la misma fila que las reservas nuevas.
function rewriteOrders(mapLine) {
  return withOrdersFile(async () => {
    const lines = (await fs.promises.readFile(ORDERS_FILE, 'utf8')).split('\n').map(mapLine);
    await writeFileAtomic(ORDERS_FILE, lines.filter((line) => line !== null).join('\n'));
  });
}
// El modelo, la vista previa, las fotos y la boleta de una reserva: todo lo que empieza con su código. Se busca en el
// disco y no en lo anotado, así una pasada cortada a medias igual los encuentra.
async function removeOrderFiles(code) {
  const files = (await fs.promises.readdir(ORDERS_DIR)).filter((file) => file.startsWith(code));
  await Promise.all(files.map((file) => fs.promises.rm(path.join(ORDERS_DIR, file), { force: true })));
}
function withStatus(state, status, at) {
  return {
    ...state,
    status,
    updatedAt: at,
    history: [...(Array.isArray(state.history) ? state.history : []), { status, at }]
  };
}
// Cambia el estado. Solo si es distinto del actual se anota en el historial y cambia updatedAt.
// Devuelve { changed, previous } para decidir si se avisa al cliente, o { blocked } si volvía a un estado anterior:
// se decide dentro de la fila de guardado, así dos cambios casi juntos no se saltan la regla.
// `base` ({ status, shipping }) es lo que el panel tenía a la vista: si otra cuenta ya cambió el estado (o el envío, que
// va en el correo de "enviada"), no guarda nada y devuelve { conflict: lo guardado }. Sin base, guarda igual.
export async function saveOrderState(code, status, base) {
  let blocked = false;
  let conflict;
  const { before } = await updateOrderState(code, (state) => {
    // Un estado que ya no existe se lee como "nueva", igual que en el panel (ver toOrder).
    const current = ORDER_STATES.includes(state.status) ? state.status : 'nueva';
    const { shipping } = DETAIL_TEXT;
    if (
      base &&
      current !== status &&
      (current !== base.status || (status === 'enviada' && shipping(state.shipping) !== shipping(base.shipping)))
    ) {
      conflict = { status: current, expiredAt: state.expiredAt || null, shipping: state.shipping || null };
      return state;
    }
    // Con los datos ya borrados no hay a quién fabricarle: esa no se retoma.
    if (!canMoveTo(state.status, status, !state.dataDeletedAt && state.expiredAt)) {
      blocked = true;
      return state;
    }
    if (current === status) return state;
    return withStatus({ ...state, expiredAt: undefined }, status, new Date().toISOString());
  });
  if (conflict) return { conflict };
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
// El aviso de "va en camino" sale una sola vez en la vida de la reserva, aunque después se edite el envío: el turno se
// toma en la misma fila de guardado que los demás cambios, así que dos guardados casi juntos no mandan dos correos. Se
// espera el envío, como con la boleta. Queda anotado como fallado desde antes de enviar y hasta que sale: si falla o el
// servidor se corta a medias, el panel lo dice (overdueReason) y guardar el envío lo reintenta. Ese reintento puede
// repetirlo si el servidor de correo lo recibió y se cortó antes de confirmar: no hay cómo saberlo.
export async function sendShippedMail(order, send = sendStatusEmail) {
  const { code } = order;
  let mine = false;
  try {
    await updateOrderState(code, (state) => {
      if (sendingShipped.has(code) || (state.shippedMailAt && !state.shippedMailFailed)) return state;
      mine = true;
      sendingShipped.add(code);
      const at = new Date().toISOString();
      return { ...state, shippedMailAt: at, shippedMailFailed: at };
    });
    if (!mine) return;
    const mail = await send(order, 'enviada');
    if (mail.sent) console.log('Aviso de estado "enviada" enviado al cliente de ' + code + '.');
    else if (mail.configured)
      console.error('Reserva ' + code + ': FALLÓ el aviso de estado "enviada". ' + (mail.error || ''));
    // Sin correo configurado no hay nada que avisar, salvo que ya hubiera fallado uno: ese sigue pendiente.
    if (mail.sent || (!mail.configured && !order.shippedMailFailed))
      await saveOrderDetails(code, { shippedMailFailed: undefined });
  } finally {
    if (mine) sendingShipped.delete(code);
  }
}
// Guarda otros datos de la reserva (la boleta) sin tocar el estado ni su historial.
export async function saveOrderDetails(code, fields) {
  await updateOrderState(code, (state) => ({ ...state, ...fields }));
}
// Guarda las notas o el envío sin pisar lo que otra cuenta (o pestaña) guardó entre medio: `base` es lo que el panel
// tenía cargado, y si ya no es lo guardado, no cambia nada y devuelve { conflict: lo guardado }. Sin base, guarda igual.
const DETAIL_TEXT = {
  notes: (value) => value || '',
  shipping: (value) => (value?.carrier || '') + '\n' + (value?.number || '')
};
export async function saveOrderDetail(code, key, value, base) {
  const text = DETAIL_TEXT[key];
  let result = {};
  await updateOrderState(code, (state) => {
    const current = text(state[key]);
    if (base !== undefined && current !== text(base) && current !== text(value)) {
      result = { conflict: state[key] || (key === 'notes' ? '' : null) };
      return state;
    }
    return { ...state, [key]: value };
  });
  return result;
}

// Transferencias que no llegaron en TRANSFER_DAYS días: se cancelan solas y se avisa al cliente. Así sus datos entran en
// los plazos de borrado de abajo, en vez de quedar para siempre. Desde el día antes el panel la marca (overdueReason) y
// se anota expiryWarnedAt: sin 24 h de aviso no se cancela, tampoco tras tener el servidor detenido o restaurar un
// respaldo, donde una ya pagada puede volver a aparecer como nueva.
export async function expireTransfers(now = Date.now(), send = sendStatusEmail) {
  const expired = [];
  for (const order of await readOrders()) {
    if (order.payment !== 'transfer' || order.status !== 'nueva') continue;
    const age = now - Date.parse(order.createdAt);
    if (!(age >= (TRANSFER_DAYS - 1) * DAY)) continue;
    try {
      let changed = false;
      const at = new Date(now).toISOString();
      await updateOrderState(order.code, (state) => {
        // Se mira de nuevo aquí: el taller pudo marcarla pagada mientras se leían las reservas.
        if (ORDER_STATES.includes(state.status) && state.status !== 'nueva') return state;
        if (!state.expiryWarnedAt) return { ...state, expiryWarnedAt: at };
        if (age < TRANSFER_DAYS * DAY || now - Date.parse(state.expiryWarnedAt) < DAY) return state;
        changed = true;
        return { ...withStatus(state, 'cancelada', at), expiredAt: at };
      });
      if (!changed) continue;
      expired.push(order.code);
      notifyStatusChange({ ...order, expiredAt: at }, 'cancelada', { changed }, send);
    } catch (error) {
      console.error('Transferencias sin pagar: no se pudo cancelar ' + order.code + '. ' + error.message);
    }
  }
  return expired;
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
      let current = true;
      await updateOrderState(order.code, (state) => {
        current = sameState(state, order);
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
      let current = true;
      await updateOrderState(order.code, (state) => {
        current = sameState(state, order);
        if (!current) return state;
        const at = new Date(now).toISOString();
        const kept = { ...state, dataDeletedAt: at, photosDeletedAt: state.photosDeletedAt || at };
        delete kept.notes;
        delete kept.shipping;
        delete kept.receipt;
        return kept;
      });
      if (current) due.push(order);
    } catch (error) {
      console.error('Borrado anual: no se pudo procesar ' + order.code + '. ' + error.message);
    }
  }
  if (!due.length) return [];
  // Los archivos primero: si se corta a medias, los datos que quedan en la línea hacen que la próxima pasada termine.
  for (const order of due) await removeOrderFiles(order.code);
  const codes = new Set(due.map((order) => order.code));
  await rewriteOrders((line) => {
    const order = parseOrderLine(line);
    if (!codes.has(order?.code)) return line;
    for (const field of PERSONAL_FIELDS) if (field in order) order[field] = '';
    // El nombre grabado en la base va también en el resumen de extras.
    if (order.extrasText) order.extrasText = order.extrasText.replace(/ «.*»/, '');
    return JSON.stringify(order);
  });
  return due.map((order) => ({ code: order.code, status: order.status }));
}

// --- Pago con Webpay ---
// Algo que el taller tiene que mirar en Transbank (monto distinto, dos pagos por la misma figura): se anota en el
// estado de la reserva (así se avisa una sola vez y no se borra) y llega un correo al taller.
async function reviewPayment(code, detail) {
  let first = false;
  await updateOrderState(code, (state) => {
    if (state.paymentReview) return state;
    first = true;
    return { ...state, paymentReview: new Date().toISOString() };
  });
  if (!first) return;
  console.error('Webpay: revisar el pago de ' + code + '. ' + detail);
  sendProviderAlert('pago-revisar', 'Reserva ' + code + '. ' + detail);
}
// Marca pagada una reserva que esperaba a Webpay, una sola vez, y recién ahí avisa al taller y al cliente.
// Solo con el monto exacto: un pago por otro valor queda para revisar. Devuelve la reserva pagada, o null.
async function markOrderPaid(code, amount) {
  const order = await findOrder(code, { all: true });
  if (!order || order.payment !== 'webpay') return null;
  if (amount !== order.price) {
    await reviewPayment(code, 'Webpay cobró $' + amount + ' y la reserva vale $' + order.price + '. No se confirmó.');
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
    console.log('Nueva reserva pagada con Webpay: ' + code + '.');
    const task = payingTasks.get(code);
    payingTasks.delete(code);
    // Respaldo del cobro doble: si esta figura ya tenía otra reserva (pagada con Webpay, o por transferencia mientras
    // este pago seguía abierto), el taller revisa y devuelve uno de los cobros.
    if (task?.orderCode && task.orderCode !== code)
      await reviewPayment(
        code,
        'La misma figura ya tiene la reserva ' + task.orderCode + ': si se pagaron las dos, devuelve uno de los cobros.'
      );
    if (task && !task.orderCode) Object.assign(task, { orderCode: code, paid: true });
    if (task?.pending?.code === code) task.pending = null;
    mailOrder({ ...order, status: 'pagada' });
    startOrderModel(code, order.imageTaskId);
  }
  return order;
}
// El pago de esta reserva no resultó (rechazado, anulado o sin tiempo): la figura deja de estar "en pago", así el
// cliente puede reintentar, pedir otra vista previa o elegir otra.
function releasePayment(code) {
  const task = payingTasks.get(code);
  payingTasks.delete(code);
  if (task?.pending?.code === code) task.pending = null;
}
// El navegador vuelve de Webpay, por GET o por POST según el caso (ver readWebpayReturn). Transbank no avisa al
// servidor: si el cliente pagó, el pago se confirma aquí, y vuelve al creador con el resultado.
// "pago=ok" solo si la reserva quedó de verdad pagada; si Webpay cobró pero no calzó, "pago=revisar".
export async function handleWebpayReturn(request, response) {
  let target = '/crear.html?pago=fallido';
  try {
    const params = new URL(request.url, 'http://x').searchParams;
    if (request.method === 'POST')
      for (const [name, value] of new URLSearchParams((await readRequestBody(request, 4096)).toString('utf8')))
        params.set(name, value);
    const back = readWebpayReturn(params);
    const webpay = webpayConfig();
    const ip = clientIp(request);
    // Cada regreso consulta a Transbank (hasta dos veces): un token inventado o un exceso de regresos desde la misma
    // conexión no se consultan. Si alguien pagó y no se pudo confirmar aquí, confirmRecentPayments lo intenta de nuevo.
    // Un token que este servidor entregó hace poco (el cliente vuelve de pagar) se revisa siempre: el límite no
    // puede dejar sin confirmar a quien pagó por compartir la conexión con otros.
    const known = issuedTokens.has(back.token);
    if (
      webpay &&
      back.token &&
      !known &&
      (!/^[\w-]{1,128}$/.test(back.token) || tooManyFailures(webpayFailures, ip, 20))
    )
      target = '/crear.html?pago=error';
    else if (webpay && back.token) {
      // Se anota antes de consultar y se perdona si quedó pagada: consultar espera a Transbank.
      noteFailure(webpayFailures, ip);
      const payment = await settleWebpayPayment(webpay, back.token);
      if (payment.status === PAY_STATUS.PAID) {
        forgiveFailure(webpayFailures, ip);
        const order = await markOrderPaid(payment.commerceOrder, payment.amount);
        target = `/crear.html?pago=${order ? 'ok' : 'revisar'}&codigo=${encodeURIComponent(payment.commerceOrder)}`;
      } else if (payment.status === PAY_STATUS.PENDING) {
        // Volvió de pagar y Transbank todavía no lo resuelve (va lento): puede estar cobrado, así que no se suelta la
        // figura ni se dice que no hubo cobro. confirmRecentPayments lo confirma, y al reintentar se revisa de nuevo.
        target = '/crear.html?pago=error';
      } else releasePayment(payment.commerceOrder);
    } else releasePayment(back.code);
  } catch (error) {
    console.error('Webpay: no se pudo confirmar un pago al volver. ' + error.message);
    target = '/crear.html?pago=error';
  }
  response.writeHead(303, { location: target, 'cache-control': 'no-store' });
  response.end();
}
// Pagó, pero cerró el navegador antes de volver al sitio: Transbank no avisa y anula solo el pago que no se confirma en
// cerca de un minuto (medido: a los 45 s se puede, a los 100 s no). Por eso server.mjs llama esto cada 15 s. Pedir la
// confirmación mientras el cliente todavía está pagando no molesta a Webpay: responde que aún no y el pago sigue.
const CONFIRM_FOR = 15 * 60 * 1000; // el formulario dura 4 minutos (10 en el ambiente de prueba)
const FORM_EXPIRED = 11 * 60 * 1000;
let confirming = null;
export function confirmRecentPayments(now = Date.now(), webpay = webpayConfig()) {
  // Se llama sin esperar: un error sin atrapar botaría el servidor.
  confirming ||= settleRecent(now, webpay)
    .catch((error) => console.error('Webpay: no se pudieron revisar los pagos abiertos. ' + error.message))
    .finally(() => (confirming = null));
  return confirming;
}
async function settleRecent(now, webpay) {
  if (!webpay) return;
  const states = await readJsonFile(STATES_FILE, {});
  const open = (await readOrders({ all: true })).filter(
    (order) =>
      order.payToken && awaitingPayment(order, states[order.code]) && now - Date.parse(order.createdAt) <= CONFIRM_FOR
  );
  // Todos a la vez: en fila, con Transbank lento, a los últimos se les pasaba el minuto.
  await Promise.all(
    open.map(async (order) => {
      try {
        const payment = await settleWebpayPayment(webpay, order.payToken);
        if (payment.status === PAY_STATUS.PAID) await markOrderPaid(order.code, payment.amount);
        // Venció o lo rechazaron y el cliente no volvió por el sitio (usó "atrás"): puede cambiar la imagen otra vez.
        else if (payment.status === PAY_STATUS.REJECTED) releasePayment(order.code);
        // El formulario ya venció (dura 10 minutos como máximo) aunque Transbank lo siga dando por iniciado: también
        // puede cambiar la imagen. payingTasks se conserva, para avisar al taller si igual se pagaran dos.
        else if (now - Date.parse(order.createdAt) > FORM_EXPIRED) {
          const task = payingTasks.get(order.code);
          if (task?.pending?.code === order.code) task.pending = null;
        }
      } catch (error) {
        console.error('Webpay: no se pudo revisar el pago de ' + order.code + '. ' + error.message);
      }
    })
  );
}
// Reservas que nadie pagó: en Webpay el cliente tiene minutos para pagar. Pasada una hora se consulta por
// última vez antes de borrar nada: si resulta pagada, se confirma (Transbank ya no suele dejar, ver arriba); si quedó
// para revisar, no se toca. Lo demás se borra con sus fotos: para el cliente nunca existió.
const UNPAID_AFTER = 60 * 60 * 1000;
export async function purgeUnpaidOrders(now = Date.now(), webpay = webpayConfig()) {
  // Con estados.json dañado esto falla (readJsonFile lo daría por vacío): todas parecerían sin pagar y se borrarían.
  const states = await updateJsonFile(STATES_FILE, (current) => current);
  const candidates = (await readOrders({ all: true })).filter(
    (order) => awaitingPayment(order, states[order.code]) && now - Date.parse(order.createdAt) > UNPAID_AFTER
  );
  const stale = [];
  for (const order of candidates) {
    if (order.payToken) {
      // Sin Webpay configurado (claves borradas, SITE_URL faltante) no se puede saber si se pagó: no se borra a
      // ciegas. Pasados 8 días ya no hay a quién preguntar (Transbank guarda el estado 7): se borra como no pagada.
      if (!webpay && now - Date.parse(order.createdAt) < 8 * DAY) continue;
      if (!webpay) {
        stale.push(order);
        continue;
      }
      let payment;
      try {
        payment = await settleWebpayPayment(webpay, order.payToken);
      } catch (error) {
        console.error(
          'Webpay: no se pudo revisar el pago de ' + order.code + '; se reintenta en una hora. ' + error.message
        );
        continue;
      }
      if (payment.status === PAY_STATUS.PAID) {
        await markOrderPaid(order.code, payment.amount);
        continue;
      }
    }
    stale.push(order);
  }
  if (!stale.length) return [];
  // Los archivos primero: si se corta a medias, la reserva sigue anotada y la próxima pasada termina.
  for (const order of stale) {
    releasePayment(order.code);
    await removeOrderFiles(order.code);
  }
  const codes = new Set(stale.map((order) => order.code));
  await rewriteOrders((line) => (codes.has(parseOrderLine(line)?.code) ? null : line));
  return stale.map((order) => order.code);
}

// --- Seguimiento para clientes: con el código de la reserva y el correo con que se hizo ---
async function findTrackedOrder(request, response) {
  const ip = clientIp(request);
  const body = await readSmallJson(request);
  if (tooManyFailures(trackFailures, ip, 20)) {
    sendJson(response, 429, { error: 'Demasiados intentos. Espera unos minutos.' });
    return null;
  }
  // Cada búsqueda cuenta como fallida desde ya y se perdona si encuentra la reserva: buscarla espera al disco, y si
  // se anotara después, muchas búsquedas simultáneas pasarían todas con el contador en cero.
  noteFailure(trackFailures, ip);
  // JSON dañado, vacío o que no es un objeto: no es un intento de adivinar un código, pero igual cuenta como fallido.
  if (!body || typeof body !== 'object') {
    sendJson(response, 400, { error: 'No pudimos leer la búsqueda. Recarga la página e inténtalo de nuevo.' });
    return null;
  }
  let code = asText(body?.code).trim().toUpperCase();
  if (/^[0-9A-F]{8}$/.test(code)) code = 'F-' + code;
  const email = asText(body?.email).trim().toLowerCase();
  const order = email ? await findOrder(code) : null;
  if (!order || String(order.email).trim().toLowerCase() !== email) {
    sendJson(response, 404, {
      error:
        'No encontramos una reserva con ese código y correo. Revisa que estén escritos igual que en el correo de confirmación.'
    });
    return null;
  }
  forgiveFailure(trackFailures, ip);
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
