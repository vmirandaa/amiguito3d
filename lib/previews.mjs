// Vistas previas: recibe las fotos y las opciones (estilo, formato, base), pide al servicio una imagen 2D de la pieza,
// informa el avance y entrega la imagen lista. El 3D se genera recién al pagar (sin forma de pago, al reservar;
// ver orders.mjs).
// Las vistas previas viven en memoria (se pierden al reiniciar el servidor); las reservas no.
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { ProviderError } from '../providers/shared.mjs';
import {
  MAX_PHOTOS,
  MAX_PHOTO_MB,
  MAX_PHOTO_BYTES,
  MAX_PREVIEWS,
  PHOTO_TYPES,
  SPECIES_LABELS,
  ANGLE_LABELS,
  LINK
} from '../js/rules.js';
import { PHOTO_TMP, HOUR, DAY, ORDERS_DIR, provider, envNumber, loadCatalog } from './config.mjs';
import { sendJson, readRequestBody, readSmallJson, clientIp, forgetOlderThan } from './http.mjs';
import { sendWatermarked } from './watermark.mjs';
import { checkPass } from './pass.mjs';
import { passesTurnstile, TURNSTILE_ERROR } from './turnstile.mjs';
import { TAIL_OPTIONS, cleanText, tailSummary, readOrderExtras } from './order-rules.mjs';
import { buildPrompt } from './prompts.mjs';
import { sendProviderAlert } from '../mailer.mjs';

// Aviso al taller cuando el servicio 3D falla por la cuenta (no por las fotos): sin créditos o clave inválida; o
// cuando no responde (caído, sin red) y lleva así más de una hora, sin ninguna vista previa que empezara bien entre
// medio. Como mucho uno cada 6 horas por tipo, guardado en memoria (se reinicia con el servidor). Nunca se espera:
// el cliente recibe su respuesta sin depender del correo. Devuelve si se mandó a preparar un aviso.
const ALERT_EVERY = 6 * HOUR;
const DOWN_FOR = HOUR;
const lastAlert = new Map();
let downSince = null;
// Una vista previa empezó bien: el servicio volvió.
export function providerWorked() {
  downSince = null;
}
export function alertShop(error, now = Date.now(), send = sendProviderAlert) {
  let kind = error?.code === 2010 ? 'sin-creditos' : [2, 1002].includes(error?.code) ? 'clave-invalida' : '';
  // Sin código del servicio = no hubo respuesta (o llegó una página de error en vez de la respuesta de Tripo).
  if (!kind && error instanceof ProviderError && !Number.isFinite(error.code)) {
    downSince ??= now;
    if (now - downSince >= DOWN_FOR) kind = 'caido';
  }
  if (!kind || now - (lastAlert.get(kind) ?? -Infinity) < ALERT_EVERY) return false;
  lastAlert.set(kind, now);
  const detail = kind === 'caido' ? 'Falla desde ' + new Date(downSince).toLocaleString('es-CL') + '. ' : '';
  send(kind, detail + error.message).then((mail) => {
    if (!mail.configured) console.warn('Aviso al taller (' + kind + '): sin correo configurado, no se envió.');
    else if (mail.sent) console.log('Aviso al taller (' + kind + ') enviado.');
    else console.error('Aviso al taller (' + kind + '): FALLÓ el envío. ' + (mail.error || ''));
  });
  return true;
}

// Vistas previas en curso o listas, por id. orders.mjs las lee para registrar la reserva.
export const tasks = new Map();
const PHOTO_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

// El tipo real de la foto según sus primeros bytes (el que declara el navegador se puede falsear), o '' si no es
// JPG, PNG ni WEBP.
export async function photoType(blob) {
  const head = Buffer.from(await blob.slice(0, 12).arrayBuffer());
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}
// Ángulos que puede traer cada foto ('?' si no se sabe).
export const PHOTO_LABELS = ['?', ...Object.keys(ANGLE_LABELS)];

// Las vistas previas que nadie reservó se olvidan, junto con sus fotos, después de 24 horas.
const PREVIEW_TTL = DAY;
setInterval(() => {
  for (const [id, task] of tasks) {
    if (Date.now() - task.createdAt < PREVIEW_TTL) continue;
    fs.rmSync(path.join(PHOTO_TMP, id), { recursive: true, force: true });
    tasks.delete(id);
  }
}, HOUR).unref();

