import { formatPrice, figureText, SPECIES_LABELS, STATE_LABELS, STATUS_MAIL, ANGLE_LABELS } from './rules.js';
import { request, requestJson } from './api.js';
import { loadViewer, viewerMaterials, paintMaterials } from './viewer.js';
import { el } from './dom.js';
import { toCsv, csvDate } from './csv.js';

const loginBox = document.querySelector('#admin-login');
const loginMessage = document.querySelector('#login-message');
const loginForm = document.querySelector('#admin-form');
const loginUser = document.querySelector('#admin-user');
const loginPassword = document.querySelector('#admin-password');
const board = document.querySelector('#admin-board');
const boardMessage = document.querySelector('#board-message');
const statsBox = document.querySelector('#admin-stats');
const filtersBox = document.querySelector('#admin-filters');
const searchInput = document.querySelector('#admin-search');
const countLine = document.querySelector('#admin-count');
let allOrders = [];
let allStates = [];
let currentFilter = 'todas';
// Vistas previas del mes y créditos por cada una, que manda el servidor junto con las reservas.
let previewStats = null;
const csvButton = document.querySelector('#admin-csv');
const ordersBox = document.querySelector('#admin-orders');
const logoutButton = document.querySelector('#admin-logout');
const refreshButton = document.querySelector('#admin-refresh');
const modelDialog = document.querySelector('#model-dialog');
const modelTitle = document.querySelector('#model-dialog-title');
const modelStatus = document.querySelector('#model-dialog-status');
const adminViewer = document.querySelector('#admin-viewer');
const viewWhite = document.querySelector('#view-white');
const viewColor = document.querySelector('#view-color');
const viewDownload = document.querySelector('#view-download');
let openCode = '';
let openUrl = '';
let openMaterials = [];
const modelPhotos = document.querySelector('#model-photos');
const photoDialog = document.querySelector('#photo-dialog');
const photoTitle = document.querySelector('#photo-dialog-title');
const photoImage = document.querySelector('#photo-image');
const photoPrev = document.querySelector('#photo-prev');
const photoNext = document.querySelector('#photo-next');
let photoOrder = null;
let photoIndex = 0;

function setMessage(box, text, isError) {
  box.textContent = text || '';
  box.className = 'admin-message' + (isError ? ' error' : '');
}
// Se agrega a cada llamada del panel: si la sesión venció (401), se limpia lo cargado. El mensaje lo manda el servidor.
function endSessionOn401(error) {
  if (error.status === 401) {
    keepDrafts();
    clearBoard();
    // El mensaje del tablero se oculta con él: el aviso va al ingreso, que es lo que queda a la vista.
    setMessage(loginMessage, 'Tu sesión venció. Ingresa de nuevo.', true);
  }
  throw error;
}
function showBoard(visible) {
  board.hidden = !visible;
  loginBox.hidden = visible;
  logoutButton.hidden = !visible;
}
// Lo escrito sin guardar (notas, envío) sobrevive al reingreso, que recarga admin.html.
// Queda solo en esta pestaña (sessionStorage) y loadOrders lo devuelve a su reserva.
const DRAFTS_KEY = 'forma-panel-sin-guardar';
function keepDrafts() {
  const drafts = allOrders
    .filter((order) => order.draftNotes !== undefined || order.draftShipping)
    .map((order) => [order.code, { draftNotes: order.draftNotes, draftShipping: order.draftShipping }]);
  try {
    if (drafts.length) sessionStorage.setItem(DRAFTS_KEY, JSON.stringify(Object.fromEntries(drafts)));
  } catch {
    /* almacenamiento bloqueado: se pierde como antes */
  }
}
function takeDrafts() {
  try {
    const drafts = JSON.parse(sessionStorage.getItem(DRAFTS_KEY)) || {};
    sessionStorage.removeItem(DRAFTS_KEY);
    return drafts;
  } catch {
    return {};
  }
}
// Limpia lo cargado en pantalla (reservas, fotos y modelos) cuando la sesión termina.
function clearBoard() {
  ordersBox.replaceChildren();
  if (photoDialog.open) photoDialog.close();
  if (modelDialog.open) modelDialog.close();
  showBoard(false);
}

