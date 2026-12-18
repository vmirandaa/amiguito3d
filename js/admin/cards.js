// Tarjetas de reservas. Cada una se dibuja una sola vez al cargar: buscar, filtrar o cambiar un estado solo la
// muestra, la oculta o ajusta lo que cambió, así lo escrito sin guardar (notas, envío) nunca se pierde.
import {
  formatPrice,
  figureText,
  addressLine,
  SPECIES_LABELS,
  STATE_LABELS,
  STATUS_MAIL,
  transferPaid,
  canMoveTo,
  RECEIPT_MAX_BYTES,
  RECEIPT_ACCEPT
} from '../rules.js';
import { el, setMessage } from '../dom.js';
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

// Reservas cuyo 3D se está armando: una sola consulta cada 15 s para todas, hasta que llega o falla.
const watching = new Map();
let watchTimer = null;
function watchModel(code, update) {
  watching.set(code, update);
  watchTimer ||= setInterval(checkModels, 15_000);
}
async function checkModels() {
  const data = watching.size
    ? await requestJson('/api/admin/orders', {}, 'No se pudo revisar el 3D.').catch(() => null)
    : null;
  for (const [code, update] of watching) {
    const fresh = data?.orders?.find((item) => item.code === code);
    if (!data) break;
    const state = fresh?.hasModel ? 'listo' : fresh?.modelState === 'generando' ? 'generando' : 'error';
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
  cards.clear();
  watching.clear();
  ordersBox.replaceChildren(...orders.map((order) => buildCard(order, states, onStatusChange)), emptyLine);
}
// Reordena las tarjetas ya dibujadas sin rehacerlas: lo escrito en sus campos se mantiene.
export function arrangeCards(compare) {
  const sorted = [...cards.values()].sort((a, b) => compare(a.order, b.order));
  ordersBox.replaceChildren(...sorted.map((entry) => entry.card), emptyLine);
}
export function clearCards() {
  cards.clear();
  watching.clear();
  ordersBox.replaceChildren();
}
// Deja a la vista solo las reservas de visibleCodes; si no queda ninguna, el aviso que corresponde.
export function showCards(visibleCodes, total) {
  for (const [code, entry] of cards) entry.card.hidden = !visibleCodes.has(code);
  emptyLine.hidden = visibleCodes.size > 0;
  emptyLine.textContent = total
    ? 'No hay reservas que coincidan con el filtro o la búsqueda.'
    : 'Todavía no hay reservas. Aparecerán aquí cuando alguien reserve su figura.';
}

// --- Lo escrito sin guardar: { código: { notes, shipping: { carrier, number } } } ---
// Se lee de los campos y se compara con lo guardado. Sirve para "Actualizar" (que vuelve a dibujar las tarjetas)
// y para el reingreso cuando la sesión vence.
function shippingChanged(entry) {
  const saved = entry.order.shipping || {};
  return entry.carrier.value !== (saved.carrier || '') || entry.number.value !== (saved.number || '');
}
export function unsavedDrafts() {
  const drafts = {};
  for (const [code, entry] of cards) {
    const draft = {};
    if (entry.notes.value !== (entry.order.internalNotes || '')) draft.notes = entry.notes.value;
    if (shippingChanged(entry)) draft.shipping = { carrier: entry.carrier.value, number: entry.number.value };
    if (Object.keys(draft).length) drafts[code] = draft;
  }
  return drafts;
}
export function restoreDrafts(drafts) {
  for (const [code, draft] of Object.entries(drafts || {})) {
    const entry = cards.get(code);
    if (!entry || !draft) continue;
    if (typeof draft.notes === 'string') entry.notes.value = draft.notes;
    if (draft.shipping) {
      entry.carrier.value = String(draft.shipping.carrier ?? '');
      entry.number.value = String(draft.shipping.number ?? '');
    }
  }
}

// Lo que depende del estado, ajustado en la misma tarjeta (color y editor de envío).
function showStatus(entry) {
  entry.card.dataset.status = entry.order.status;
  // Atrasada (lo calcula el servidor al cargar): cualquier cambio de estado reinicia el plazo y quita el aviso.
  entry.overdue.hidden = !entry.order.overdue;
  entry.card.classList.toggle('is-overdue', Boolean(entry.order.overdue));
  entry.select.value = entry.order.status;
  // Los estados anteriores quedan desactivados: no se puede volver atrás (el servidor también lo rechaza).
  for (const option of entry.select.options) option.disabled = !canMoveTo(entry.order.status, option.value);
  // También en pagada: así el envío queda guardado antes de marcarla enviada y va en el correo de "va en camino".
  entry.shippingBox.hidden = !SHIPPING_STATES.includes(entry.order.status);
  // La boleta: solo en reservas por transferencia, y recién cuando están pagadas.
  if (entry.receiptBox) entry.receiptBox.hidden = !SHIPPING_STATES.includes(entry.order.status);
  const payment = paymentText(entry.order);
  entry.payment.textContent = payment.text;
  entry.payment.hidden = !payment.text;
  entry.payment.classList.toggle('is-pending', payment.pending);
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
      pending: true
    };
  if (order.payment === 'transfer')
    return {
      text: order.status === 'cancelada' ? 'Era por transferencia.' : 'Pagada por transferencia.',
      pending: false
    };
  if (order.payment === 'webpay') return { text: 'Pagada con Webpay.', pending: false };
  return { text: '', pending: false };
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
  const overdue = el('small', { className: 'order-overdue' }, order.overdue || '');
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
    { 'aria-label': 'Estado de la reserva ' + order.code },
    ...states.map((state) => el('option', { value: state }, STATE_LABELS[state] || state))
  );
  // Sin 3D todavía: se está generando (el panel revisa solo hasta que llega), falló (se puede volver a pedir) o no hay copia.
  const noModel =
    order.modelState === 'generando'
      ? '3D en camino'
      : order.modelState === 'error'
        ? 'Reintentar 3D'
        : order.modelState === 'pago'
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
    const text = state === 'listo' ? 'Ver en 3D' : state === 'error' ? 'Reintentar 3D' : '3D en camino';
    view.textContent = text;
    view.setAttribute('aria-label', text + ', reserva ' + order.code);
    view.disabled = state === 'generando';
    download.hidden = state !== 'listo';
    if (state === 'generando') watchModel(order.code, showModelState);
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
  card.append(el('div', { className: 'order-actions' }, select, view, download));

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

  const entry = { order, card, select, overdue, payment, ...shippingEditor(order), ...notesEditor(order) };
  // Con los datos ya borrados (borrado anual) no hay correo a quién enviarla.
  if (order.payment === 'transfer' && !order.dataDeletedAt) entry.receiptBox = receiptEditor(order);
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
    if (
      STATUS_MAIL.includes(select.value) &&
      !window.confirm(
        'Se avisará por correo al cliente que su reserva quedó ' + label + '. No se puede deshacer. ¿Seguir?'
      )
    ) {
      select.value = order.status;
      return;
    }
    select.disabled = true;
    try {
      // El correo de "va en camino" lleva el envío guardado: si quedó escrito sin guardar, se guarda primero.
      if (select.value === 'enviada' && shippingChanged(entry)) {
        order.shipping = (
          await postOrder(
            order,
            'shipping',
            { carrier: entry.carrier.value, number: entry.number.value },
            'No se pudo guardar el envío.'
          )
        ).shipping;
      }
      const result = await postOrder(order, 'status', { status: select.value }, 'No se pudo guardar el estado.');
      order.status = result.status;
      order.overdue = '';
      // Transferencia recién pagada: el servidor ya pidió su 3D; la tarjeta lo dice sin recargar.
      if (order.modelState === 'pago' && transferPaid({ ...order, status: result.status })) {
        showModelState('generando');
      }
      setMessage(
        boardMessage,
        'Reserva ' + order.code + ' marcada como ' + (STATE_LABELS[result.status] || result.status).toLowerCase() + '.'
      );
    } catch (error) {
      setMessage(boardMessage, error.message, 'error');
    }
    select.disabled = false;
    showStatus(entry);
    onStatusChange();
    // Deshabilitado mientras guardaba, el selector pierde el foco: vuelve a él (si sigue a la vista con el filtro).
    if (document.activeElement === document.body) select.focus();
  }
  return card;
}

