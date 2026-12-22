// Demo de GitHub Pages: ahí no hay servidor, así que este archivo hace de servidor dentro del navegador.
// Responde las mismas rutas /api que server.mjs, con las mismas reglas de reserva (lib/order-rules.mjs), y guarda
// todo en este navegador (localStorage). No se genera nada con Tripo (la vista previa y el 3D son siempre los de muestra), no se cobra
// y no se envían correos. Solo se carga en GitHub Pages (ver api.js); el sitio con servidor no lo usa.
import { buildOrder, readOrderExtras, overdueReason, cleanText, cleanNote, EMAIL_FORMAT } from '../lib/order-rules.mjs';
import { ORDER_STATES, MAX_PREVIEWS, transferPaid, readyForModel, canMoveTo, TRANSFER_DAYS } from './rules.js';

const KEY = 'amiguito-demo-datos';
const SAMPLE_MODEL = 'assets/models/sample-figure.glb';
const SAMPLE_PHOTO = 'assets/images/corgi-photo.jpg';
const SAMPLE_PREVIEW = 'assets/images/vista-previa-muestra.png';
// Datos inventados: solo para mostrar cómo se ve el pago por transferencia.
const BANK = {
  bank: 'Banco Ejemplo',
  accountType: 'Cuenta corriente',
  number: '00-000-00000-00',
  holder: 'AMIGUITO 3D (demo)',
  rut: '11.111.111-1',
  email: 'contacto.amiguito3D@gmail.com'
};
// Plazos de ejemplo para que el panel muestre reservas atrasadas.
const LIMITS = { newHours: 24, paidHours: 168 };
const GENERATE_MS = 6000;
// El 3D de una reserva "tarda" esto en quedar listo, como el del servicio real.
const MODEL_MS = 20000;
const DEMO_LOGIN = { user: 'demo', password: 'demo' };

const realFetch = globalThis.fetch.bind(globalThis);
let catalog;

function load() {
  try {
    const data = JSON.parse(localStorage.getItem(KEY));
    if (data?.orders) return data;
  } catch {
    /* datos dañados: se parte de nuevo */
  }
  return null;
}
function save(data) {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    // Sin espacio (fotos grandes): se guarda sin las fotos de las vistas previas.
    for (const task of Object.values(data.tasks)) task.photos = [];
    localStorage.setItem(KEY, JSON.stringify(data));
  }
}
const daysAgo = (days) => new Date(Date.now() - days * 86400_000).toISOString();