// Un dato de la tarjeta de reserva: título (dt) y contenido (dd).
function field(label, ...content) {
  return el('div', {}, el('dt', label), el('dd', {}, ...content));
}
// --- Resumen del mes, filtro por estado y buscador ---
function plainText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}
function stat(label, value, note) {
  return el('div', { className: 'admin-stat' }, el('span', label), el('strong', value), el('small', note));
}
// Las ventas se cuentan por la fecha de la reserva, no por la del pago, que el panel no registra.
function renderStats(orders) {
  const now = new Date();
  const inMonth = orders.filter((order) => {
    const date = new Date(order.createdAt);
    return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
  });
  const sum = (list) => list.reduce((total, order) => total + (Number(order.price) || 0), 0);
  const figures = (list) => list.reduce((total, order) => total + (Number(order.quantity) || 1), 0);
  const sold = inMonth.filter((order) => order.status === 'pagada' || order.status === 'enviada');
  const pending = orders.filter((order) => order.status === 'nueva' || order.status === 'contactada');
  const month = now.toLocaleString('es-CL', { month: 'long' });
  const active = inMonth.filter((order) => order.status !== 'cancelada').length;
  const since = now.getTime() - 28 * 24 * 60 * 60 * 1000;
  const lastWeeks = orders.filter(
    (order) => order.status !== 'cancelada' && new Date(order.createdAt).getTime() >= since
  ).length;
  const stats = [
    stat(
      'Vendido en ' + month,
      formatPrice(sum(sold)),
      figures(sold) + (figures(sold) === 1 ? ' figura pagada o enviada' : ' figuras pagadas o enviadas')
    ),
    stat(
      'Por cobrar',
      formatPrice(sum(pending)),
      pending.length + (pending.length === 1 ? ' reserva nueva o contactada' : ' reservas nuevas o contactadas')
    ),
    stat('Reservas en ' + month, String(active), 'sin contar las canceladas'),
    stat('Reservas en 4 semanas', String(lastWeeks), 'últimos 28 días, sin contar las canceladas'),
    previewStats
      ? stat(
          'Vistas previas en ' + month,
          String(previewStats.month),
          'unos ' + previewStats.month * previewStats.creditsEach + ' créditos (aprox.)'
        )
      : null
  ];
  statsBox.replaceChildren(...stats.filter(Boolean));
}
function renderFilters(orders, states) {
  filtersBox.replaceChildren();
  ['todas', ...states].forEach((state) => {
    const count = state === 'todas' ? orders.length : orders.filter((order) => order.status === state).length;
    if (state !== 'todas' && !count && currentFilter !== state) return;
    const all = state === 'todas';
    const button = el(
      'button',
      { type: 'button', ...(!all && { 'data-status': state }), 'aria-pressed': String(currentFilter === state) },
      !all && el('i'),
      all ? 'Todas' : STATE_LABELS[state] || state,
      el('b', String(count))
    );
    button.addEventListener('click', () => {
      currentFilter = state;
      renderOrders(allOrders, allStates);
    });
    filtersBox.append(button);
  });
}
function matchesSearch(order, query) {
  if (!query) return true;
  return [order.code, order.name, order.email, order.petName, order.notes, order.petNotes].some((value) =>
    plainText(value).includes(query)
  );
}
searchInput.addEventListener('input', () => renderOrders(allOrders, allStates));