// --- Datos que el taller agrega a la reserva: envío y notas internas ---
function textField(id, label, input) {
  input.id = id;
  return el('div', { className: 'field-block' }, el('label', { htmlFor: id }, label), input);
}
function editor(label, ...content) {
  return Object.assign(field(label, el('div', { className: 'order-edit' }, ...content)), { className: 'order-notes' });
}
async function saveDetail(order, kind, payload, button, onSaved) {
  button.disabled = true;
  try {
    onSaved(await postOrder(order, kind, payload, 'No se pudo guardar.'));
  } catch (error) {
    setMessage(boardMessage, error.message, 'error');
  } finally {
    button.disabled = false;
  }
}
function shippingEditor(order) {
  const input = (value) => el('input', { type: 'text', maxLength: 60, autocomplete: 'off', value: value || '' });
  const carrier = input(order.shipping?.carrier);
  const number = input(order.shipping?.number);
  const save = el(
    'button',
    { type: 'button', className: 'button button-light', 'aria-label': 'Guardar el envío de la reserva ' + order.code },
    'Guardar envío'
  );
  save.addEventListener('click', () =>
    saveDetail(order, 'shipping', { carrier: carrier.value, number: number.value }, save, (result) => {
      order.shipping = result.shipping;
      setMessage(boardMessage, 'Envío de la reserva ' + order.code + ' guardado.');
    })
  );
  const shippingBox = editor(
    'Envío',
    textField('carrier-' + order.code, 'Empresa de envío', carrier),
    textField('shipping-number-' + order.code, 'Número de seguimiento', number),
    save
  );
  return { shippingBox, carrier, number };
}
// Boleta de una reserva por transferencia: el taller elige el archivo y se envía adjunto al cliente.
function receiptEditor(order) {
  const id = 'receipt-' + order.code;
  const input = el('input', { type: 'file', accept: RECEIPT_ACCEPT });
  const send = el(
    'button',
    { type: 'button', className: 'button button-light', 'aria-label': 'Enviar la boleta de la reserva ' + order.code },
    'Enviar boleta'
  );
  const sent = el('p', { className: 'receipt-sent', id: id + '-sent' });
  function showSent() {
    const receipt = order.receipt;
    sent.hidden = !receipt;
    if (!receipt) return;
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
            'x-file-name': encodeURIComponent(file.name)
          },
          body: file
        },
        'No se pudo enviar la boleta.'
      ).catch(endSessionOn401);
      order.receipt = result.receipt;
      // Si el correo no salió, el archivo queda elegido para reintentar.
      if (result.mail === 'sent') input.value = '';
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
      setMessage(boardMessage, error.message, 'error');
    } finally {
      send.disabled = false;
      showSent();
    }
  });
  showSent();
  input.setAttribute('aria-describedby', id + '-sent');
  const box = editor('Boleta', textField(id, 'Archivo: PDF, JPG o PNG, hasta 5 MB', input), send, sent);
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
  save.addEventListener('click', () =>
    saveDetail(order, 'notes', { notes: notes.value }, save, (result) => {
      order.internalNotes = result.notes;
      notes.value = result.notes;
      setMessage(boardMessage, 'Nota de la reserva ' + order.code + ' guardada.');
    })
  );
  const box = textField('notes-' + order.code, 'Nota interna de la reserva ' + order.code, notes);
  // El título "Notas internas" ya lo dice a la vista: la etiqueta queda solo para el lector de pantalla.
  box.querySelector('label').className = 'visually-hidden';
  return { notesBox: editor('Notas internas (solo las ves tú)', box, save), notes };
}
