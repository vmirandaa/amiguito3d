// Tarjetas de reservas. Cada una se dibuja una sola vez al cargar: buscar, filtrar o cambiar un estado solo la
// muestra, la oculta o ajusta lo que cambió, así lo escrito sin guardar (notas, envío) nunca se pierde.
// En la lista va una cartita resumida por reserva; su "Vista detallada" abre la tarjeta completa en una ventana.
// La tarjeta completa vive aparte (fuera de la página mientras está cerrada), con lo escrito sin guardar intacto.
import {
  formatPrice,
  figureText,
  addressLine,
  SPECIES_LABELS,
  STATE_LABELS,
  STATUS_MAIL,
  readyForModel,
  canMoveTo,
  RECEIPT_MAX_BYTES,
  RECEIPT_ACCEPT
} from '../rules.js';
import { el, setMessage, PHONE_QUERY } from '../dom.js';
import { DEMO, requestJson } from '../api.js';
import { boardMessage, field, shortDate, postOrder, endSessionOn401 } from './shared.js';
import { photoThumb } from './photos.js';
// La imagen que el cliente eligió (en la demo, la de muestra).
const previewSrc = (order) => (DEMO ? 'assets/images/vista-previa-muestra.png' : '/api/admin/preview/' + order.code);
import { openModel, downloadModel } from './model.js';

const ordersBox = document.querySelector('#admin-orders');
// código → { order, card, select, shippingBox, carrier, number, notes }
const cards = new Map();
const emptyLine = el('p', { className: 'admin-empty', hidden: true });
const SHIPPING_STATES = ['pagada', 'fabricacion', 'enviada'];