// Las reservas que pasan el filtro por estado y la búsqueda: las de la lista y las que van al CSV.
function visibleOrders() {
  const query = plainText(searchInput.value.trim());
  return allOrders.filter(
    (order) => (currentFilter === 'todas' || order.status === currentFilter) && matchesSearch(order, query)
  );
}
function renderOrders(orders, states) {
  allOrders = orders;
  allStates = states;
  renderStats(orders);
  renderFilters(orders, states);
  const visible = visibleOrders();
  csvButton.disabled = !visible.length;
  countLine.textContent =
    visible.length === orders.length ? '' : 'Mostrando ' + visible.length + ' de ' + orders.length + ' reservas.';

  ordersBox.replaceChildren();
  if (!orders.length) {
    ordersBox.append(
      el(
        'p',
        { className: 'admin-empty' },
        'Todavía no hay reservas. Aparecerán aquí cuando alguien reserve su figura.'
      )
    );
    return;
  }
  if (!visible.length) {
    ordersBox.append(
      el('p', { className: 'admin-empty' }, 'No hay reservas que coincidan con el filtro o la búsqueda.')
    );
    return;
  }
  visible.forEach((order) => {
    const card = el('dl', { className: 'order-card', 'data-status': order.status });
    const date = new Date(order.createdAt);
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
    card.append(
      field('Reserva', el('strong', order.code), el('small', when)),
      field(
        'Figura',
        el('strong', figureText(order) + ', ' + formatPrice(order.price)),
        order.extrasText && el('small', order.extrasText),
        el(
          'small',
          (order.petName || 'Sin nombre') + ', ' + (SPECIES_LABELS[order.species] || order.species || '').toLowerCase()
        )
      ),
      order.dataDeletedAt ? field('Cliente', 'Datos borrados') : field('Cliente', order.name, el('br'), mail)
    );

    const select = el(
      'select',
      { 'aria-label': 'Estado de la reserva ' + order.code },
      ...states.map((state) =>
        el('option', { value: state, selected: state === order.status }, STATE_LABELS[state] || state)
      )
    );
    select.addEventListener('change', async () => {
      // Con las flechas del teclado cada paso dispara "change": sin esta pregunta, recorrer la lista mandaría correos.
      const label = (STATE_LABELS[select.value] || select.value).toLowerCase();
      if (
        STATUS_MAIL.includes(select.value) &&
        !window.confirm('Se avisará por correo al cliente que su reserva quedó ' + label + '. ¿Seguir?')
      ) {
        select.value = order.status;
        return;
      }
      select.disabled = true;
      try {
        // El correo de "va en camino" lleva el envío guardado: si quedó escrito sin guardar, se guarda primero.
        if (select.value === 'enviada' && order.draftShipping) {
          order.shipping = (
            await postOrder(order, 'shipping', order.draftShipping, 'No se pudo guardar el envío.')
          ).shipping;
          delete order.draftShipping;
        }
        const result = await postOrder(order, 'status', { status: select.value }, 'No se pudo guardar el estado.');
        order.status = result.status;
        renderOrders(orders, states);
        // Las tarjetas se vuelven a dibujar: el foco vuelve al selector de esta reserva (si sigue visible con el filtro).
        ordersBox.querySelector('select[aria-label="Estado de la reserva ' + order.code + '"]')?.focus();
        setMessage(
          boardMessage,
          'Reserva ' +
            order.code +
            ' marcada como ' +
            (STATE_LABELS[result.status] || result.status).toLowerCase() +
            '.'
        );
      } catch (error) {
        select.value = order.status;
        select.disabled = false;
        setMessage(boardMessage, error.message, true);
      }
    });
    const view = el(
      'button',
      // El nombre accesible lleva el código: con lector de pantalla, cada tarjeta repetía "Ver en 3D" sin decir de cuál.
      {
        type: 'button',
        disabled: !order.hasModel,
        'aria-label': (order.hasModel ? 'Ver en 3D la reserva ' : 'Sin copia del modelo de la reserva ') + order.code
      },
      order.hasModel ? 'Ver en 3D' : 'Sin copia del modelo'
    );
    view.addEventListener('click', () => openModel(order));
    const download = el(
      'button',
      { type: 'button', hidden: !order.hasModel, 'aria-label': 'Descargar el modelo de la reserva ' + order.code },
      'Descargar modelo'
    );
    download.addEventListener('click', async () => {
      download.disabled = true;
      try {
        await downloadModel(order.code);
      } catch (error) {
        setMessage(boardMessage, error.message, true);
      } finally {
        download.disabled = false;
      }
    });
    card.append(el('div', { className: 'order-actions' }, select, view, download));
    const notesField = (label, ...content) =>
      card.append(Object.assign(field(label, ...content), { className: 'order-notes' }));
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
    // También en pagada: así el envío queda guardado antes de marcarla enviada y va en el correo de "va en camino".
    if (order.status === 'pagada' || order.status === 'enviada') card.append(shippingEditor(order));
    card.append(notesEditor(order));
    ordersBox.append(card);
  });
}

