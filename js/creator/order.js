// Reserva de la figura: tamaño, acabado (en blanco o pintada), cantidad, total y envío del pedido.
// También arma las opciones que se eligen antes de generar (estilo, formato y base, en #look-options): cambian la
// imagen, así que van en el paso 1, pero su precio se suma aquí.
import { el, PHONE_QUERY, showFieldError, clearFieldError } from '../dom.js';
import { loadCatalog } from '../catalog.js';
import { requestJson, jsonPost } from '../api.js';
import {
  BASE_NAME_MAX,
  MAX_PREVIEWS,
  LAST_ORDER_KEY,
  maxQuantity,
  canPaint,
  unitPrice,
  pickOption,
  formatPrice,
  transferRows,
  ORDER_CODE,
  TRANSFER_DAYS
} from '../rules.js';
import { loadSite, payMode, readLastOrder } from '../site.js';
import { state, notifyChange, onChange } from './shared.js';
import { clearDraft, resumeSaving, flushDraft } from './draft.js';
import { COMUNAS } from '../comunas.js';

const orderForm = document.querySelector('#order-form');
const sizeOptions = document.querySelector('#size-options');
const orderName = document.querySelector('#order-name');
const orderEmail = document.querySelector('#order-email');
const orderSubmit = document.querySelector('#order-submit');
const orderContinue = document.querySelector('#order-continue');
const stepFigure = document.querySelector('#order-step-figure');
const stepData = document.querySelector('#order-step-data');
const orderSummary = document.querySelector('#order-summary');
const orderSummaryList = document.querySelector('#order-summary-list');
const orderPhone = document.querySelector('#order-phone');
const orderRegion = document.querySelector('#order-region');
const orderCommune = document.querySelector('#order-commune');
const orderAddress = document.querySelector('#order-address');
const orderStatus = document.querySelector('#order-status');
const paintOption = document.querySelector('#paint-option');
const paintPrice = document.querySelector('#paint-price');
const finishNote = document.querySelector('#finish-note');
const orderTotal = document.querySelector('#order-total');
const extrasBox = document.querySelector('#extras-options');
const lookBox = document.querySelector('#look-options');
const giftInput = document.querySelector('#order-gift');
const giftFields = document.querySelector('#gift-fields');
const orderBar = document.querySelector('#order-bar');
const orderBarTotal = document.querySelector('#order-bar-total');
const orderBarButton = orderBar.querySelector('button');
const phoneQuery = window.matchMedia(PHONE_QUERY);
let orderBusy = false;
let orderSent = false;
let catalogSizes = [];
let sizesFailed = false;
const SIZES_ERROR = 'No pudimos cargar los tamaños. Recarga la página para intentarlo de nuevo.';
let catalogExtras = { formatos: [], estilos: [], bases: [], cantidadMaxima: 10 };
// El nombre que va en la base es el de la mascota ("¿Cómo se llama?", en la primera parte): se pide una sola vez.
const petNameInput = document.querySelector('#pet-name');
let baseNameInput = null;
let baseNameBox = null;
// Muestra la caja del nombre (y la deja lista para escribir) o la oculta si la base ya no lleva nombre.
function showBaseName(show) {
  if (!baseNameBox) return;
  if (show) {
    baseNameBox.hidden = false;
    baseNameInput.value = petNameInput.value;
    baseNameInput.focus();
  } else if (!selectedExtras().base.conNombre) baseNameBox.hidden = true;
}
let quantityInput = null;

orderForm.addEventListener('input', (event) => clearFieldError(event.target));

export function setOrderStatus(message, kind) {
  orderStatus.textContent = message || '';
  orderStatus.className = 'order-status' + (kind ? ' ' + kind : '');
}
function selectedSize() {
  return checkedValue('size', '');
}
function selectedFinish() {
  return checkedValue('finish', 'blanco');
}
// Botón de reservar: solo con una vista previa lista y sin otra en curso.
export function syncOrderButtons() {
  orderSubmit.disabled = state.generationBusy || orderBusy || orderSent || !state.hasGeneratedModel || !selectedSize();
  orderContinue.disabled = state.generationBusy || orderSent || !state.hasGeneratedModel || !selectedSize();
  // El aviso del nombre depende de los intentos que quedan, que cambian también si la vista previa falla.
  if (!stepData.hidden) showSummary();
  updateOrderBar();
}