// Cada vista previa consume créditos. Límites (0 = sin límite):
// - PREVIEW_LIMIT_PER_HOUR y PREVIEW_LIMIT_PER_DAY: por conexión.
// - PREVIEW_DAILY_BUDGET: total del sitio en 24 horas, para acotar el gasto aunque lleguen muchas visitas.
// Los conteos viven en memoria: se reinician si se reinicia el servidor.
const previewLog = new Map();
const previewTotal = [];
function previewLimitReached(ip) {
  const now = Date.now();
  forgetOlderThan(previewLog, now - DAY);
  const recent = previewLog.get(ip) || [];
  while (previewTotal.length && previewTotal[0] <= now - DAY) previewTotal.shift();
  const perHour = envNumber('PREVIEW_LIMIT_PER_HOUR', 6);
  const perDay = envNumber('PREVIEW_LIMIT_PER_DAY', 15);
  const budget = envNumber('PREVIEW_DAILY_BUDGET', 100);
  if (budget > 0 && previewTotal.length >= budget)
    return 'Hoy ya se generaron muchas vistas previas. Vuelve a intentarlo mañana o escríbenos y te ayudamos.';
  if (perDay > 0 && recent.length >= perDay)
    return 'Ya generaste varias vistas previas hoy. Vuelve a intentarlo mañana.';
  if (perHour > 0 && recent.filter((time) => time > now - HOUR).length >= perHour)
    return 'Ya generaste varias vistas previas hace poco. Vuelve a intentarlo en un rato.';
  return '';
}
// Anota una vista previa y devuelve cómo deshacerla si no empezó: undo(false) devuelve solo el cupo del sitio, que
// existe para acotar los créditos (si no, envíos vacíos gratis lo agotarían para todos); undo(true) devuelve además
// el intento de la conexión.
function notePreview(ip) {
  const now = Date.now();
  const times = previewLog.get(ip) || [];
  times.push(now);
  previewLog.set(ip, times);
  previewTotal.push(now);
  return (ownToo) => {
    // La lista vigente: forgetOlderThan la cambia por una copia cuando entra otra solicitud.
    const own = previewLog.get(ip) || [];
    if (ownToo && own.includes(now)) own.splice(own.lastIndexOf(now), 1);
    previewTotal.splice(previewTotal.lastIndexOf(now), 1);
  };
}

// --- Registro de vistas previas para el resumen del panel: una línea ({ at, mode }) por cada una que empezó,
// sin IP ni datos personales. Un archivo por mes (pedidos/vistas-previas-2026-11.jsonl): el panel lee solo el
// del mes en curso, que no crece sin límite ---
function previewsFile(date = new Date()) {
  const month = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
  return path.join(ORDERS_DIR, 'vistas-previas-' + month + '.jsonl');
}
// Si no se puede escribir, la vista previa sigue igual.
function logPreview(mode) {
  const line = JSON.stringify({ at: new Date().toISOString(), mode: mode || '' }) + '\n';
  fs.promises
    .mkdir(ORDERS_DIR, { recursive: true })
    .then(() => fs.promises.appendFile(previewsFile(), line, 'utf8'))
    .catch((error) => console.error('No se pudo anotar la vista previa en el registro: ' + error.message));
}
// Vistas previas iniciadas en el mes en curso (hora del servidor).
export async function countPreviewsThisMonth() {
  try {
    const text = await fs.promises.readFile(previewsFile(), 'utf8');
    return text.split('\n').filter((line) => line.trim()).length;
  } catch {
    return 0;
  }
}