// --- Datos que el taller agrega a la reserva: envío y notas internas ---
function shortDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('es-CL', { dateStyle: 'medium' });
}
function textField(id, label, input) {
  input.id = id;
  return el('div', { className: 'field-block' }, el('label', { htmlFor: id }, label), input);
}
function editor(label, ...content) {
  return Object.assign(field(label, el('div', { className: 'order-edit' }, ...content)), { className: 'order-notes' });
}
function postOrder(order, kind, payload, fallback) {
  return requestJson(
    '/api/admin/orders/' + order.code + '/' + kind,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) },
    fallback
  ).catch(endSessionOn401);
}
async function saveDetail(order, kind, payload, button, onSaved) {
  button.disabled = true;
  try {
    onSaved(await postOrder(order, kind, payload, 'No se pudo guardar.'));
  } catch (error) {
    setMessage(boardMessage, error.message, true);
  } finally {
    button.disabled = false;
  }
}
function shippingEditor(order) {
  const carrier = el('input', {
    type: 'text',
    maxLength: 60,
    autocomplete: 'off',
    value: order.draftShipping?.carrier ?? order.shipping?.carrier ?? ''
  });
  const number = el('input', {
    type: 'text',
    maxLength: 60,
    autocomplete: 'off',
    value: order.draftShipping?.number ?? order.shipping?.number ?? ''
  });
  // Lo escrito sin guardar queda en la reserva: el panel se redibuja al buscar, filtrar o cambiar otro estado.
  const keep = () => (order.draftShipping = { carrier: carrier.value, number: number.value });
  carrier.addEventListener('input', keep);
  number.addEventListener('input', keep);
  const save = el(
    'button',
    { type: 'button', className: 'button button-light', 'aria-label': 'Guardar el envío de la reserva ' + order.code },
    'Guardar envío'
  );
  save.addEventListener('click', () =>
    saveDetail(order, 'shipping', { carrier: carrier.value, number: number.value }, save, (result) => {
      order.shipping = result.shipping;
      delete order.draftShipping;
      setMessage(boardMessage, 'Envío de la reserva ' + order.code + ' guardado.');
    })
  );
  return editor(
    'Envío',
    textField('carrier-' + order.code, 'Empresa de envío', carrier),
    textField('shipping-number-' + order.code, 'Número de seguimiento', number),
    save
  );
}
function notesEditor(order) {
  const notes = el('textarea', { rows: 2, maxLength: 1000, value: order.draftNotes ?? order.internalNotes ?? '' });
  notes.addEventListener('input', () => (order.draftNotes = notes.value));
  const save = el(
    'button',
    { type: 'button', className: 'button button-light', 'aria-label': 'Guardar la nota de la reserva ' + order.code },
    'Guardar nota'
  );
  save.addEventListener('click', () =>
    saveDetail(order, 'notes', { notes: notes.value }, save, (result) => {
      order.internalNotes = result.notes;
      delete order.draftNotes;
      notes.value = result.notes;
      setMessage(boardMessage, 'Nota de la reserva ' + order.code + ' guardada.');
    })
  );
  const box = textField('notes-' + order.code, 'Nota interna de la reserva ' + order.code, notes);
  // El título "Notas internas" ya lo dice a la vista: la etiqueta queda solo para el lector de pantalla.
  box.querySelector('label').className = 'visually-hidden';
  return editor('Notas internas (solo las ves tú)', box, save);
}

// --- Fotos del cliente: enlaces directos (la cookie de sesión va sola) y diferidos, así el panel no baja
// todas las fotos de todas las reservas al abrir, solo las que se ven ---
function photoLabel(photo) {
  return ANGLE_LABELS[photo.label] || '';
}
function photoSrc(photo) {
  return '/api/admin/photo/' + photo.file;
}
function photoThumb(order, index) {
  const photo = order.photos[index];
  const label = photoLabel(photo);
  const image = el('img', { alt: '', loading: 'lazy', src: photoSrc(photo) });
  const button = el(
    'button',
    {
      type: 'button',
      className: 'photo-thumb',
      'aria-label': 'Ver foto ' + (index + 1) + (label ? ' (' + label + ')' : '') + ' de la reserva ' + order.code
    },
    image,
    label && el('span', label)
  );
  image.addEventListener(
    'error',
    () => {
      button.classList.add('failed');
      button.disabled = true;
    },
    { once: true }
  );
  button.addEventListener('click', () => openPhoto(order, index));
  return button;
}
function showPhoto() {
  const photo = photoOrder.photos[photoIndex];
  const label = photoLabel(photo);
  photoTitle.textContent =
    (photoOrder.petName || 'Sin nombre') +
    ', foto ' +
    (photoIndex + 1) +
    ' de ' +
    photoOrder.photos.length +
    (label ? ' (' + label.toLowerCase() + ')' : '');
  photoPrev.hidden = photoNext.hidden = photoOrder.photos.length < 2;
  photoImage.src = photoSrc(photo);
}
function openPhoto(order, index) {
  photoOrder = order;
  photoIndex = index;
  showPhoto();
  if (!photoDialog.open) photoDialog.showModal();
}
function stepPhoto(step) {
  if (!photoOrder) return;
  photoIndex = (photoIndex + step + photoOrder.photos.length) % photoOrder.photos.length;
  showPhoto();
}
photoPrev.addEventListener('click', () => stepPhoto(-1));
photoNext.addEventListener('click', () => stepPhoto(1));
photoDialog.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowLeft') stepPhoto(-1);
  if (event.key === 'ArrowRight') stepPhoto(1);
});
photoDialog.addEventListener('close', () => {
  photoOrder = null;
});
document.querySelector('#photo-close').addEventListener('click', () => photoDialog.close());
photoDialog.addEventListener('click', (event) => {
  if (event.target === photoDialog) photoDialog.close();
});