// --- Dos partes: la figura (tamaño, acabado, cantidad y total) y, al confirmar, los datos y la dirección ---
for (const region of Object.keys(COMUNAS)) orderRegion.append(el('option', { value: region }, region));
// Las comunas aparecen recién al elegir la región, y solo las de esa región.
function fillCommunes() {
  const keep = orderCommune.value;
  const list = COMUNAS[orderRegion.value] || [];
  orderCommune.replaceChildren(
    el('option', { value: '' }, list.length ? 'Elige tu comuna' : 'Primero elige la región'),
    ...list.map((commune) => el('option', { value: commune }, commune))
  );
  orderCommune.disabled = !list.length;
  if (list.includes(keep)) orderCommune.value = keep;
}
orderRegion.addEventListener('change', fillCommunes);
export function showOrderStep(step, focus = false) {
  const data = step === 'data';
  stepFigure.hidden = data;
  stepData.hidden = !data;
  // Entra con una transición suave (ver .order-step.entering), en vez de cambiar de golpe.
  const shown = data ? stepData : stepFigure;
  shown.classList.remove('entering');
  void shown.offsetWidth;
  shown.classList.add('entering');
  if (data) showSummary();
  // El foco va al resumen (o a "Continuar") y no a un campo: así no se abre el teclado y se ve todo lo que falta.
  if (focus) {
    (data ? orderSummary : orderContinue).focus({ preventScroll: true });
    shown.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  updateOrderBar();
}
// Corrigió el nombre después de la vista previa: la base lleva el de la imagen, y se dice antes de reservar.
function engravedWarning() {
  const engraved = state.lookOptions?.baseName;
  // Recortado en el mismo orden que al pedir la imagen (aquí a 24 letras, y después el servidor junta los espacios).
  const current = petDetails().petName?.trim().slice(0, BASE_NAME_MAX).replace(/\s+/g, ' ').trim();
  if (!engraved || !current || current.toUpperCase() === engraved.toUpperCase()) return '';
  return (
    'La base dice «' +
    engraved +
    '». Para que diga «' +
    current +
    (state.attempts >= MAX_PREVIEWS ? '», escríbenos antes de reservar.' : '», toca «Probar otra» antes de reservar.')
  );
}
// Lo que eligió, una cosa por línea, con el total: así revisa su pedido antes de dejar sus datos.
function showSummary() {
  const size = catalogSizes.find((item) => item.id === selectedSize());
  const extras = selectedExtras();
  const warning = engravedWarning();
  const rows = [
    ['Amiguito', lookSummary(state.lookOptions) || 'Realista · Amiguito · Sin base'],
    ...(warning ? [['Ojo', warning]] : []),
    ['Tamaño', size ? size.medida + ' (' + size.nombre + ')' : ''],
    ['Acabado', selectedFinish() === 'pintada' ? 'Pintado por el taller' : 'En blanco, listo para pintar'],
    ['Cantidad', extras.quantity > 1 ? extras.quantity + ' amiguitos' : '1 amiguito'],
    ['Total', (orderTotal.querySelector('strong')?.textContent || '') + ' más envío']
  ];
  orderSummaryList.replaceChildren(...rows.flatMap(([label, value]) => [el('dt', label), el('dd', value)]));
}
orderContinue.addEventListener('click', () => showOrderStep('data', true));
document.querySelector('#order-back').addEventListener('click', () => showOrderStep('figure', true));

// Barra fija en celular con el total y "Reservar": aparece cuando ya se puede reservar y el formulario no está a la vista.
function updateOrderBar() {
  const box = orderForm.getBoundingClientRect();
  // Apenas asoma el formulario la barra se va: si no, tapaba la cantidad o el total.
  const formOnScreen = box.top < window.innerHeight && box.bottom > 0;
  // En la pestaña "Sus fotos" el pedido no está en la página (offsetParent nulo): ahí la barra no tiene a dónde llevar.
  const show =
    phoneQuery.matches &&
    orderForm.offsetParent !== null &&
    !(stepData.hidden ? orderContinue : orderSubmit).disabled &&
    !formOnScreen;
  // Dice lo que hace: en la primera parte lleva a "Continuar", en la segunda a "Reservar".
  orderBarButton.textContent = stepData.hidden ? 'Continuar' : 'Reservar';
  orderBar.classList.toggle('visible', show);
  orderBar.setAttribute('aria-hidden', String(!show));
  orderBarButton.tabIndex = show ? 0 : -1;
}
let orderBarQueued = false;
function queueOrderBar() {
  if (orderBarQueued) return;
  orderBarQueued = true;
  window.setTimeout(() => {
    orderBarQueued = false;
    updateOrderBar();
  }, 60);
}
window.addEventListener('scroll', queueOrderBar, { passive: true });
window.addEventListener('resize', queueOrderBar);
phoneQuery.addEventListener('change', queueOrderBar);
// Lleva al formulario: al primer dato que falta o, si están todos, al botón de reservar.
orderBarButton.addEventListener('click', () => {
  const missing = stepData.hidden
    ? null
    : [orderName, orderEmail, orderPhone, orderRegion, orderCommune, orderAddress].find((input) => !input.value.trim());
  const target = stepData.hidden ? orderContinue : missing || orderSubmit;
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  target.focus({ preventScroll: true });
  updateOrderBar();
});

export const isReserved = () => orderSubmit.textContent === 'Reserva enviada';
// Una vista previa nueva quedó lista: se puede reservar.
export function previewReady(id, options, chosen) {
  state.taskId = id;
  state.lookOptions = options;
  state.chosen = chosen;
  state.hasGeneratedModel = true;
  orderSent = false;
  // Tras una reserva, una figura nueva se puede reservar de nuevo y vuelve a guardarse en el borrador.
  if (isReserved()) {
    stepFigure.hidden = false;
    orderForm.querySelector('[data-pay-text="intro"]').hidden = false;
  }
  orderSubmit.textContent = 'Reservar mi amiguito';
  // La imagen puede traer otras opciones que la anterior: el total y el resumen de los datos se ponen al día.
  updateOrderTotal();
  // Sin tallas no se puede reservar: se repite el motivo, que salió con esta pestaña todavía oculta.
  if (sizesFailed) setOrderStatus(SIZES_ERROR, 'error');
  else setOrderStatus('Revisa el tamaño y completa tus datos para reservar.');
  resumeSaving();
}

// --- Extras del pedido: formato, estilo, base y cantidad (las opciones y recargos vienen de data/catalog.json) ---
function checkedValue(name, fallback) {
  const checked = document.querySelector('input[name="' + name + '"]:checked');
  return checked ? checked.value : fallback;
}
function selectedExtras() {
  const find = (list, id) => pickOption(list, id) || { id: '', precio: 0 };
  const formato = find(catalogExtras.formatos, checkedValue('format', ''));
  const estilo = find(catalogExtras.estilos, checkedValue('style', ''));
  const base = find(catalogExtras.bases, checkedValue('base', ''));
  const max = maxQuantity(catalogExtras);
  const quantity = Math.min(max, Math.max(1, Math.round(Number(quantityInput && quantityInput.value) || 1)));
  return {
    formato,
    estilo,
    base,
    baseName: base.conNombre ? petNameInput.value.trim().slice(0, BASE_NAME_MAX) : '',
    quantity
  };
}
// Lo que se manda al generar la vista previa (y lo que el servidor usa al reservar).
export function lookChoices() {
  const extras = selectedExtras();
  return { format: extras.formato.id, style: extras.estilo.id, base: extras.base.id, baseName: extras.baseName };
}
// Las mismas opciones, para mostrar un resumen junto a la vista previa.
export function lookSummary(options) {
  const name = (list, id) => list.find((item) => item.id === id)?.nombre || '';
  return [
    name(catalogExtras.estilos, options?.style),
    name(catalogExtras.formatos, options?.format),
    name(catalogExtras.bases, options?.base) + (options?.baseName ? ' «' + options.baseName + '»' : '')
  ]
    .filter(Boolean)
    .join(' · ');
}
function priceLabel(value) {
  return Number(value) > 0 ? '+' + formatPrice(value) : 'Incluido';
}
// Una opción para elegir con un círculo: la talla o un extra. El precio va destacado: lo que suma se nota.
function choice(name, value, checked, title, detail, onChange, price = '') {
  const input = el('input', { type: 'radio', name, value, checked });
  input.addEventListener('change', onChange);
  const priceText = price && el('b', { className: 'option-price' }, price);
  return el('label', { className: 'size-option' }, input, el('strong', title), el('small', detail, priceText));
}
function buildChoiceGroup(legend, name, options) {
  if (!options || !options.length) return null;
  return el(
    'fieldset',
    { className: 'size-options extras-group' },
    el('legend', legend),
    ...options.map((option, index) => {
      const label = choice(
        name,
        option.id,
        index === 0,
        option.nombre,
        option.detalle + (Number(option.precio) > 0 ? ', ' : ', Incluido'),
        () => {
          updateOrderTotal();
          notifyChange();
          // Base con nombre y la mascota sin nombre: aparece aquí mismo una caja para escribirlo.
          if (name === 'base') showBaseName(option.conNombre && !petNameInput.value.trim());
        },
        Number(option.precio) > 0 ? priceLabel(option.precio) : ''
      );
      if (option.conNombre) label.dataset.conNombre = '1';
      return label;
    })
  );
}
function buildExtras(extras) {
  if (!extras || !extrasBox) return;
  catalogExtras = { ...catalogExtras, ...extras };
  extrasBox.replaceChildren();
  const groups = [
    buildChoiceGroup('Estilo', 'style', extras.estilos),
    buildChoiceGroup('Formato', 'format', extras.formatos),
    buildChoiceGroup('Base', 'base', extras.bases)
  ].filter(Boolean);
  lookBox.append(...groups);

  petNameInput.addEventListener('input', () => {
    baseNameInput.value = petNameInput.value;
    updateOrderTotal();
    notifyChange();
  });
  // Caja para el nombre junto a la base, solo si falta: es el mismo nombre de "¿Cómo se llama?" (se copian entre sí).
  baseNameInput = el('input', {
    id: 'base-name',
    type: 'text',
    maxLength: BASE_NAME_MAX,
    autocomplete: 'off',
    placeholder: 'Ej.: Luna'
  });
  baseNameInput.addEventListener('input', () => {
    petNameInput.value = baseNameInput.value;
    updateOrderTotal();
    notifyChange();
  });
  baseNameBox = el(
    'div',
    { className: 'field-block base-name', hidden: true },
    el('label', { htmlFor: 'base-name' }, '¿Cómo se llama?'),
    baseNameInput,
    el('small', 'Va grabado en la base, en mayúsculas.')
  );
  lookBox.append(baseNameBox);
  // Al recargar, el navegador puede dejar marcada la base con nombre sin avisar: la caja se revisa en cada cambio.
  onChange(() => {
    if (selectedExtras().base.conNombre && !petNameInput.value.trim()) baseNameBox.hidden = false;
  });

  // Cantidad, con botones para sumar y restar.
  const max = maxQuantity(extras);
  const minus = el('button', { type: 'button', 'aria-label': 'Uno menos' }, '−');
  const plus = el('button', { type: 'button', 'aria-label': 'Uno más' }, '+');
  quantityInput = el('input', {
    id: 'order-quantity',
    name: 'quantity',
    type: 'number',
    min: 1,
    max,
    value: 1,
    inputMode: 'numeric'
  });
  const step = (delta) => {
    quantityInput.value = Math.min(max, Math.max(1, (Number(quantityInput.value) || 1) + delta));
    updateOrderTotal();
  };
  minus.addEventListener('click', () => step(-1));
  plus.addEventListener('click', () => step(1));
  quantityInput.addEventListener('input', updateOrderTotal);
  quantityInput.addEventListener('change', () => step(0));
  extrasBox.append(
    el(
      'div',
      { className: 'quantity-field' },
      el('label', { htmlFor: 'order-quantity' }, 'Cantidad'),
      el('div', { className: 'quantity-stepper' }, minus, quantityInput, plus),
      el('small', 'Hasta ' + max + ' amiguitos iguales por reserva.')
    )
  );
}
// Muestra el recargo de pintarla según la talla elegida y el total de la reserva.
function updateOrderTotal() {
  const size = catalogSizes.find((item) => item.id === selectedSize());
  const paintable = canPaint(size);
  paintOption.hidden = !paintable;
  if (!paintable && selectedFinish() === 'pintada')
    orderForm.querySelector('input[name="finish"][value="blanco"]').checked = true;
  paintPrice.replaceChildren(
    ...(paintable
      ? [el('b', { className: 'option-price' }, '+' + formatPrice(size.pintada)), ', por el taller']
      : ['por el taller'])
  );
  const painted = paintable && selectedFinish() === 'pintada';
  finishNote.hidden = !painted;
  const extras = selectedExtras();
  // La caja del nombre: a la vista si la base lleva nombre y falta (también al recuperar un borrador); fuera si no lleva.
  if (baseNameBox) {
    if (!extras.base.conNombre) baseNameBox.hidden = true;
    else if (!petNameInput.value.trim()) baseNameBox.hidden = false;
  }
  orderTotal.hidden = !size;
  if (size) {
    // Con una vista previa se cobran las opciones de esa imagen, no las que se estén mirando para pedir otra.
    const look = state.lookOptions;
    const unit = unitPrice(size, painted, [
      look ? pickOption(catalogExtras.formatos, look.format) : extras.formato,
      look ? pickOption(catalogExtras.estilos, look.style) : extras.estilo,
      look ? pickOption(catalogExtras.bases, look.base) : extras.base
    ]);
    orderTotal.replaceChildren(
      'Total ',
      el('strong', formatPrice(unit * extras.quantity)),
      ' más envío',
      extras.quantity > 1 ? el('small', extras.quantity + ' × ' + formatPrice(unit)) : ''
    );
    orderBarTotal.replaceChildren(el('strong', formatPrice(unit * extras.quantity)), el('small', 'más envío'));
  }
  if (!stepData.hidden) showSummary();
}
orderForm
  .querySelectorAll('input[name="finish"]')
  .forEach((radio) => radio.addEventListener('change', updateOrderTotal));

// Regalo: la casilla muestra "Para quién" y la dedicatoria.
function showGiftFields() {
  giftFields.hidden = !giftInput.checked;
  giftInput.setAttribute('aria-expanded', String(giftInput.checked));
}
giftInput.addEventListener('change', showGiftFields);

// Los datos de la reserva salen del formulario por el atributo name de cada campo: un campo nuevo con name se
// guarda en el borrador, se recupera y se envía sin tocar este archivo. Los textos van sin espacios en los bordes.
function orderData() {
  const data = Object.fromEntries(
    [...new FormData(orderForm)].map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value])
  );
  // El +56 está fijo en la página: se agrega aquí (si igual lo escribió, no se repite).
  if (data.phone) data.phone = '+56 ' + data.phone.replace(/^\+?56\s*/, '');
  return data;
}