// --- La vista detallada: la tarjeta completa de una reserva, en una ventana sobre la lista ---
const detailDialog = document.querySelector('#order-dialog');
const detailTitle = document.querySelector('#order-dialog-title');
const detailBody = document.querySelector('#order-dialog-body');
const detailHead = document.querySelector('#order-dialog-head');
const detailState = document.querySelector('#order-dialog-state');
const board = document.querySelector('#admin-board');
// Dónde estaba la lista al abrir la vista detallada como sección (celular), para volver ahí.
let listScroll = 0;
// El aviso del panel pasa a la barra de la ventana mientras está abierta (detrás quedaría tapado) y vuelve a su lugar
// al cerrarla. En esa barra, fija arriba, también va el selector de estado: siempre a mano aunque se baje por la ficha.
const messageSpot = document.createComment('aviso del panel');
boardMessage.before(messageSpot);
let openEntry = null;
let openedByPointer = false;
// La vista detallada queda en la dirección (#reserva-<código>), como un paso más del historial: el gesto o el botón
// "atrás" del celular vuelven a la lista en vez de salir del panel, y al recargar (F5) se abre la misma reserva.
const detailHash = (code) => '#reserva-' + code;
function openDetail(entry, event) {
  if (window.location.hash !== detailHash(entry.order.code))
    window.history.pushState({ reserva: entry.order.code }, '', detailHash(entry.order.code));
  openEntry = entry;
  // event.detail es 0 cuando el botón se apretó con el teclado.
  openedByPointer = Boolean(event?.detail);
  detailTitle.textContent = (entry.order.petName || 'Sin nombre') + ', ' + entry.order.code;
  detailState.replaceChildren(entry.select);
  detailHead.append(boardMessage);
  detailBody.replaceChildren(entry.card);
  applyFolds(entry);
  // En el celular, una sección aparte del panel en vez de una ventana encima (en el iPhone, la ventana daba problemas
  // con el foco y el desplazamiento): la lista se oculta y la reserva se ve como una página más. Así queda hasta
  // cerrarla, aunque se gire el teléfono. En pantallas más anchas, ventana sobre la lista.
  const asPage = phoneScreen.matches;
  // Antes de ocultar la lista: al ocultarla la página se acorta y se pierde la altura.
  if (asPage && !board.classList.contains('is-detail')) listScroll = window.scrollY;
  detailDialog.classList.toggle('is-page', asPage);
  board.classList.toggle('is-detail', asPage);
  if (asPage) {
    detailDialog.show();
    window.scrollTo({ top: 0, behavior: 'instant' });
  } else detailDialog.showModal();
}
export function closeDetail() {
  if (detailDialog.open) detailDialog.close();
}
detailDialog.addEventListener('close', () => {
  // Ya se abrió otra (con "adelante" del navegador): esta cerrada no tiene nada que deshacer.
  if (detailDialog.open) return;
  const tile = openEntry?.summary.box;
  const code = openEntry?.order.code;
  if (board.classList.contains('is-detail')) {
    board.classList.remove('is-detail');
    // De vuelta a la lista, a la altura donde estaba. Si se cerró para ir a otra vista (Mensajes), no.
    const hash = window.location.hash;
    if (!hash || hash === detailHash(code)) window.scrollTo({ top: listScroll, behavior: 'instant' });
  }
  openEntry = null;
  // Cerrada con "Volver al panel", Esc o un clic afuera, la dirección sigue en su #reserva-…: se deshace ese paso del
  // historial (si se llegó por el enlace o recargando no hay paso, y solo se quita). Cerrada con "atrás", ya cambió.
  if (code && window.location.hash === detailHash(code)) {
    if (window.history.state?.reserva === code) window.history.back();
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  messageSpot.after(boardMessage);
  detailBody.replaceChildren();
  detailState.replaceChildren();
  // El foco vuelve al botón "Vista detallada". Si el filtro ocultó la cartita mientras estaba abierta (o la lista se
  // volvió a dibujar), ese botón ya no está: el foco va al filtro en vez de perderse al inicio de la página.
  if (!tile || tile.hidden || !tile.isConnected) document.querySelector('#admin-filter').focus();
  // Abierta con el mouse: con el foco de vuelta en su botón la cartita quedaba abierta, tapando la fila de abajo.
  else if (openedByPointer && tile.contains(document.activeElement)) document.activeElement.blur();
});
document.querySelector('#order-close').addEventListener('click', closeDetail);
// "Atrás" (o "adelante") del navegador: abre o cierra la vista detallada según la dirección.
window.addEventListener('popstate', openDetailFromHash);
export function openDetailFromHash() {
  const entry = window.location.hash.startsWith('#reserva-') && cards.get(window.location.hash.slice(9));
  if (entry) {
    if (openEntry !== entry) {
      closeDetail();
      openDetail(entry);
    }
  } else closeDetail();
}
// Se cierra al hacer clic fuera de la ventana, solo si el clic también empezó afuera: al seleccionar texto de una nota
// y soltar fuera, el clic llega a la ventana y la cerraba.
let pressedOutside = false;
const outside = (event) => {
  const box = detailDialog.getBoundingClientRect();
  return (
    event.target === detailDialog &&
    (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)
  );
};
detailDialog.addEventListener('pointerdown', (event) => (pressedOutside = outside(event)));
detailDialog.addEventListener('click', (event) => pressedOutside && outside(event) && closeDetail());

// Reservas cuyo 3D se está armando: una sola consulta cada 15 s para todas, hasta que llega o falla.
const watching = new Map();
let watchTimer = null;
function watchModel(code, update) {
  watching.set(code, update);
  watchTimer ||= setInterval(checkModels, 15_000);
}
async function checkModels() {
  // Solo las que ya se vigilaban al preguntar: la respuesta no sabe de una que se marcó pagada mientras venía.
  const asked = [...watching];
  const data = watching.size
    ? await requestJson('/api/admin/orders', {}, 'No se pudo revisar el 3D.').catch(() => null)
    : null;
  for (const [code, update] of asked) {
    if (watching.get(code) !== update) continue;
    const fresh = data?.orders?.find((item) => item.code === code);
    if (!data) break;
    // 'pago': se canceló antes de que se alcanzara a pedir; no hay nada que reintentar.
    const state = fresh?.hasModel
      ? 'listo'
      : ['generando', 'pago'].includes(fresh?.modelState)
        ? fresh.modelState
        : 'error';
    if (state === 'generando') continue;
    watching.delete(code);
    if (fresh) update(state);
  }
  if (!watching.size) {
    clearInterval(watchTimer);
    watchTimer = null;
  }
}

// onStatusChange: se llama después de cada cambio de estado, para poner al día el resumen y los filtros.
export function renderCards(orders, states, onStatusChange) {
  closeDetail();
  cards.clear();
  watching.clear();
  ordersBox.replaceChildren(...orders.map((order) => buildCard(order, states, onStatusChange)), emptyLine);
}
// Reordena las tarjetas ya dibujadas sin rehacerlas: lo escrito en sus campos se mantiene.
export function arrangeCards(compare) {
  const sorted = [...cards.values()].sort((a, b) => compare(a.order, b.order));
  ordersBox.replaceChildren(...sorted.map((entry) => entry.summary.box), emptyLine);
}
export function clearCards() {
  closeDetail();
  cards.clear();
  watching.clear();
  ordersBox.replaceChildren();
}
// Deja a la vista solo las reservas de visibleCodes; si no queda ninguna, el aviso que corresponde.
export function showCards(visibleCodes, total) {
  for (const [code, entry] of cards) entry.summary.box.hidden = !visibleCodes.has(code);
  emptyLine.hidden = visibleCodes.size > 0;
  emptyLine.textContent = total
    ? 'No hay reservas que coincidan con el filtro o la búsqueda.'
    : 'Todavía no hay reservas. Aparecerán aquí cuando alguien reserve su figura.';
}

// --- Lo escrito sin guardar: { código: { notes, notesBase, shipping: { carrier, number }, shippingBase } } ---
// Cada dato va con su base: lo guardado cuando se empezó a escribir. El servidor la compara al guardar, y si otra cuenta
// lo cambió entre medio no lo pisa. order.notesBase y order.shippingBase existen solo si la base ya no es lo cargado.
// Se lee de los campos y se compara con lo guardado. Sirve para "Actualizar" (que vuelve a dibujar las tarjetas)
// y para el reingreso cuando la sesión vence.
function shippingChanged(entry) {
  const saved = entry.order.shipping || {};
  return entry.carrier.value !== (saved.carrier || '') || entry.number.value !== (saved.number || '');
}
function detailBase(order, kind) {
  const base = order[kind + 'Base'];
  return base !== undefined ? base : kind === 'notes' ? order.internalNotes || '' : order.shipping || null;
}
// Guarda la nota o el envío y deja la reserva al día. Si otra cuenta (o pestaña) lo cambió entre medio, no lo pisa:
// lanza un aviso con lo que hay guardado. Lo escrito sigue en su campo, y guardar de nuevo lo reemplaza a sabiendas.
async function postDetail(order, kind, value) {
  let conflict = null;
  const payload = { ...(kind === 'notes' ? { notes: value } : value), base: detailBase(order, kind) };
  const result = await postOrder(order, kind, payload, 'No se pudo guardar.').catch((error) => {
    if (error.code !== 'cambio') throw error;
    conflict = error;
  });
  const saved = conflict ? conflict.current : result[kind];
  order[kind === 'notes' ? 'internalNotes' : 'shipping'] = saved;
  delete order[kind + 'Base'];
  order[kind + 'Clash'] = Boolean(conflict);
  if (!conflict) return result;
  // Recortado: la barra del aviso es fija y una nota larga tapaba el celular. Entera queda junto al campo (showClash).
  const full = kind === 'notes' ? saved : shippingText(order);
  const text = full.length > 80 ? [...full].slice(0, 80).join('').trimEnd() + '…' : full;
  throw new Error(
    'Otra cuenta o pestaña cambió ' +
      (kind === 'notes' ? 'la nota' : 'el envío') +
      ' de la reserva ' +
      order.code +
      '. Ahora dice: ' +
      (text ? '«' + text + '»' : '(vacío)') +
      '. Lo tuyo no se guardó: revísalo y vuelve a guardar si quieres reemplazarlo.'
  );
}
// Lo que guardó la otra cuenta, a la vista junto al campo hasta que se guarde: el aviso de arriba dura unos segundos.
function showClash(line, order, kind, changed) {
  const saved = kind === 'notes' ? order.internalNotes : shippingText(order);
  line.hidden = !order[kind + 'Clash'] || !changed;
  line.textContent = line.hidden
    ? ''
    : 'Guardado por otra cuenta o pestaña: ' + (saved ? '«' + saved + '»' : '(vacío)');
}
const clashLine = () => el('p', { className: 'receipt-sent is-pending', hidden: true });
const shippingText = (order) => [order.shipping?.carrier, order.shipping?.number].filter(Boolean).join(' · ');
export function unsavedDrafts() {
  const drafts = {};
  for (const [code, entry] of cards) {
    const draft = {};
    if (entry.notes.value !== (entry.order.internalNotes || ''))
      Object.assign(draft, {
        notes: entry.notes.value,
        notesBase: detailBase(entry.order, 'notes'),
        notesClash: entry.order.notesClash
      });
    if (shippingChanged(entry))
      Object.assign(draft, {
        shipping: { carrier: entry.carrier.value, number: entry.number.value },
        shippingBase: detailBase(entry.order, 'shipping'),
        shippingClash: entry.order.shippingClash
      });
    if (Object.keys(draft).length) drafts[code] = draft;
  }
  return drafts;
}
export function restoreDrafts(drafts) {
  for (const [code, draft] of Object.entries(drafts || {})) {
    const entry = cards.get(code);
    if (!entry || !draft) continue;
    // Igual a lo guardado: la página se recargó antes de la respuesta, pero sí se guardó. No queda nada pendiente (y con la
    // base de antes, el cambio siguiente se rechazaba como si fuera de otra cuenta).
    if (typeof draft.notes === 'string' && draft.notes.trim() !== (entry.order.internalNotes || '')) {
      entry.notes.value = draft.notes;
      entry.order.notesBase = draft.notesBase;
      entry.order.notesClash = draft.notesClash;
      entry.showNotes();
    }
    const same = (key) => String(draft.shipping[key] ?? '').trim() === (entry.order.shipping?.[key] || '');
    if (draft.shipping && !(same('carrier') && same('number'))) {
      entry.order.shippingBase = draft.shippingBase;
      entry.carrier.value = String(draft.shipping.carrier ?? '');
      entry.number.value = String(draft.shipping.number ?? '');
      entry.order.shippingClash = draft.shippingClash;
      entry.showShipping();
    }
  }
}

// Lo que depende del estado, ajustado en la misma tarjeta (color y editor de envío).
function showStatus(entry) {
  entry.card.dataset.status = entry.order.status;
  // Atrasada, o con el correo del envío sin salir: lo calcula el servidor al cargar y con cada cambio.
  entry.overdue.textContent = entry.order.overdue || '';
  entry.overdue.hidden = !entry.order.overdue;
  entry.card.classList.toggle('is-overdue', Boolean(entry.order.overdue));
  entry.select.value = entry.order.status;
  // El punto de color del selector (fuera de la tarjeta, en la barra de la ventana, no hereda el --st de la tarjeta).
  entry.select.style.setProperty('--st', 'var(--color-st-' + entry.order.status + ')');
  // Los estados anteriores quedan desactivados: no se puede volver atrás (el servidor también lo rechaza).
  for (const option of entry.select.options)
    option.disabled = !canMoveTo(entry.order.status, option.value, entry.order.expiredAt);
  // También en pagada: así el envío queda guardado antes de marcarla enviada y va en el correo de "va en camino".
  entry.shippingBox.hidden = !SHIPPING_STATES.includes(entry.order.status);
  // La boleta: solo en reservas por transferencia, y recién cuando están pagadas.
  if (entry.receiptBox) entry.receiptBox.hidden = !SHIPPING_STATES.includes(entry.order.status);
  const payment = paymentText(entry.order);
  entry.payment.textContent = payment.text;
  entry.payment.hidden = !payment.text;
  entry.payment.classList.toggle('is-pending', payment.pending);
  refreshSummary(entry);
}
// Cómo pagó (o debe pagar) el cliente. Por transferencia, mientras no esté pagada, qué buscar en la cuenta.
function paymentText(order) {
  const waiting = order.status === 'nueva';
  if (order.payment === 'transfer' && waiting)
    return {
      text:
        'Transferencia por comprobar: busca ' +
        formatPrice(order.price) +
        ' con el código ' +
        order.code +
        ' en el comentario. Al verla, márcala pagada.',
      short: 'Transferencia por comprobar.',
      pending: true
    };
  if (order.payment === 'transfer' && order.status === 'cancelada' && order.expiredAt && !order.dataDeletedAt)
    return {
      text: 'Se canceló sola: no llegó la transferencia. Si llegó, márcala pagada.',
      short: 'Se canceló sola: no llegó la transferencia.',
      pending: true
    };
  if (order.payment === 'transfer')
    return {
      text: order.status === 'cancelada' ? 'Era por transferencia.' : 'Pagada por transferencia.',
      pending: false
    };
  if (order.payment === 'webpay' && order.paymentReview && !['enviada', 'cancelada'].includes(order.status))
    return {
      text: 'Pago por revisar: Webpay cobró un monto distinto o un segundo pago por la misma figura. Búscalo en el portal de Transbank y, si corresponde, devuelve el cobro.',
      short: 'Pago por revisar.',
      pending: true
    };
  if (order.payment === 'webpay') return { text: 'Pagada con Webpay.', pending: false };
  return { text: '', pending: false };
}

// --- La cartita de la lista: lo justo para reconocer la reserva; al pasar el cursor (o con el foco) asoma el resto
// y el botón de la vista detallada. En pantallas táctiles se ve todo de una vez ---
// Ícono de ficha para "Vista detallada" (texto fijo, sin datos del cliente).
const CLEAR_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" ' +
  'aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const DETAIL_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/>' +
  '<path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/></svg>';
// Al abrirse una cartita (cursor o teclado) su desplegable asoma por encima de la de abajo; las de su misma columna se
// corren hacia abajo lo que mide (con translate, así la grilla no cambia y las demás columnas no se mueven). En
// pantallas táctiles el desplegable se ve siempre y no hay nada que correr.
const canHover = matchMedia('(hover: hover)');
function pushColumns() {
  const columns = new Map();
  for (const box of ordersBox.querySelectorAll('.order-tile:not([hidden])')) {
    const column = columns.get(box.offsetLeft) || [];
    columns.set(box.offsetLeft, column.concat(box));
  }
  let deepest = 0;
  for (const column of columns.values()) {
    let push = 0;
    for (const box of column.sort((a, b) => a.offsetTop - b.offsetTop)) {
      box.style.translate = push ? '0 ' + push + 'px' : '';
      // El desplegable monta 1 px sobre su cartita.
      if (canHover.matches && box.matches(':hover, :focus-within'))
        push += box.querySelector('.tile-more').offsetHeight - 1;
    }
    deepest = Math.max(deepest, push);
  }
  // Lo que baja la última de una columna alarga la grilla, para que no tape lo que viene después.
  ordersBox.style.paddingBottom = deepest ? deepest + 'px' : '';
}
for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout']) {
  ordersBox.addEventListener(type, () => requestAnimationFrame(pushColumns));
}
function buildSummary(order, onOpen) {
  const box = el('article', { className: 'order-tile' });
  const status = el('span', { className: 'tile-status' });
  const overdue = el('p', { className: 'tile-overdue' });
  const payment = el('p', { className: 'tile-payment' });
  const receipt = el('p', { className: 'tile-receipt' });
  // Un ícono chico al lado de los datos (no un botón grande debajo): la cartita crece menos al abrirse.
  const open = el('button', {
    type: 'button',
    className: 'tile-open',
    title: 'Vista detallada',
    'aria-label': 'Vista detallada de la reserva ' + order.code,
    innerHTML: DETAIL_ICON
  });
  open.addEventListener('click', onOpen);
  const date = shortDate(order.createdAt);
  box.append(
    el(
      'header',
      { className: 'tile-head' },
      order.hasPreview &&
        el('img', {
          className: 'tile-thumb',
          alt: '',
          loading: 'lazy',
          width: 52,
          height: 52,
          src: previewSrc(order)
        }),
      el(
        'div',
        { className: 'tile-title' },
        el('h2', order.code),
        el(
          'p',
          [order.petName || 'Sin nombre', (SPECIES_LABELS[order.species] || order.species || '').toLowerCase()]
            .filter(Boolean)
            .join(', ')
        )
      ),
      status
    ),
    el('p', { className: 'tile-client' }, order.dataDeletedAt ? 'Datos borrados' : order.name),
    el('p', { className: 'tile-price' }, el('strong', formatPrice(order.price)), date && ' · ' + date),
    overdue,
    el(
      'div',
      { className: 'tile-more' },
      el(
        'div',
        { className: 'tile-info' },
        el('p', figureText(order) + (order.extrasText ? '. ' + order.extrasText : '')),
        payment,
        receipt
      ),
      open
    )
  );
  return { box, status, overdue, payment, receipt };
}
// Pone la cartita al día con la tarjeta completa: estado, atraso, pago y boleta.
function refreshSummary(entry) {
  const { order, summary } = entry;
  summary.box.dataset.status = order.status;
  summary.box.classList.toggle('is-overdue', Boolean(order.overdue));
  summary.status.textContent = STATE_LABELS[order.status] || order.status;
  summary.overdue.textContent = order.overdue || '';
  summary.overdue.hidden = !order.overdue;
  const payment = paymentText(order);
  // En la cartita, corto: la instrucción completa (qué buscar en la cuenta) está en la vista detallada.
  summary.payment.textContent = payment.short || payment.text;
  summary.payment.hidden = !payment.text;
  summary.payment.classList.toggle('is-pending', payment.pending);
  const receipt = order.receipt;
  summary.receipt.hidden = !entry.receiptBox || !SHIPPING_STATES.includes(order.status);
  summary.receipt.textContent = !receipt
    ? 'Sin boleta todavía.'
    : receipt.mailed
      ? 'Boleta enviada el ' + shortDate(receipt.sentAt) + '.'
      : 'Boleta guardada, pero el correo no salió.';
  summary.receipt.classList.toggle('is-pending', !receipt || !receipt.mailed);
}