// --- Modelos: el visor los abre por enlace directo. La descarga se pide aparte para que, si la sesión venció,
// se vea el aviso en vez de bajar un archivo de error con nombre .glb ---
function modelSrc(code) {
  return '/api/admin/model/' + code;
}
async function downloadModel(code) {
  const response = await request(modelSrc(code), {}, 'No se pudo obtener el modelo.').catch(endSessionOn401);
  const url = URL.createObjectURL(await response.blob());
  const link = el('a', { href: url, download: code + '.glb' });
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function setModelStatus(text, isError) {
  modelStatus.textContent = text || '';
  modelStatus.className = 'model-dialog-status' + (isError ? ' error' : '');
}
// En blanco (como se imprime) o con los colores del modelo generado.
function applyModelFinish(white) {
  paintMaterials(openMaterials, white);
  viewWhite.setAttribute('aria-pressed', String(white));
  viewColor.setAttribute('aria-pressed', String(!white));
}
// El visor conserva el último modelo aunque el siguiente falle: se oculta hasta que cargue el de esta reserva.
function showViewer(visible) {
  adminViewer.style.visibility = visible ? 'visible' : 'hidden';
}
adminViewer.addEventListener('load', () => {
  if (!openUrl || adminViewer.getAttribute('src') !== openUrl) return;
  showViewer(true);
  openMaterials = viewerMaterials(adminViewer);
  applyModelFinish(true);
  viewWhite.disabled = viewColor.disabled = false;
  setModelStatus('Arrastra para girarla. Con la rueda, acércala.');
});
adminViewer.addEventListener('error', () => {
  showViewer(false);
  setModelStatus('El archivo del modelo no se pudo abrir.', true);
});

function openModel(order) {
  openCode = order.code;
  openMaterials = [];
  modelTitle.textContent = (order.petName || 'Sin nombre') + ', ' + order.measure + ', ' + order.code;
  viewWhite.disabled = viewColor.disabled = true;
  showViewer(false);
  // Las fotos del cliente quedan junto al modelo para comparar.
  modelPhotos.replaceChildren();
  (order.photos || []).forEach((photo, index) => modelPhotos.append(photoThumb(order, index)));
  modelPhotos.hidden = !modelPhotos.childElementCount;
  setModelStatus('Cargando el modelo…');
  modelDialog.showModal();
  openUrl = modelSrc(order.code);
  adminViewer.setAttribute('src', openUrl);
  loadViewer().catch((error) => setModelStatus(error.message, true));
}
modelDialog.addEventListener('close', () => {
  showViewer(false);
  adminViewer.removeAttribute('src');
  openUrl = '';
  openCode = '';
  openMaterials = [];
});
document.querySelector('#model-close').addEventListener('click', () => modelDialog.close());
modelDialog.addEventListener('click', (event) => {
  if (event.target === modelDialog) modelDialog.close();
});
viewWhite.addEventListener('click', () => applyModelFinish(true));
viewColor.addEventListener('click', () => applyModelFinish(false));
viewDownload.addEventListener('click', () => {
  if (openCode) downloadModel(openCode).catch((error) => setModelStatus(error.message, true));
});

// --- Mensajes del formulario de contacto: solo para leer; se responden por correo ---
const contactsBox = document.querySelector('#admin-contacts');
async function loadContacts() {
  const { contacts } = await requestJson('/api/admin/contact', {}, 'No se pudieron cargar los mensajes.').catch(
    endSessionOn401
  );
  contactsBox.replaceChildren(
    ...(contacts.length
      ? contacts.map((contact) => {
          const date = new Date(contact.at);
          const reply = el(
            'a',
            {
              href:
                'mailto:' +
                encodeURIComponent(contact.email) +
                '?subject=' +
                encodeURIComponent('Tu mensaje a AMIGUITO 3D')
            },
            contact.email
          );
          return el(
            'dl',
            { className: 'order-card' },
            field(
              'Fecha',
              Number.isNaN(date.getTime())
                ? ''
                : date.toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' })
            ),
            field('De', contact.name, el('br'), reply),
            Object.assign(field('Mensaje', contact.message), { className: 'order-notes contact-text' })
          );
        })
      : [el('p', { className: 'admin-empty' }, 'Todavía no hay mensajes del formulario de contacto.')])
  );
}

async function loadOrders() {
  // Los mensajes se cargan aparte: si fallan, las reservas se ven igual.
  loadContacts().catch((error) => setMessage(boardMessage, error.message, true));
  setMessage(boardMessage, 'Cargando reservas…');
  const result = await requestJson('/api/admin/orders', {}, 'No se pudieron cargar las reservas.').catch(
    endSessionOn401
  );
  showBoard(true);
  previewStats = result.previews || null;
  // "Actualizar" trae reservas nuevas: lo escrito sin guardar (notas, envío) pasa a la reserva recién cargada.
  const before = new Map(allOrders.map((order) => [order.code, order]));
  const kept = takeDrafts();
  result.orders.forEach((order) => {
    const old = before.get(order.code) || kept[order.code];
    if (old?.draftNotes !== undefined) order.draftNotes = old.draftNotes;
    if (old?.draftShipping) order.draftShipping = old.draftShipping;
  });
  renderOrders(result.orders, result.states);
  setMessage(boardMessage, '');
}

// --- Exportar a CSV: las reservas que se ven con el filtro y la búsqueda actuales ---
const CSV_COLUMNS = [
  ['Código', (order) => order.code],
  ['Fecha', (order) => csvDate(order.createdAt)],
  ['Estado', (order) => STATE_LABELS[order.status] || order.status],
  ['Cliente', (order) => order.name],
  ['Correo', (order) => order.email],
  ['Mascota', (order) => order.petName],
  ['Especie', (order) => SPECIES_LABELS[order.species] || order.species],
  ['Talla', (order) => order.measure],
  ['Acabado', (order) => (order.finish === 'pintada' ? 'Pintada' : 'En blanco')],
  ['Extras', (order) => order.extrasText],
  ['Cantidad', (order) => order.quantity || 1],
  ['Precio', (order) => order.price],
  ['Regalo para', (order) => (order.gift ? order.giftTo || 'Sí' : '')],
  ['Dedicatoria', (order) => order.giftMessage],
  ['Comentarios', (order) => order.notes],
  ['Detalles de la mascota', (order) => order.petNotes],
  ['Empresa de envío', (order) => order.shipping?.carrier],
  ['Número de seguimiento', (order) => order.shipping?.number],
  ['Notas internas', (order) => order.internalNotes]
];
csvButton.addEventListener('click', () => {
  const orders = visibleOrders();
  const csv = toCsv([
    CSV_COLUMNS.map(([title]) => title),
    ...orders.map((order) => CSV_COLUMNS.map(([, get]) => get(order)))
  ]);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = el('a', { href: url, download: 'reservas-forma-' + new Date().toLocaleDateString('sv-SE') + '.csv' });
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  setMessage(boardMessage, orders.length + (orders.length === 1 ? ' reserva exportada.' : ' reservas exportadas.'));
});
async function enter() {
  try {
    await loadOrders();
    setMessage(loginMessage, '');
  } catch (error) {
    showBoard(false);
    // Sin sesión es lo normal al llegar: se pide ingresar, sin marcarlo como error.
    if (error.status === 401) setMessage(loginMessage, 'Ingresa con tu usuario y tu clave.');
    else setMessage(loginMessage, error.message, true);
  }
}
async function logout() {
  try {
    await fetch('/api/admin/logout', { method: 'POST' });
  } catch {}
  takeDrafts(); // al salir a propósito, lo no guardado se descarta
  clearBoard();
  window.location.href = 'admin.html';
}
// Ingreso: con la sesión abierta se recarga la página, igual que al entrar con la sesión ya activa.
loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!loginUser.value.trim() || !loginPassword.value) {
    setMessage(loginMessage, 'Escribe tu usuario y tu clave.', true);
    return;
  }
  setMessage(loginMessage, 'Ingresando…');
  try {
    await request(
      '/api/admin/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ user: loginUser.value.trim(), password: loginPassword.value })
      },
      'No se pudo ingresar.'
    );
    loginPassword.value = '';
    window.location.replace('admin.html');
  } catch (error) {
    loginPassword.value = '';
    setMessage(loginMessage, error.message, true);
  }
});
logoutButton.addEventListener('click', logout);
refreshButton.addEventListener('click', () =>
  loadOrders().catch((error) => setMessage(boardMessage, error.message, true))
);
enter();