// --- Borrador: todo el formulario de la reserva, para guardarlo y recuperarlo ---
export function readOrderChoices() {
  const look = [...lookBox.querySelectorAll('input')]
    .filter((input) => (input.type === 'radio' ? input.checked : true))
    .map((input) => [input.name, input.value]);
  return { ...Object.fromEntries(new FormData(orderForm)), ...Object.fromEntries(look) };
}
// Devuelve cada dato a su campo por el nombre. Una opción que ya no exista en el catálogo se ignora y queda la que
// había; una casilla marcada se guardó con su nombre y una sin marcar no aparece.
export function applyOrderChoices(saved) {
  if (!saved || typeof saved !== 'object') return;
  for (const field of [...orderForm.elements, ...lookBox.querySelectorAll('input')]) {
    if (!field.name || field.type === 'submit' || field.type === 'button') continue;
    clearFieldError(field);
    const value = saved[field.name];
    if (field.type === 'radio') {
      if (field.value === value) field.checked = true;
    } else if (field.type === 'checkbox') field.checked = value !== undefined;
    else if (value !== undefined) field.value = String(value);
  }
  // Un borrador de antes guardó el teléfono con el +56: ahora va fijo fuera del campo.
  orderPhone.value = orderPhone.value.replace(/^\+?56\s*/, '');
  // La comuna recién tiene opciones cuando la región está puesta.
  fillCommunes();
  if (COMUNAS[orderRegion.value]?.includes(saved.commune)) orderCommune.value = saved.commune;
  // Con el mismo tope que el total: si el catálogo bajó el máximo, el campo no muestra más de lo que se cobra.
  if (quantityInput)
    quantityInput.value = String(Math.min(maxQuantity(catalogExtras), Math.max(1, Number(quantityInput.value) || 1)));
  showGiftFields();
  // Si la talla guardada no se puede pintar, updateOrderTotal deja el acabado en blanco.
  updateOrderTotal();
  notifyChange();
}