// Reservas de ejemplo para que el panel no parta vacío.
function seed() {
  const data = { orders: [], states: {}, contacts: [], tasks: {} };
  const examples = [
    [
      'F-1A2B3C4D',
      5,
      'nueva',
      {
        size: 'M',
        name: 'Carla Rojas',
        email: 'carla@ejemplo.cl',
        region: 'Valparaíso',
        commune: 'Viña del Mar',
        address: 'Calle Falsa 123',
        phone: '+56 9 1234 5678',
        payment: 'transfer'
      },
      { petName: 'Toby', species: 'perro' }
    ],
    [
      'F-5E6F7A8B',
      3,
      'pagada',
      {
        size: 'L',
        finish: 'pintada',
        base: 'base-nombre',
        baseName: 'Luna',
        name: 'Diego Muñoz',
        email: 'diego@ejemplo.cl',
        region: 'Valparaíso',
        commune: 'Viña del Mar',
        address: 'Calle Falsa 123',
        phone: '+56 9 1234 5678',
        payment: 'webpay'
      },
      { petName: 'Luna', species: 'gato' }
    ],
    [
      'F-9C0D1E2F',
      12,
      'enviada',
      {
        size: 'S',
        format: 'alcancia',
        name: 'Fernanda Soto',
        email: 'fernanda@ejemplo.cl',
        region: 'Valparaíso',
        commune: 'Viña del Mar',
        address: 'Calle Falsa 123',
        phone: '+56 9 1234 5678',
        payment: 'transfer'
      },
      { petName: 'Rocky', species: 'perro' }
    ],
    [
      'F-3A4B5C6D',
      1,
      'nueva',
      {
        size: 'XL',
        style: 'animado',
        name: 'Javier Pérez',
        email: 'javier@ejemplo.cl',
        region: 'Valparaíso',
        commune: 'Viña del Mar',
        address: 'Calle Falsa 123',
        phone: '+56 9 1234 5678',
        gift: true,
        giftTo: 'Mi mamá',
        giftMessage: 'Para que Max te acompañe siempre.'
      },
      { petName: 'Max', species: 'perro' }
    ]
  ];
  for (const [code, days, status, body, task] of examples) {
    const { order } = buildOrder(catalog, body, task);
    const createdAt = daysAgo(days);
    data.orders.push({
      code,
      createdAt,
      ...order,
      ...(body.payment && { payment: body.payment }),
      previewFile: code + '-vista.png',
      photos: [{ file: SAMPLE_PHOTO, label: 'Front' }]
    });
    const history = [{ status: 'nueva', at: createdAt }];
    if (status === 'pagada' || status === 'enviada') history.push({ status: 'pagada', at: daysAgo(days - 1) });
    if (status === 'enviada') history.push({ status: 'enviada', at: daysAgo(days - 4) });
    data.states[code] = {
      status,
      updatedAt: history.at(-1).at,
      history,
      ...(history[1] && { paidAt: history[1].at }),
      ...(status === 'enviada' && { shipping: { carrier: 'Starken', number: '123456789' } })
    };
  }
  data.contacts.push({
    at: daysAgo(2),
    name: 'Paula Díaz',
    email: 'paula@ejemplo.cl',
    message: '¿Hacen figuras de conejos? Tengo fotos de mi conejita y me encantaría una.'
  });
  return data;
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}
const model = () => realFetch(SAMPLE_MODEL);
const preview = () => realFetch(SAMPLE_PREVIEW);
// El 3D parte con la reserva pagada, como en el servidor.
const modelReady = (order, state) =>
  readyForModel(order) && Date.now() - new Date(state.paidAt || order.createdAt).getTime() >= MODEL_MS;
// Estilo, formato y base de la vista previa, validados como en el servidor.
function lookOptions(get) {
  const extras = readOrderExtras(catalog, {
    format: get('format') || '',
    style: get('style') || '',
    base: get('base') || '',
    baseName: get('baseName') || ''
  });
  return extras.error
    ? extras
    : { format: extras.format, style: extras.style, base: extras.base, baseName: extras.baseName };
}
// Como el servidor: una reserva por pagar con Webpay no existe hasta que se paga.
function visible(order, state) {
  return order.payment !== 'webpay' || state?.paidAt;
}
function toOrder(data, order) {
  const state = data.states[order.code] || {};
  const full = {
    ...order,
    photosDeletedAt: null,
    dataDeletedAt: null,
    hasPreview: true,
    status: ORDER_STATES.includes(state.status) ? state.status : 'nueva',
    statusUpdatedAt: state.updatedAt || null,
    history: state.history || [],
    shipping: state.shipping || null,
    receipt: state.receipt || null,
    internalNotes: state.notes || ''
  };
  // Como en el servidor, una transferencia que no llega en 7 días se cancela sola.
  const expiresAt = new Date(order.createdAt).getTime() + TRANSFER_DAYS * 24 * 60 * 60 * 1000;
  if (full.payment === 'transfer' && full.status === 'nueva' && Date.now() >= expiresAt) {
    const at = new Date(expiresAt).toISOString();
    Object.assign(full, { status: 'cancelada', statusUpdatedAt: at, expiredAt: at });
    full.history = [...full.history, { status: 'cancelada', at }];
  }
  const hasModel = modelReady(full, state);
  const modelState = hasModel ? 'listo' : readyForModel(full) ? 'generando' : 'pago';
  return { ...full, hasModel, modelState, overdue: overdueReason(full, LIMITS) };
}
function setState(data, code, status) {
  const state = (data.states[code] ||= {});
  const changed = state.status !== status;
  const at = new Date().toISOString();
  Object.assign(state, { status, updatedAt: at, history: [...(state.history || []), { status, at }] });
  if (status === 'pagada') state.paidAt ||= at;
  return changed;
}
function findTracked(data, body) {
  let code = String(body?.code || '')
    .trim()
    .toUpperCase();
  if (/^[0-9A-F]{8}$/.test(code)) code = 'F-' + code;
  const email = String(body?.email || '')
    .trim()
    .toLowerCase();
  const order = data.orders.find((item) => item.code === code && visible(item, data.states[code]));
  return order && order.email.toLowerCase() === email ? toOrder(data, order) : null;
}
const NOT_FOUND_TRACK =
  'No encontramos una reserva con ese código y correo. Revisa que estén escritos igual que en el correo de confirmación.';