export async function handleGenerate(request, response) {
  if (!provider.configured())
    return sendJson(response, 503, { error: 'El estudio todavía no está conectado al servicio de generación 3D.' });
  const ip = clientIp(request);
  // El límite por visitante va antes del pase: un bot que ya llegó al tope no sigue llenando la lista de pases usados.
  const limitMessage = previewLimitReached(ip);
  if (limitMessage) {
    request.resume();
    return sendJson(response, 429, { error: limitMessage });
  }
  // El pase va en un encabezado: se revisa antes de leer las fotos, así un envío automático no consume nada.
  const passProblem = checkPass(request.headers['x-amiguito-pass']);
  if (passProblem) {
    request.resume();
    if (passProblem !== 'too-fast') console.warn('Vista previa rechazada (' + passProblem + ') desde ' + ip);
    return sendJson(response, 403, {
      error: 'No pudimos validar la página. Recárgala e inténtalo de nuevo.',
      code: 'pass',
      reason: passProblem
    });
  }
  // Se cuenta apenas pasa los límites: si se contara después de leer las fotos, muchas solicitudes al mismo
  // tiempo pasarían todas la revisión antes de que se cuente la primera y superarían el tope diario.
  const undoNote = notePreview(ip);
  // Después de contarla, porque espera a Cloudflare. Una comprobación falsa le cuenta a esa conexión; sin ninguna (un
  // bloqueador) no, para que pueda desactivarlo y seguir.
  if (!(await passesTurnstile(request))) {
    undoNote(!request.headers['x-amiguito-turnstile']);
    request.resume();
    return sendJson(response, 403, TURNSTILE_ERROR);
  }
  let started = false;
  const upload = { refund: false };
  await uploadSlot();
  try {
    started = await startPreview(request, response, ip, upload);
  } finally {
    releaseUploadSlot();
    // Si no empezó, el cupo del sitio se devuelve siempre; el intento de la conexión, solo si falló el servicio 3D.
    // Una subida cortada, vencida o con fotos que no sirven le cuenta a ella: si no, ocupar los turnos de subida a
    // propósito con envíos lentos no costaba nada.
    if (!started) undoNote(upload.refund);
  }
}
// Fotos que se procesan a la vez. Cada subida ocupa en memoria varias veces lo que pesa mientras se lee y se envía
// al servicio 3D: 30 subidas juntas llegaron a 3,8 GB. Las demás esperan su turno sin leerse (quedan en la red).
const UPLOAD_SLOTS = 3;
const UPLOAD_READ_MS = 120_000;
let uploading = 0;
const uploadQueue = [];
function uploadSlot() {
  if (uploading < UPLOAD_SLOTS) {
    uploading += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => uploadQueue.push(resolve));
}
// El turno pasa directo a la que espera: así ninguna nueva se cuela entre medio.
function releaseUploadSlot() {
  const next = uploadQueue.shift();
  if (next) next();
  else uploading -= 1;
}