// Las tallas y los extras se arman cuando llega el catálogo: el borrador se aplica después de esto.
export const orderReady = loadCatalog()
  .finally(() => {
    sizeOptions.querySelectorAll('.size-skeleton').forEach((placeholder) => placeholder.remove());
    sizeOptions.removeAttribute('aria-busy');
  })
  .then((catalog) => {
    catalogSizes = catalog.tallas;
    buildExtras(catalog.extras);
    catalog.tallas.forEach((size) => {
      sizeOptions.append(
        choice(
          'size',
          size.id,
          Boolean(size.destacada),
          size.medida,
          size.nombre + ', ',
          () => {
            notifyChange();
            updateOrderTotal();
          },
          formatPrice(size.precio)
        )
      );
    });
    notifyChange();
    updateOrderTotal();
  })
  .catch(() => {
    sizesFailed = true;
    setOrderStatus(SIZES_ERROR, 'error');
  });

orderForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.hasGeneratedModel || orderBusy || orderSent) return;
  // Enter en la cantidad: pasa a los datos y el resumen, como "Continuar", sin enviar la reserva.
  if (stepData.hidden) return showOrderStep('data', true);
  const data = orderData();
  setOrderStatus('');
  if (!data.name) {
    showFieldError(orderName, 'Escribe tu nombre para reservar.');
    return;
  }
  if (!orderEmail.checkValidity() || !data.email) {
    showFieldError(orderEmail, 'Revisa tu correo: lo usaremos para confirmar el pedido.');
    return;
  }
  // +56 y 9 dígitos: el courier lo usa para coordinar la entrega.
  if (!/^56\d{9}$/.test(data.phone.replace(/\D/g, ''))) {
    showFieldError(orderPhone, 'Revisa tu teléfono: debe tener 9 dígitos (por ejemplo 9 1234 5678).');
    return;
  }
  if (!data.region) {
    showFieldError(orderRegion, 'Elige la región a la que enviamos tu amiguito.');
    return;
  }
  if (!data.commune) {
    showFieldError(orderCommune, 'Elige la comuna.');
    return;
  }
  if (!data.address) {
    showFieldError(orderAddress, 'Escribe la calle y el número.');
    return;
  }
  const extras = selectedExtras();
  orderBusy = true;
  notifyChange();
  setOrderStatus('Enviando tu reserva…');
  try {
    const result = await requestJson(
      '/api/order',
      // Lo que no corresponde (la dedicatoria sin regalo, el nombre sin una base que lo lleve) lo descarta el servidor.
      jsonPost({
        ...data,
        ...petDetails(),
        taskId: state.taskId,
        chosen: state.chosen,
        quantity: extras.quantity,
        gift: 'gift' in data
      }),
      'No se pudo registrar la reserva.'
    );
    orderSent = true;
    // Así "Sigue tu pedido aquí" abre la reserva sin escribir el código ni el correo (también al volver de Webpay).
    try {
      if (result.payUrl) rememberPrevious(result.code);
      else window.localStorage.removeItem(PREVIOUS_KEY);
      window.localStorage.setItem(LAST_ORDER_KEY, JSON.stringify({ code: result.code, email: data.email }));
    } catch {
      /* sin almacenamiento: en Mi pedido se escriben a mano */
    }
    // Con Webpay: a pagar. El borrador queda guardado; si el pago no se completa, al volver está todo.
    if (result.payUrl) {
      setOrderStatus('Te llevamos a Webpay para pagar…');
      // Al volver, "pagada" se muestra solo si es el pago que salió de esta pestaña (ver readPaymentResult).
      try {
        window.sessionStorage.setItem(PAYING_KEY, result.code);
      } catch {
        /* sin almacenamiento: al volver se muestra el aviso general */
      }
      await flushDraft();
      goToPay(result);
      return;
    }
    if (result.review) {
      orderSent = false;
      setOrderStatus(REVIEW_TEXT(result.code), 'error');
      return;
    }
    if (result.transfer) {
      showReserved(
        result.code,
        [
          ' recibida. Para confirmarla, transfiere ' + formatPrice(result.price) + ' a esta cuenta ',
          el('strong', 'dentro de ' + TRANSFER_DAYS + ' días'),
          ' y escribe el código en el comentario de la transferencia. También te lo enviamos a ' +
            data.email +
            '. Cuando la confirmemos, armamos su amiguito en 3D y lo verás en Mi pedido.'
        ],
        result.transfer
      );
      reservedHandler(result.code, data.email, { awaitingPayment: true });
      return;
    }
    showReserved(
      result.code,
      result.paid
        ? PAID_TEXT
        : ' recibida. Te escribiremos a ' +
            data.email +
            ' para confirmar el pago y el envío. Cuando lo confirmemos, armamos su amiguito en 3D y lo verás en Mi pedido.'
    );
    // Sin forma de pago en línea ni transferencia, el 3D también espera a que el taller confirme el pago.
    reservedHandler(result.code, data.email, { awaitingPayment: !result.paid });
  } catch (error) {
    if (error.code === 'sin-vista') previewLostHandler();
    else if (error.code === 'otra-vista') previewChangedHandler();
    else setOrderStatus(error.message || 'No se pudo registrar la reserva.', 'error');
  } finally {
    orderBusy = false;
    notifyChange();
    // Tras un error el botón vuelve a habilitarse: el foco regresa a él para poder reintentar con teclado.
    if (!orderSent && document.activeElement === document.body) orderSubmit.focus();
  }
});