function buildCard(order, states, onStatusChange) {
  const card = el('dl', { className: 'order-card' });
  const date = new Date(order.createdAt || NaN); // new Date(null) daría 1970
  const when = Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' });
  const mail = el(
    'a',
    {
      href:
        'mailto:' +
        encodeURIComponent(order.email) +
        '?subject=' +
        encodeURIComponent('Tu figura AMIGUITO 3D · reserva ' + order.code)
    },
    order.email
  );
  const overdue = el('small', { className: 'order-overdue' });
  const payment = el('small', { className: 'order-payment' });
  card.append(
    field('Reserva', el('strong', order.code), el('small', when), overdue),
    field(
      'Figura',
      el('strong', figureText(order) + ', ' + formatPrice(order.price)),
      payment,
      order.extrasText && el('small', order.extrasText),
      el(
        'small',
        [order.petName || 'Sin nombre', (SPECIES_LABELS[order.species] || order.species || '').toLowerCase()]
          .filter(Boolean)
          .join(', ')
      )
    ),
    order.dataDeletedAt
      ? field('Cliente', 'Datos borrados')
      : field(
          'Cliente',
          order.name,
          el('br'),
          mail,
          order.phone && el('small', order.phone),
          addressLine(order) && el('small', addressLine(order))
        )
  );

  const select = el(
    'select',
    { className: 'order-state', 'aria-label': 'Estado de la reserva ' + order.code },
    ...states.map((state) => el('option', { value: state }, STATE_LABELS[state] || state))
  );
  // Sin 3D todavía: se está generando (el panel revisa solo hasta que llega), falló (se puede volver a pedir) o no hay copia.
  const noModel =
    order.modelState === 'generando'
      ? '3D en camino'
      : order.modelState === 'error'
        ? 'Reintentar 3D'
        : order.modelState === 'pago' && canMoveTo(order.status, 'pagada', order.expiredAt)
          ? '3D al marcarla pagada'
          : 'Sin copia del modelo';
  const view = el(
    'button',
    // El nombre accesible lleva el código: con lector de pantalla, cada tarjeta repetía "Ver en 3D" sin decir de cuál.
    {
      type: 'button',
      disabled: !order.hasModel && order.modelState !== 'error',
      'aria-label': (order.hasModel ? 'Ver en 3D' : noModel) + ', reserva ' + order.code
    },
    order.hasModel ? 'Ver en 3D' : noModel
  );
  view.addEventListener('click', async () => {
    if (order.hasModel) return openModel(order);
    view.disabled = true;
    try {
      await postOrder(order, 'model', {}, 'No se pudo pedir el 3D.');
      showModelState('generando');
      setMessage(boardMessage, 'Pedimos de nuevo el 3D de ' + order.code + '. El botón cambia solo cuando esté listo.');
    } catch (error) {
      view.disabled = false;
      setMessage(boardMessage, error.message, 'error');
    }
  });
  // El botón según el estado del 3D. "3D en camino" queda desactivado y el panel revisa solo hasta que llega.
  function showModelState(state) {
    order.modelState = state;
    if (state === 'listo') order.hasModel = true;
    const text = { listo: 'Ver en 3D', error: 'Reintentar 3D', pago: 'Sin copia del modelo' }[state] || '3D en camino';
    view.textContent = text;
    view.setAttribute('aria-label', text + ', reserva ' + order.code);
    view.disabled = state === 'generando' || state === 'pago';
    download.hidden = state !== 'listo';
    if (state === 'generando') watchModel(order.code, showModelState);
    refreshSummary(entry);
  }
  const download = el(
    'button',
    { type: 'button', hidden: !order.hasModel, 'aria-label': 'Descargar el modelo de la reserva ' + order.code },
    'Descargar modelo'
  );
  if (order.modelState === 'generando') watchModel(order.code, showModelState);
  download.addEventListener('click', async () => {
    download.disabled = true;
    try {
      await downloadModel(order.code);
    } catch (error) {
      setMessage(boardMessage, error.message, 'error');
    } finally {
      download.disabled = false;
    }
  });
  card.append(el('div', { className: 'order-actions' }, view, download));

  const notesField = (label, ...content) =>
    card.append(Object.assign(field(label, ...content), { className: 'order-notes' }));
  if (order.hasPreview)
    notesField(
      'Vista previa elegida',
      el(
        'a',
        {
          className: 'photo-thumb',
          href: previewSrc(order),
          target: '_blank',
          rel: 'noopener',
          'aria-label': 'Abrir la vista previa de la reserva ' + order.code
        },
        el('img', { alt: '', loading: 'lazy', width: 84, height: 84, src: previewSrc(order) })
      )
    );
  if (order.photos && order.photos.length) {
    const strip = el(
      'div',
      { className: 'photo-strip' },
      ...order.photos.map((photo, index) => photoThumb(order, index))
    );
    notesField(order.photos.length === 1 ? 'Foto del cliente' : 'Fotos del cliente', strip);
  }
  if (order.petNotes) notesField('Detalles de la mascota', order.petNotes);
  if (order.notes) notesField('Comentarios', order.notes);
  if (order.gift)
    notesField(
      'Regalo',
      order.giftTo ? 'Para ' + order.giftTo : 'Sin destinatario indicado',
      order.giftMessage && el('small', 'Dedicatoria: ' + order.giftMessage)
    );
  if (order.dataDeletedAt)
    notesField(
      'Datos del cliente',
      'Se borraron el ' +
        shortDate(order.dataDeletedAt) +
        ', un año después de ' +
        (order.status === 'enviada' ? 'enviarla.' : 'cancelarla.')
    );
  else if (order.photosDeletedAt)
    notesField(
      'Fotos del cliente',
      'Sin fotos: se borraron el ' + shortDate(order.photosDeletedAt) + ' por antigüedad.'
    );

  const entry = { order, card, select, overdue, payment, ...notesEditor(order) };
  Object.assign(
    entry,
    shippingEditor(order, () => {
      showStatus(entry);
      onStatusChange();
    })
  );
  entry.summary = buildSummary(order, (event) => openDetail(entry, event));
  // Con los datos ya borrados (borrado anual) no hay correo a quién enviarla.
  if (order.payment === 'transfer' && !order.dataDeletedAt)
    entry.receiptBox = receiptEditor(order, () => refreshSummary(entry));
  card.append(
    el(
      'div',
      { className: 'order-edits' },
      el('div', { className: 'order-edits-main' }, entry.shippingBox, entry.notesBox),
      entry.receiptBox
    )
  );
  cards.set(order.code, entry);
  showStatus(entry);

  // Con el selector cerrado, cada flecha (o letra) cambia el valor y dispara "change": esos pasos no se guardan al
  // tiro, sino al apretar Enter o salir del selector. Con el mouse se guarda al elegir.
  let keyStep = false;
  let pending = false;
  select.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && pending) {
      event.preventDefault();
      saveStatus();
    } else if (!event.altKey && (event.key.startsWith('Arrow') || /^(Home|End|Page(Up|Down)|.)$/.test(event.key)))
      keyStep = true;
  });
  select.addEventListener('change', () => {
    if (keyStep) pending = true;
    else saveStatus();
    keyStep = false;
  });
  select.addEventListener('blur', () => pending && saveStatus());

  async function saveStatus() {
    pending = false;
    if (select.value === order.status) return;
    const label = (STATE_LABELS[select.value] || select.value).toLowerCase();
    // El correo de "enviada" espera al número de seguimiento (ver /status en lib/admin.mjs).
    const notice =
      select.value === 'enviada' && !entry.number.value.trim()
        ? 'Sin número de seguimiento todavía no se avisa al cliente: el correo sale cuando guardes el número.'
        : 'Se avisará por correo al cliente que su reserva quedó ' + label + '.';
    if (STATUS_MAIL.includes(select.value) && !window.confirm(notice + ' No se puede deshacer. ¿Seguir?')) {
      select.value = order.status;
      return;
    }
    select.disabled = true;
    try {
      // El correo de "va en camino" lleva el envío guardado: si quedó escrito sin guardar, se guarda primero.
      if (select.value === 'enviada' && shippingChanged(entry)) await entry.saveShipping();
      // Con lo que hay a la vista: si otra cuenta ya la cambió, el servidor no guarda y responde lo que hay.
      const payload = { status: select.value, base: { status: order.status, shipping: order.shipping } };
      const result = await postOrder(order, 'status', payload, 'No se pudo guardar el estado.');
      order.status = result.status;
      order.overdue = result.overdue || '';
      order.expiredAt = null;
      const done =
        'Reserva ' + order.code + ' marcada como ' + (STATE_LABELS[result.status] || result.status).toLowerCase() + '.';
      if (order.overdue) setMessage(boardMessage, done + ' ' + order.overdue + '.', 'error');
      else setMessage(boardMessage, done);
    } catch (error) {
      setMessage(
        boardMessage,
        error.code === 'cambio' && error.current.status ? takeSaved(error.current) : error.message,
        'error'
      );
    }
    // Recién pagada (transferencia o sin forma de pago): el servidor ya pidió su 3D; la tarjeta lo dice sin recargar.
    // Si todavía se puede marcar pagada (el guardado falló), el botón no cambia.
    if (order.modelState === 'pago') {
      if (readyForModel(order)) showModelState('generando');
      else if (!canMoveTo(order.status, 'pagada', order.expiredAt)) showModelState('pago');
    }
    select.disabled = false;
    showStatus(entry);
    onStatusChange();
    // Deshabilitado mientras guardaba, el selector pierde el foco: vuelve a él (si sigue a la vista con el filtro).
    if (document.activeElement === document.body) select.focus();
  }
  // Otra cuenta (o pestaña) ya cambió la reserva: la tarjeta queda con lo guardado. Devuelve el aviso.
  function takeSaved(saved) {
    const sameStatus = saved.status === order.status;
    order.overdue = saved.overdue || '';
    order.status = saved.status;
    order.expiredAt = saved.expiredAt;
    // Con un envío escrito sin guardar no se toca: al guardarlo, el servidor compara y avisa.
    if (!shippingChanged(entry)) {
      order.shipping = saved.shipping;
      entry.carrier.value = saved.shipping?.carrier || '';
      entry.number.value = saved.shipping?.number || '';
      entry.showShipping();
    }
    return (
      'Otra cuenta o pestaña cambió la reserva ' +
      order.code +
      '. Ahora está ' +
      (STATE_LABELS[order.status] || order.status).toLowerCase() +
      (sameStatus
        ? ', ' + (shippingText(order) ? 'con el envío «' + shippingText(order) + '»' : 'sin datos de envío')
        : '') +
      '. Tu cambio no se guardó.'
    );
  }
  return entry.summary.box;
}