// El formulario con las fotos, o null si no se puede leer. Va aparte para que el cuerpo crudo se pueda liberar
// apenas se separa en campos, y no siga en memoria mientras las fotos suben al servicio 3D.
async function readForm(request) {
  // Una subida tiene 2 minutos desde que le toca el turno (esperarlo no cuenta): alcanza para unos MB en una conexión
  // móvil lenta, y un envío a goteo no retiene un turno de subida por más que eso.
  const timer = setTimeout(() => request.destroy(new Error('Subida de fotos demasiado lenta.')), UPLOAD_READ_MS);
  // Las fotos llegan ya achicadas por el navegador; el margen cubre el resto del formulario.
  const rawBody = await readRequestBody(request, MAX_PHOTOS * MAX_PHOTO_BYTES + 1024 * 1024).finally(() =>
    clearTimeout(timer)
  );
  const formRequest = new Request('http://127.0.0.1/api/generate', {
    method: 'POST',
    headers: { 'content-type': request.headers['content-type'] || '' },
    body: rawBody,
    duplex: 'half'
  });
  return formRequest.formData().catch(() => null);
}
// Lee las fotos y empieza la vista previa en el servicio 3D. Devuelve true solo si el servicio la aceptó.
async function startPreview(request, response, ip, upload) {
  const incoming = await readForm(request);
  if (!incoming) {
    sendJson(response, 400, { error: 'No pudimos leer las fotos. Recarga la página e inténtalo de nuevo.' });
    return false;
  }
  // Campo trampa: está oculto para las personas, así que solo un programa lo llena.
  if (String(incoming.get('website') || '').trim()) {
    console.warn('Vista previa rechazada (campo trampa) desde ' + ip);
    return sendJson(response, 400, { error: 'No se pudo iniciar la vista previa.' });
  }
  const images = incoming.getAll('images').filter((item) => typeof item.arrayBuffer === 'function');
  if (images.length < 1 || images.length > MAX_PHOTOS)
    return sendJson(response, 400, { error: 'Selecciona entre una y ' + MAX_PHOTOS + ' imágenes.' });
  const types = [];
  for (const image of images) {
    if (image.size > MAX_PHOTO_BYTES)
      return sendJson(response, 413, { error: 'Cada imagen puede pesar hasta ' + MAX_PHOTO_MB + ' MB.' });
    const type = await photoType(image);
    if (!PHOTO_TYPES.includes(type))
      return sendJson(response, 400, { error: 'Las imágenes deben ser JPG, PNG o WEBP.' });
    types.push(type);
  }
  // El creador ya no pregunta qué animal es (el servicio lo reconoce en la foto); si llega, se valida.
  const species = Object.hasOwn(SPECIES_LABELS, String(incoming.get('species'))) ? String(incoming.get('species')) : '';
  const petName = cleanText(incoming.get('petName'), 40);
  // Va en el correo de confirmación de la reserva (ver LINK en order-rules.mjs).
  if (LINK.test(petName))
    return sendJson(response, 400, { error: 'El nombre de tu mascota no puede llevar enlaces ni direcciones web.' });
  const petNotes = cleanText(incoming.get('notes'), 300);
  const tail = TAIL_OPTIONS.includes(String(incoming.get('tail'))) ? String(incoming.get('tail')) : '';
  const tailNotes = tail === 'not-visible' ? cleanText(incoming.get('tailNotes'), 120) : '';
  const petDetails = [tailSummary(tail, tailNotes), petNotes].filter(Boolean).join('. ');
  const labels = incoming.getAll('image_label').map((value) => String(value));
  const options = readPreviewOptions((name) => incoming.get(name));
  if (options.error) return sendJson(response, 400, { error: options.error });
  const id = randomUUID();
  const photoDir = path.join(PHOTO_TMP, id);
  const photos = [];
  const providerPhotos = [];
  let ref;
  // Si algo falla antes de que el servicio acepte (disco lleno, servicio caído), la carpeta se borra al tiro:
  // la limpieza de 24 h solo recorre las vistas previas que sí empezaron.
  try {
    await fs.promises.mkdir(photoDir, { recursive: true });
    for (let index = 0; index < images.length; index += 1) {
      const image = images[index];
      const photoName = 'foto-' + (index + 1) + '.' + PHOTO_EXT[types[index]];
      const label = PHOTO_LABELS.includes(labels[index]) ? labels[index] : '?';
      // La foto se guarda y se envía tal como llegó (un Blob), sin copiarla otra vez en memoria.
      await fs.promises.writeFile(path.join(photoDir, photoName), image.stream());
      photos.push({ file: photoName, label });
      providerPhotos.push({ blob: image, filename: photoName, label });
    }
    ref = await provider.start({ photos: providerPhotos, prompt: buildPrompt({ species, ...options }) });
  } catch (error) {
    fs.rmSync(photoDir, { recursive: true, force: true });
    if (!(error instanceof ProviderError)) throw error;
    upload.refund = true;
    console.error(provider.name + ': no se pudo iniciar una vista previa. ' + error.message);
    sendJson(response, error.status === 429 ? 429 : 502, { error: error.userMessage });
    alertShop(error);
    return false;
  }
  providerWorked();
  logPreview(ref.mode);
  tasks.set(id, {
    provider: provider.id,
    ref,
    state: 'waiting',
    species,
    petName,
    petNotes: petDetails,
    photos,
    photoDir,
    options,
    attempts: 1,
    createdAt: Date.now()
  });
  sendJson(response, 202, { id });
  return true;
}

// Estilo, formato y base de la vista previa, validados contra data/catalog.json (como en la reserva).
function readPreviewOptions(get) {
  const extras = readOrderExtras(loadCatalog(), {
    format: get('format') || '',
    style: get('style') || '',
    base: get('base') || '',
    baseName: get('baseName') || ''
  });
  if (extras.error) return extras;
  return { format: extras.format, style: extras.style, base: extras.base, baseName: extras.baseName };
}