// Al reservar (sin pasar por Webpay) el creador muestra el 3D cuando esté listo: necesita el código y el correo.
let reservedHandler = () => {};
export function onReserved(handler) {
  reservedHandler = handler;
}

// Al reservar, el servidor ya no tenía la vista previa: creator.js la olvida para poder crear otra.
let previewLostHandler = () => {};
export function onPreviewLost(handler) {
  previewLostHandler = handler;
}
// Al reservar, la elegida en el servidor era otra que la de la pantalla: creator.js la abre, con su precio.
let previewChangedHandler = () => {};
export function onPreviewChanged(handler) {
  previewChangedHandler = handler;
}
// El nombre y los comentarios de la mascota como están ahora: pudo cambiarlos después de la vista previa.
let petDetails = () => ({});
export function onPetDetails(handler) {
  petDetails = handler;
}

// Reserva lista: el código destacado y el enlace al seguimiento, que abre la reserva sin escribir nada.
// text: un texto, o una lista de textos y elementos (para destacar una parte).
function showReserved(code, text, bank) {
  orderSent = true;
  // Reservada: el borrador se borra y se deja de guardar, así el creador queda vacío al volver.
  clearDraft({ stop: true });
  orderSubmit.textContent = 'Reserva enviada';
  // Reservada: los campos ya no sirven. Quedan solo el aviso con el código y los botones para seguir.
  stepFigure.hidden = stepData.hidden = true;
  orderForm.querySelector('[data-pay-text="intro"]').hidden = true;
  setOrderStatus('', 'success');
  const codeText = el('strong', { className: 'order-code' }, code);
  orderStatus.append('Reserva ', codeText, ...[text].flat());
  if (bank)
    orderStatus.append(
      el(
        'dl',
        { className: 'transfer-details' },
        ...transferRows(bank).flatMap(([label, value]) => [el('dt', label), el('dd', value)])
      )
    );
  // Los dos siguientes pasos como botones, para que se vean: seguir este pedido o empezar otro.
  const trackLink = el(
    'a',
    { className: 'button button-dark', href: 'seguimiento.html?codigo=' + encodeURIComponent(code) },
    'Sigue tu pedido aquí'
  );
  const another = el('a', { className: 'button button-light', href: 'crear.html' }, 'Hacer otro pedido');
  orderStatus.append(el('span', { className: 'order-next' }, trackLink, another));
  // El código se copia solo, para pegarlo en el comentario de la transferencia o donde haga falta. Algunos
  // navegadores (Safari en iPhone) solo dejan copiar justo después de un toque: ahí no se dice nada y el enlace basta.
  navigator.clipboard
    ?.writeText(code)
    .then(() => codeText.after(' (copiado)'))
    .catch(() => {});
  // El botón quedó deshabilitado y el foco se perdía al inicio de la página: se lleva al enlace del seguimiento.
  trackLink.focus();
}