// --- Datos que el taller agrega a la reserva: envío y notas internas ---
function textField(id, label, input) {
  input.id = id;
  return el('div', { className: 'field-block' }, el('label', { htmlFor: id }, label), input);
}
// Un formulario del taller (envío, notas, boleta). En el celular se pliega en una fila con su título y un resumen de
// lo guardado (hint); en pantallas más anchas queda siempre abierto, con el título arriba como los demás datos.
function editor(label, ...content) {
  const hint = el('span', { className: 'fold-hint' });
  const fold = el(
    'details',
    { className: 'order-fold', open: true },
    el('summary', {}, el('span', { className: 'fold-title' }, label), hint),
    el('div', { className: 'order-edit' }, ...content)
  );
  return { box: Object.assign(field(label, fold), { className: 'order-notes' }), hint };
}
function setHint(hint, text, pending = false) {
  hint.textContent = text;
  hint.classList.toggle('is-pending', pending);
}
const phoneScreen = window.matchMedia(PHONE_QUERY);
// En el celular envío, notas y boleta empiezan plegados, salvo el que tenga algo escrito sin guardar o un archivo
// elegido. En pantallas más anchas, siempre abiertos.
function applyFolds(entry) {
  const unsaved = [
    [entry.shippingBox, shippingChanged(entry)],
    [entry.notesBox, entry.notes.value !== (entry.order.internalNotes || '')],
    [entry.receiptBox, Boolean(entry.receiptBox?.querySelector('input[type="file"]').files.length)]
  ];
  for (const [box, pending] of unsaved) {
    if (box) box.querySelector('.order-fold').open = !phoneScreen.matches || pending;
  }
}
phoneScreen.addEventListener('change', () => openEntry && applyFolds(openEntry));
async function saveDetail(button, save, done) {
  button.disabled = true;
  try {
    await save();
    setMessage(boardMessage, done);
  } catch (error) {
    setMessage(boardMessage, error.message, 'error');
  } finally {
    button.disabled = false;
  }
}
function shippingEditor(order, onChange) {
  const input = (value) => el('input', { type: 'text', maxLength: 60, autocomplete: 'off', value: value || '' });
  const carrier = input(order.shipping?.carrier);
  const number = input(order.shipping?.number);
  const save = el(
    'button',
    { type: 'button', className: 'button button-light', 'aria-label': 'Guardar el envío de la reserva ' + order.code },
    'Guardar envío'
  );
  const clash = clashLine();
  const { box: shippingBox, hint } = editor(
    'Envío',
    textField('carrier-' + order.code, 'Empresa de envío', carrier),
    textField('shipping-number-' + order.code, 'Número de seguimiento', number),
    save,
    clash
  );
  const showShipping = () => {
    setHint(hint, shippingText(order) || 'Sin datos');
    showClash(clash, order, 'shipping', shippingChanged({ order, carrier, number }));
  };
  async function saveShipping() {
    const before = detailBase(order, 'shipping');
    try {
      const written = { carrier: carrier.value, number: number.value };
      const { status, overdue } = await postDetail(order, 'shipping', written);
      // Ya enviada (quizás por otra cuenta): el servidor acaba de mandar su correo si faltaba. O aquí se veía enviada y
      // otra cuenta la canceló.
      if (status && [status, order.status].includes('enviada')) {
        order.status = status;
        order.overdue = overdue;
        onChange();
        if (overdue) throw new Error('Envío de la reserva ' + order.code + ' guardado. ' + overdue + '.');
      }
    } finally {
      // Lo que aquí no se tocó queda como está guardado: si otra cuenta anotó el número, no se borra al reintentar.
      if (carrier.value === (before?.carrier || '')) carrier.value = order.shipping?.carrier || '';
      if (number.value === (before?.number || '')) number.value = order.shipping?.number || '';
      showShipping();
    }
  }
  save.addEventListener('click', () =>
    saveDetail(save, saveShipping, 'Envío de la reserva ' + order.code + ' guardado.')
  );
  showShipping();
  return { shippingBox, carrier, number, saveShipping, showShipping };
}
// Boleta de una reserva por transferencia: el taller elige el archivo y se envía adjunto al cliente.
function receiptEditor(order, onChange) {
  const id = 'receipt-' + order.code;
  const input = el('input', { type: 'file', accept: RECEIPT_ACCEPT });
  const send = el(
    'button',
    { type: 'button', className: 'button button-light', 'aria-label': 'Enviar la boleta de la reserva ' + order.code },
    'Enviar boleta'
  );
  const sent = el('p', { className: 'receipt-sent', id: id + '-sent' });
  // Vista previa del archivo elegido, con una X para quitarlo antes de enviar (por si se eligió el equivocado).
  const pick = el('div', { className: 'receipt-pick', hidden: true });
  let previewUrl = '';
  function showPick() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
    const file = input.files[0];
    pick.hidden = !file;
    if (!file) return pick.replaceChildren();
    const isImage = file.type.startsWith('image/');
    if (isImage) previewUrl = URL.createObjectURL(file);
    const clear = el('button', {
      type: 'button',
      className: 'receipt-clear',
      title: 'Quitar el archivo',
      'aria-label': 'Quitar el archivo elegido, ' + file.name,
      innerHTML: CLEAR_ICON
    });
    clear.addEventListener('click', () => {
      input.value = '';
      showPick();
      input.focus();
    });
    pick.replaceChildren(
      el(
        'div',
        { className: 'receipt-thumb' },
        isImage ? el('img', { src: previewUrl, alt: '' }) : el('span', { 'aria-hidden': 'true' }, 'PDF'),
        clear
      ),
      el('span', { className: 'receipt-name' }, file.name)
    );
  }
  input.addEventListener('change', showPick);
  const { box, hint } = editor('Boleta', textField(id, 'Archivo: PDF, JPG o PNG, hasta 5 MB', input), pick, send, sent);
  function showSent() {
    const receipt = order.receipt;
    sent.hidden = !receipt;
    if (!receipt) return setHint(hint, 'Sin enviar', true);
    setHint(hint, receipt.mailed ? 'Enviada el ' + shortDate(receipt.sentAt) : 'Correo pendiente', !receipt.mailed);
    const text = receipt.mailed
      ? 'Enviada al cliente el ' + shortDate(receipt.sentAt) + '. '
      : 'Guardada el ' + shortDate(receipt.sentAt) + ', pero el correo no salió. ';
    // En la demo no hay archivo guardado que abrir.
    const link =
      !DEMO &&
      el(
        'a',
        { href: '/api/admin/receipt/' + order.code, target: '_blank', rel: 'noopener' },
        'Ver la boleta guardada'
      );
    // El nombre con que se subió, para reconocerla (y encontrarla con el buscador).
    sent.replaceChildren(text, receipt.name ? receipt.name + '. ' : '', link || '');
    sent.classList.toggle('is-pending', !receipt.mailed);
  }
  send.addEventListener('click', async () => {
    const file = input.files[0];
    if (!file) return setMessage(boardMessage, 'Elige primero el archivo de la boleta (PDF, JPG o PNG).', 'error');
    if (file.size > RECEIPT_MAX_BYTES)
      return setMessage(boardMessage, 'La boleta pesa más de 5 MB. Sube un archivo más liviano.', 'error');
    const question = order.receipt
      ? 'Esta reserva ya tiene una boleta. Se reemplazará y se enviará de nuevo a ' + order.email + '. ¿Seguir?'
      : 'Se enviará la boleta por correo a ' + order.email + '. ¿Seguir?';
    if (!window.confirm(question)) return;
    send.disabled = true;
    try {
      const result = await requestJson(
        '/api/admin/orders/' + order.code + '/receipt',
        {
          method: 'POST',
          // El nombre va codificado: una cabecera no admite tildes ni eñes.
          headers: {
            'content-type': file.type || 'application/octet-stream',
            'x-file-name': encodeURIComponent(file.name),
            'x-receipt-base': order.receipt?.sentAt || ''
          },
          body: file
        },
        'No se pudo enviar la boleta.'
      ).catch(endSessionOn401);
      order.receipt = result.receipt;
      // Si el correo no salió, el archivo queda elegido para reintentar.
      if (result.mail === 'sent') {
        input.value = '';
        showPick();
      }
      if (result.mail === 'sent')
        setMessage(boardMessage, 'Boleta de la reserva ' + order.code + ' enviada a ' + order.email + '.');
      else
        setMessage(
          boardMessage,
          result.mail === 'off'
            ? 'La boleta quedó guardada, pero no se envió: el correo del sitio no está configurado.'
            : 'La boleta quedó guardada, pero el correo falló. Vuelve a enviarla en un momento.',
          'error'
        );
    } catch (error) {
      // El archivo queda elegido: al enviarlo de nuevo se pregunta si reemplaza a la otra.
      if (error.code === 'cambio') order.receipt = error.current;
      setMessage(boardMessage, error.message, 'error');
    } finally {
      send.disabled = false;
      showSent();
      onChange();
    }
  });
  showSent();
  input.setAttribute('aria-describedby', id + '-sent');
  box.classList.add('order-receipt');
  return box;
}
function notesEditor(order) {
  const notes = el('textarea', { rows: 2, maxLength: 1000, value: order.internalNotes || '' });
  const save = el(
    'button',
    { type: 'button', className: 'button button-light', 'aria-label': 'Guardar la nota de la reserva ' + order.code },
    'Guardar nota'
  );
  const clash = clashLine();
  const box = textField('notes-' + order.code, 'Nota interna de la reserva ' + order.code, notes);
  // El título "Notas internas" ya lo dice a la vista: la etiqueta queda solo para el lector de pantalla.
  box.querySelector('label').className = 'visually-hidden';
  const { box: notesBox, hint } = editor('Notas internas (solo las ves tú)', box, save, clash);
  const showNotes = () => {
    setHint(hint, order.internalNotes || 'Sin nota');
    showClash(clash, order, 'notes', notes.value !== (order.internalNotes || ''));
  };
  async function saveNotes() {
    const sent = notes.value; // lo que se siga escribiendo mientras se guarda queda en el campo, sin guardar
    const untouched = sent === detailBase(order, 'notes');
    try {
      await postDetail(order, 'notes', sent);
      if (notes.value === sent) notes.value = order.internalNotes;
    } finally {
      if (untouched && notes.value === sent) notes.value = order.internalNotes || '';
      showNotes();
    }
  }
  save.addEventListener('click', () => saveDetail(save, saveNotes, 'Nota de la reserva ' + order.code + ' guardada.'));
  showNotes();
  return { notesBox, notes, showNotes };
}