// Ya reservada, o con un pago de Webpay abierto: no se puede cambiar su imagen. Devuelve el aviso, o ''.
function lockedReason(task) {
  if (task.orderCode || task.ordering) return 'Este amiguito ya está reservado.';
  return task.pending
    ? 'Tienes un pago abierto en Webpay para este amiguito. Termínalo o anúlalo, o espera unos minutos para cambiar la imagen.'
    : '';
}

// Otra imagen con las mismas fotos (ya subidas al servicio) y, si cambió algo, con las opciones nuevas. Hasta
// MAX_PREVIEWS por creación, contando la primera; también cuentan para los límites por conexión y del sitio.
export async function handleAgain(id, request, response) {
  // El cuerpo se lee primero: entre las revisiones y marcar 'asking' no puede haber esperas, o dos pasarían juntas.
  const body = await readSmallJson(request);
  const task = tasks.get(id);
  if (!task) return sendJson(response, 404, { error: 'Esta vista previa ya no está disponible. Empieza de nuevo.' });
  const locked = lockedReason(task);
  if (locked) return sendJson(response, 409, { error: locked });
  if (task.state !== 'done' && task.state !== 'failed')
    return sendJson(response, 409, { error: 'Espera a que termine la vista previa en curso.' });
  if (task.attempts >= MAX_PREVIEWS)
    return sendJson(response, 429, { error: 'Ya generaste ' + MAX_PREVIEWS + ' vistas previas de este amiguito.' });
  const options = readPreviewOptions((name) => body?.[name]);
  if (options.error) return sendJson(response, 400, { error: options.error });
  const ip = clientIp(request);
  const limitMessage = previewLimitReached(ip);
  if (limitMessage) return sendJson(response, 429, { error: limitMessage });
  const undoNote = notePreview(ip);
  const previous = task.state;
  // Ninguna otra pide al mismo tiempo. Mientras el servicio no acepte, task.ref es todavía el de la imagen anterior:
  // handleStatus no lo consulta (la daría por lista y la nueva, ya pagada, se perdería).
  task.state = 'asking';
  try {
    task.ref = await provider.again({
      fileToken: task.ref.fileToken,
      prompt: buildPrompt({ species: task.species, ...options })
    });
  } catch (error) {
    undoNote(true); // falló el servicio: no le cuenta a esa conexión, igual que al generar la primera
    task.state = previous;
    if (!(error instanceof ProviderError)) throw error;
    console.error(provider.name + ': no se pudo pedir otra vista previa. ' + error.message);
    alertShop(error);
    return sendJson(response, error.status === 429 ? 429 : 502, { error: error.userMessage });
  }
  providerWorked();
  logPreview(task.ref.mode);
  Object.assign(task, { state: 'waiting', options, attempts: task.attempts + 1, downloadFailures: 0, error: '' });
  sendJson(response, 202, { id, attempts: task.attempts });
}