// Al volver de Webpay (crear.html?pago=…). Pagada: muestra la reserva y devuelve { paid: true } (no hay borrador que
// recuperar). Si no: devuelve el aviso, que se muestra después de recuperar el borrador (si no, lo taparía), y
// `retry` si corresponde volver a pagar.
export function readPaymentResult() {
  const params = new URLSearchParams(window.location.search);
  const result = params.get('pago');
  if (!result) return { paid: false, notice: null };
  const code = ORDER_CODE.test(params.get('codigo') || '') ? params.get('codigo') : '';
  window.history.replaceState(null, '', window.location.pathname);
  let paying = '';
  try {
    paying = window.sessionStorage.getItem(PAYING_KEY) || '';
    if (result === 'ok' || result === 'revisar') {
      window.sessionStorage.removeItem(PAYING_KEY);
      window.localStorage.removeItem(PREVIOUS_KEY);
    }
    if (result === 'fallido') restorePrevious(paying);
  } catch {
    /* sin almacenamiento */
  }
  // Un enlace armado a mano (o abierto en otra pestaña) no muestra "pagada" ni borra el borrador de nadie.
  if (result === 'ok' && code && code === paying) {
    showReserved(code, PAID_TEXT);
    return { paid: true, notice: null };
  }
  if (result === 'ok')
    return {
      paid: false,
      notice: ['Si pagaste, te llegará un correo con tu reserva; también puedes buscarla en Mi pedido.']
    };
  if (result === 'revisar' && code) return { paid: false, notice: [REVIEW_TEXT(code), 'error'] };
  return {
    paid: false,
    retry: true,
    notice: [
      result === 'error'
        ? 'No pudimos revisar tu pago. Si se hizo un cobro, escríbenos y lo resolvemos; si no, puedes intentarlo de nuevo.'
        : 'El pago no se completó y no se hizo ningún cobro. Puedes intentarlo de nuevo.',
      'error'
    ]
  };
}