const SESSION = 'amiguito-demo-panel';
const loggedIn = () => sessionStorage.getItem(SESSION) === '1';

// Las fotos de la vista previa, achicadas, para verlas luego en el panel sin llenar el almacenamiento.
async function shrink(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 480 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.7);
  } catch {
    return SAMPLE_PHOTO;
  }
}

async function handle(method, path, options) {
  catalog ||= await realFetch('data/catalog.json').then((response) => response.json());
  const data = load() || seed();
  const body = typeof options?.body === 'string' ? JSON.parse(options.body) : options?.body;
  const route = method + ' ' + path;

  if (route === 'GET /api/pass') return json(200, { pass: 'demo' });
  if (route === 'GET /api/health') return json(200, { ok: true, ready: true, writable: true });
  if (route === 'GET /api/site') return json(200, { phone: '', payments: { webpay: true, transfer: true } });

  if (route === 'POST /api/generate') {
    const id = crypto.randomUUID();
    const photos = [];
    const labels = body.getAll('image_label');
    for (const [index, file] of body.getAll('images').entries())
      photos.push({ file: await shrink(file), label: labels[index] || 'Front' });
    const options = lookOptions((name) => body.get(name));
    if (options.error) return json(400, { error: options.error });
    data.tasks[id] = {
      startedAt: Date.now(),
      options,
      images: [options],
      attempts: 1,
      petName: cleanText(body.get('petName'), 40),
      species: body.get('species') || '',
      petNotes: cleanText(body.get('notes'), 300),
      photos
    };
    save(data);
    return json(202, { id });
  }
  let match = path.match(/^\/api\/status\/(.+)$/);
  if (method === 'GET' && match) {
    const task = data.tasks[match[1]];
    if (!task) return json(404, { error: 'No se encontró esta generación en el estudio.' });
    const elapsed = Date.now() - task.startedAt;
    if (elapsed >= GENERATE_MS)
      return json(200, {
        status: 'done',
        imageReady: true,
        attempts: task.attempts,
        options: task.options,
        images: task.images || [task.options],
        chosen: task.chosen ?? (task.images || [task.options]).length - 1
      });
    return json(200, { status: 'generating', progress: Math.round((elapsed / GENERATE_MS) * 100) });
  }
  if (method === 'GET' && /^\/api\/image\//.test(path)) return preview();
  match = path.match(/^\/api\/again\/(.+)$/);
  if (method === 'POST' && match) {
    const task = data.tasks[match[1]];
    if (!task) return json(404, { error: 'Esta vista previa ya no está disponible. Empieza de nuevo.' });
    if (task.orderCode) return json(409, { error: 'Este amiguito ya está reservado.' });
    if (task.attempts >= MAX_PREVIEWS)
      return json(429, { error: 'Ya generaste ' + MAX_PREVIEWS + ' vistas previas de este amiguito.' });
    const options = lookOptions((name) => body?.[name]);
    if (options.error) return json(400, { error: options.error });
    Object.assign(task, { options, attempts: task.attempts + 1, startedAt: Date.now() });
    task.images = [...(task.images || []), options];
    task.chosen = task.images.length - 1;
    save(data);
    return json(202, { id: match[1], attempts: task.attempts });
  }

  if (route === 'POST /api/order') {
    const task = data.tasks[body?.taskId];
    if (!task || Date.now() - task.startedAt < GENERATE_MS)
      return json(409, {
        code: 'sin-vista',
        error: 'La vista previa ya no está disponible. Genérala de nuevo para reservar.'
      });
    const built = buildOrder(catalog, { ...body, ...task.options }, task);
    if (built.error) return json(400, { error: built.error });
    const payment = body.payment === 'webpay' ? 'webpay' : 'transfer';
    // Misma figura: misma reserva (como el servidor, que no crea dos ni cobra dos veces).
    const existing = task.orderCode && data.orders.find((order) => order.code === task.orderCode);
    const code = existing?.code || 'F-' + crypto.randomUUID().slice(0, 8).toUpperCase();
    if (!existing) {
      data.orders.push({
        code,
        createdAt: new Date().toISOString(),
        ...built.order,
        payment,
        previewFile: code + '-vista.png',
        photos: task.photos.length ? task.photos : [{ file: SAMPLE_PHOTO, label: 'Front' }]
      });
      task.orderCode = code;
      save(data);
    }
    const order = existing || data.orders.at(-1);
    if (order.payment === 'webpay') {
      if (data.states[code]?.paidAt) return json(200, { code, paid: true });
      return json(201, { code, payUrl: 'demo-webpay.html?codigo=' + code + '&monto=' + order.price });
    }
    return json(201, { code, transfer: BANK, price: order.price });
  }
  match = path.match(/^\/api\/choose\/(.+)$/);
  if (method === 'POST' && match) {
    const task = data.tasks[match[1]];
    const options = task?.images?.[Number(body?.index)];
    if (!options) return json(400, { error: 'No encontramos esa vista previa.' });
    Object.assign(task, { options, chosen: Number(body.index) });
    save(data);
    return json(200, { chosen: task.chosen, options });
  }
  // Lo usa demo-webpay.html: el "pago" que en el sitio real se confirma con Webpay.
  match = path.match(/^\/api\/demo\/pagar\/(F-[0-9A-F]{8})$/);
  if (method === 'POST' && match) {
    if (!data.orders.some((order) => order.code === match[1])) return json(404, { error: 'No existe esa reserva.' });
    setState(data, match[1], 'pagada');
    save(data);
    return json(200, { ok: true });
  }

  if (route === 'POST /api/tracking') {
    const order = findTracked(data, body);
    if (!order) return json(404, { error: NOT_FOUND_TRACK });
    return json(200, {
      ...order,
      payment: order.payment || '',
      transfer: order.payment === 'transfer' && order.status === 'nueva' ? BANK : null,
      finish: order.finish || 'blanco',
      quantity: order.quantity || 1
    });
  }
  if (route === 'POST /api/tracking/model')
    return findTracked(data, body)?.hasModel ? model() : json(404, { error: NOT_FOUND_TRACK });
  if (route === 'POST /api/tracking/preview')
    return findTracked(data, body) ? preview() : json(404, { error: NOT_FOUND_TRACK });

  if (route === 'POST /api/contact') {
    const name = cleanText(body?.name, 80);
    const email = cleanText(body?.email, 120);
    const message = cleanNote(body?.message, 1000);
    if (!name) return json(400, { error: 'Escribe tu nombre.' });
    if (!EMAIL_FORMAT.test(email)) return json(400, { error: 'Revisa tu correo: lo usaremos para responderte.' });
    if (!message) return json(400, { error: 'Escribe tu mensaje.' });
    data.contacts.push({ at: new Date().toISOString(), name, email, message });
    save(data);
    return json(201, { ok: true });
  }

  if (route === 'POST /api/admin/login') {
    if (body?.user !== DEMO_LOGIN.user || body?.password !== DEMO_LOGIN.password)
      return json(401, { error: 'Usuario o clave incorrectos. En la demo son "demo" y "demo".' });
    sessionStorage.setItem(SESSION, '1');
    return json(200, { ok: true });
  }
  if (route === 'POST /api/admin/logout') {
    sessionStorage.removeItem(SESSION);
    return json(200, { ok: true });
  }
  if (path.startsWith('/api/admin/')) {
    if (!loggedIn()) return json(401, { error: 'Tu sesión de administrador no está activa. Ingresa de nuevo.' });
    if (route === 'GET /api/admin/orders')
      return json(200, {
        orders: data.orders
          .filter((order) => visible(order, data.states[order.code]))
          .map((order) => toOrder(data, order))
          .reverse(),
        states: ORDER_STATES,
        previews: { month: Object.keys(data.tasks).length, creditsEach: 5 }
      });
    if (route === 'GET /api/admin/services')
      return json(200, {
        services: ['tripo', 'webpay', 'mail', 'disk'].map((id) => ({ id, state: 'ok', detail: 'Ejemplo de la demo.' }))
      });
    if (route === 'GET /api/admin/contact')
      return json(200, {
        contacts: data.contacts.map((contact, index) => ({ ...contact, id: String(index) })).reverse()
      });
    match = path.match(/^\/api\/admin\/contact\/(\d+)$/);
    if (method === 'POST' && match) {
      const contact = data.contacts[Number(match[1])];
      if (!contact) return json(404, { error: 'No existe ese mensaje.' });
      contact.replied = Boolean(body?.replied);
      save(data);
      return json(200, { replied: contact.replied });
    }
    if (method === 'GET' && /^\/api\/admin\/model\//.test(path)) return model();
    match = path.match(/^\/api\/admin\/orders\/(F-[0-9A-F]{8})\/(status|shipping|notes|receipt)$/);
    if (method === 'POST' && match) {
      const [, code, kind] = match;
      if (!data.orders.some((order) => order.code === code)) return json(404, { error: 'No existe esa reserva.' });
      const state = (data.states[code] ||= {});
      let result;
      if (kind === 'status') {
        if (!ORDER_STATES.includes(body?.status)) return json(400, { error: 'Estado no válido.' });
        if (!canMoveTo(state.status, body.status))
          return json(409, { error: 'Una reserva no puede volver a un estado anterior.' });
        result = { code, status: body.status, changed: setState(data, code, body.status) };
      } else if (kind === 'receipt') {
        // En la demo no se guarda el archivo ni se envía nada: solo queda anotado.
        const order = toOrder(
          data,
          data.orders.find((item) => item.code === code)
        );
        if (order.payment !== 'transfer' || !transferPaid(order))
          return json(409, { error: 'La boleta se envía solo en reservas por transferencia que ya están pagadas.' });
        state.receipt = {
          file: code + '-boleta.pdf',
          name: cleanText(body?.name, 120),
          sentAt: new Date().toISOString(),
          mailed: true
        };
        result = { code, receipt: state.receipt, mail: 'sent' };
      } else if (kind === 'shipping') {
        state.shipping = { carrier: cleanText(body?.carrier, 60), number: cleanText(body?.number, 60) };
        result = { code, shipping: state.shipping };
      } else {
        state.notes = cleanNote(body?.notes, 1000);
        result = { code, notes: state.notes };
      }
      save(data);
      return json(200, result);
    }
  }
  return json(404, { error: 'No encontrado.' });
}

// Todo pedido a /api pasa por aquí; lo demás (páginas, imágenes, el visor 3D) sigue a la red.
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  const at = url.pathname.indexOf('/api/');
  if (url.origin !== location.origin || at < 0) return realFetch(input, options);
  await new Promise((resolve) => setTimeout(resolve, 150)); // un respiro, como la red
  return handle((options?.method || 'GET').toUpperCase(), url.pathname.slice(at), options);
};

// Una franja arriba avisa que es una demo, con cómo entrar al panel y cómo volver a empezar.
function showBar() {
  const bar = document.createElement('div');
  bar.className = 'demo-bar';
  bar.setAttribute('role', 'note');
  bar.append('Demo: no se envía ni se cobra nada. Panel: usuario y clave «demo». ');

  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = 'Reiniciar demo';
  reset.addEventListener('click', () => {
    if (!window.confirm('¿Borrar las reservas y mensajes de la demo y volver a empezar?')) return;
    localStorage.removeItem(KEY);
    indexedDB.deleteDatabase('amiguito-creador'); // el borrador del creador
    sessionStorage.removeItem(SESSION);
    location.reload();
  });
  bar.append(reset);
  document.body.prepend(bar);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showBar);
else showBar();