// Pregunta al servicio cómo va la vista previa. Cuando está lista, descarga la imagen y la guarda junto a las fotos:
// así la página y la reserva no dependen de cuánto dure el enlace del servicio.
export async function handleStatus(id, response) {
  const task = tasks.get(id);
  if (!task) return sendJson(response, 404, { error: 'No se encontró esta vista previa en el estudio.' });
  const done = () => ({
    status: 'done',
    imageReady: true,
    attempts: task.attempts,
    options: task.imageOptions,
    // Todas las que salieron bien, para elegir entre ellas; chosen es la que se reservaría.
    images: (task.images || []).map((image) => image.options),
    chosen: task.chosen ?? 0
  });
  if (task.state === 'failed')
    return sendJson(response, 200, {
      status: 'failed',
      error: task.error || 'La vista previa falló.',
      attempts: task.attempts
    });
  if (task.state === 'done') return sendJson(response, 200, done());
  if (task.state === 'asking') return sendJson(response, 200, { status: 'waiting', attempts: task.attempts });
  if (!provider.configured())
    return sendJson(response, 503, { error: 'No hay una clave de generación configurada en el servidor.' });
  // Una consulta a la vez por vista previa (dos pestañas con el mismo borrador): la otra espera la misma respuesta,
  // así no se descarga ni se escribe la misma imagen dos veces.
  task.statusCheck ||= checkTask(task).finally(() => (task.statusCheck = null));
  const result = await task.statusCheck;
  sendJson(response, 200, result.status === 'done' ? done() : { ...result, attempts: task.attempts });
}
// Pregunta al servicio por la vista previa y, si está lista, descarga la imagen. Devuelve el estado para el navegador.
async function checkTask(task) {
  // Si esta falla pero hay otra buena, la tarea sigue lista con esa: se puede reservar y, al recargar, se recupera.
  const failedState = () => (task.images?.length ? 'done' : 'failed');
  const result = await provider.status(task.ref);
  if (result.state === 'failed') {
    task.state = failedState();
    task.error = result.error || 'El servicio no pudo crear la vista previa.';
    return { status: 'failed', error: task.error };
  }
  if (result.state !== 'done') {
    task.state = result.state;
    return { status: task.state, progress: result.progress };
  }
  try {
    const imageResponse = await fetch(result.url, { signal: AbortSignal.timeout(120_000) });
    if (!imageResponse.ok) throw new Error('HTTP ' + imageResponse.status);
    // Un nombre por intento: el navegador no muestra la imagen anterior guardada en su caché.
    const imagePath = path.join(task.photoDir, 'vista-' + task.attempts + '.png');
    await fs.promises.writeFile(imagePath, Buffer.from(await imageResponse.arrayBuffer()));
    // La reserva usa la última imagen que salió bien, con las opciones con que se pidió.
    Object.assign(task, { imagePath, imageTaskId: task.ref.taskId, imageOptions: task.options, state: 'done' });
    task.images = [...(task.images || []), { imagePath, imageTaskId: task.ref.taskId, options: task.options }];
    task.chosen = task.images.length - 1;
    return { status: 'done' };
  } catch (error) {
    console.error(provider.name + ': no se pudo descargar la vista previa lista. ' + error.message);
    // La imagen ya está pagada en el servicio: la próxima consulta reintenta. Solo tras 3 fallos se da por perdida.
    task.downloadFailures = (task.downloadFailures || 0) + 1;
    if (task.downloadFailures < 3) return { status: 'downloading' };
    task.state = failedState();
    task.error = 'La vista previa se generó, pero no se pudo descargar. Inténtalo de nuevo.';
    return { status: 'failed', error: task.error };
  }
}

// ?n= entrega una de las anteriores (para elegir entre ellas); sin n, la elegida.
export async function handleImage(id, response, n = null) {
  const task = tasks.get(id);
  const file = n === null ? task?.imagePath : task?.images?.[Number(n)]?.imagePath;
  if (!file) return sendJson(response, 404, { error: 'La vista previa todavía no está disponible.' });
  // Con la marca de agua grabada: la imagen que se puede copiar o capturar lleva el logo.
  if (!(await sendWatermarked(response, file)))
    sendJson(response, 404, { error: 'La vista previa ya no está disponible.' });
}

// Elige cuál de las vistas previas ya generadas se reserva (y se arma en 3D). No cuesta nada: ya están hechas.
export async function handleChoose(id, request, response) {
  // El cuerpo se lee primero, como en handleAgain: una reserva que parta en esa espera se quedaría con otra imagen.
  const body = await readSmallJson(request);
  const task = tasks.get(id);
  if (!task) return sendJson(response, 404, { error: 'Esta vista previa ya no está disponible. Empieza de nuevo.' });
  const locked = lockedReason(task);
  if (locked) return sendJson(response, 409, { error: locked });
  const index = Number(body?.index);
  const image = Number.isInteger(index) ? task.images?.[index] : null;
  if (!image) return sendJson(response, 400, { error: 'No encontramos esa vista previa.' });
  Object.assign(task, {
    imagePath: image.imagePath,
    imageTaskId: image.imageTaskId,
    imageOptions: image.options,
    chosen: index
  });
  sendJson(response, 200, { chosen: index, options: image.options });
}