// Lleva al cliente a pagar. Webpay pide llegar con un formulario POST que lleve el token (token_ws); la demo de
// GitHub Pages, que no tiene servidor, entrega solo la dirección.
function goToPay({ payUrl, token }) {
  if (!token) return window.location.assign(payUrl);
  const form = Object.assign(document.createElement('form'), { method: 'post', action: payUrl, hidden: true });
  form.append(Object.assign(document.createElement('input'), { type: 'hidden', name: 'token_ws', value: token }));
  document.body.append(form);
  form.submit();
}

const PAYING_KEY = 'amiguito-pagando';
// { code, previous }: el pago en curso y la reserva que Mi pedido recordaba antes de él. Si el pago no se completa vuelve a
// ser esa, y no un código que no existe. Al reintentar un pago abandonado (también en otra pestaña) se conserva la misma.
const PREVIOUS_KEY = 'amiguito-antes-de-pagar';
const readPrevious = () => JSON.parse(window.localStorage.getItem(PREVIOUS_KEY));
function rememberPrevious(code) {
  const saved = readPrevious();
  const last = readLastOrder();
  const previous = last && last.code === saved?.code ? saved.previous : last;
  window.localStorage.setItem(PREVIOUS_KEY, JSON.stringify({ code, previous }));
}
function restorePrevious(paying) {
  if (!paying || readLastOrder()?.code !== paying) return;
  const previous = readPrevious()?.previous;
  if (previous) window.localStorage.setItem(LAST_ORDER_KEY, JSON.stringify(previous));
  else window.localStorage.removeItem(LAST_ORDER_KEY);
}
const PAID_TEXT = ' pagada. Te llegará la confirmación por correo.';
const REVIEW_TEXT = (code) =>
  'Webpay recibió tu pago, pero tenemos que revisarlo antes de confirmar la reserva ' +
  code +
  '. Te escribiremos pronto; no vuelvas a pagar.';
// Volver atrás desde Webpay puede restaurar la página tal como quedó ("Te llevamos a Webpay…" y el botón apagado):
// se deja lista para reintentar, y el servidor reutiliza el pago abierto en vez de crear otro.
window.addEventListener('pageshow', (event) => {
  if (!event.persisted || !orderSent || isReserved()) return;
  orderSent = false;
  setOrderStatus('');
  notifyChange();
});

// Cómo pagar: con transferencia y Webpay se elige; con una sola, va marcada y no se muestra; sin ninguna, no se envía.
const payOptions = document.querySelector('#pay-options');
loadSite().then(({ payments }) => {
  const mode = payMode(payments);
  if (mode === 'manual') return;
  payOptions.hidden = mode !== 'ambos';
  const fallback = payOptions.querySelector('input[value="' + (payments.transfer ? 'transfer' : 'webpay') + '"]');
  if (!payOptions.querySelector('input:checked')) fallback.checked = true;
  if (mode !== 'ambos') payOptions.querySelectorAll('input').forEach((input) => (input.disabled = input !== fallback));
});
