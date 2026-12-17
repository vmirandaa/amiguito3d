// Página "Mi pedido": seguimiento para clientes (código + correo). El ingreso de administrador está en admin.html.
import { loadViewer, SAMPLE_WHITE, viewerMaterials, paintMaterials } from './viewer.js';
import { ORDER_CODE, LAST_ORDER_KEY, formatPrice, figureText, SPECIES_LABELS, transferRows } from './rules.js';
import { request, requestJson } from './api.js';
import { el, showFieldError, clearFieldError } from './dom.js';
import { loadSite, whatsappLink } from './site.js';

const trackForm = document.querySelector('#tracking-form');
const trackCode = document.querySelector('#tracking-code');
const trackEmail = document.querySelector('#tracking-email');
const trackMessage = document.querySelector('#tracking-message');
const trackResult = document.querySelector('#tracking-result');
const trackSteps = document.querySelector('#tracking-steps');
const trackDetails = document.querySelector('#tracking-details');
const trackFigure = document.querySelector('#tracking-figure');
// Sin el menú de "guardar imagen" sobre la figura (la marca de agua va encima; una captura igual la lleva).
trackFigure.addEventListener('contextmenu', (event) => event.preventDefault());
const trackViewerBox = document.querySelector('#tracking-viewer');
const trackViewButton = document.querySelector('#tracking-view-figure');
const figureMessage = document.querySelector('#tracking-figure-message');
const trackPreview = document.querySelector('#tracking-preview');
const trackModelNote = document.querySelector('#tracking-model-note');
const STEPS = [
  { status: 'nueva', title: 'Reserva recibida', text: 'Revisamos tu amiguito y te escribimos.' },
  { status: 'pagada', title: 'Pago confirmado', text: 'Tu amiguito entra a impresión.' },
  { status: 'fabricacion', title: 'En fabricación', text: 'Estamos imprimiendo tu amiguito.' },
  { status: 'enviada', title: 'En camino', text: 'Tu amiguito ya salió del taller.' }
];
let tracked = null;
// Enlace temporal del modelo que se está viendo: se libera al buscar otra reserva.
let modelUrl = '';

function setAccountMessage(box, text, isError) {
  box.textContent = text || '';
  box.className = 'account-message' + (isError ? ' error' : '');
}

// --- Seguimiento ---
function formatDate(value, withTime) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('es-CL', withTime ? { dateStyle: 'long', timeStyle: 'short' } : { dateStyle: 'long' });
}
function detail(label, value) {
  return el('div', {}, el('dt', label), el('dd', value));
}
function renderTracking(order) {
  document.querySelector('#tracking-title').textContent = order.code;
  document.querySelector('#tracking-date').textContent = 'Hecha el ' + formatDate(order.createdAt);
  const cancelled = order.status === 'cancelada';
  document.querySelector('#tracking-cancelled').hidden = !cancelled;
  // Por transferencia, la primera etapa dice cómo pagar.
  const steps = STEPS.map((step) =>
    step.status === 'nueva' && order.payment === 'transfer'
      ? { ...step, text: 'Transfiere el total con tu código en el comentario; la confirmamos al recibirla.' }
      : step
  );
  const shownStatus = order.status;
  const current = steps.findIndex((step) => step.status === shownStatus);
  // Fecha de cada paso: la reserva, o la última vez que el taller la pasó a ese estado.
  // Las reservas anteriores al historial no lo traen: sus pasos se muestran sin fecha.
  const history = Array.isArray(order.history) ? order.history : [];
  const reachedAt = (status) =>
    status === 'nueva' ? order.createdAt : history.findLast((entry) => entry.status === status)?.at;
  if (cancelled) {
    const at = reachedAt('cancelada');
    document.querySelector('#tracking-cancelled').textContent =
      'Esta reserva fue cancelada' + (at ? ' el ' + formatDate(at) : '') + '. Si crees que es un error, escríbenos.';
  }
  trackSteps.replaceChildren();
  trackSteps.classList.toggle('cancelled', cancelled);
  steps.forEach((step, index) => {
    const isCurrent = !cancelled && index === current;
    const at = !cancelled && index <= current ? reachedAt(step.status) : null;
    trackSteps.append(
      el(
        'li',
        {
          className: cancelled ? 'pending' : index < current ? 'done' : isCurrent ? 'current' : 'pending',
          ...(isCurrent && { 'aria-current': 'step' })
        },
        el(
          'span',
          { className: 'step-mark', 'aria-hidden': 'true' },
          // Círculo vacío hasta que la etapa termina; sin números.
          !cancelled && index < current ? '✓' : ''
        ),
        el('span', {}, el('strong', step.title), el('small', step.text), at && el('small', formatDate(at)))
      )
    );
  });
  const updated = order.statusUpdatedAt ? formatDate(order.statusUpdatedAt, true) : '';
  document.querySelector('#tracking-updated').textContent = updated ? 'Última actualización: ' + updated + '.' : '';
  trackDetails.replaceChildren(
    detail('Amiguito', figureText(order) + (order.extrasText ? ', ' + order.extrasText : '')),
    detail('Mascota', [order.petName || 'Sin nombre', SPECIES_LABELS[order.species]].filter(Boolean).join(', ')),
    detail('Precio', formatPrice(order.price) + ' más envío')
  );
  // Los datos para transferir van aparte, en su recuadro: mezclados con la reserva se perdían.
  const transfer = document.querySelector('#tracking-transfer');
  transfer.hidden = !order.transfer;
  if (order.transfer) {
    document.querySelector('#tracking-transfer-amount').textContent = 'Transfiere ' + formatPrice(order.price);
    document
      .querySelector('#tracking-transfer-rows')
      .replaceChildren(...transferRows(order.transfer).map(([label, value]) => detail(label, value)));
  }
  // Solo en enviada: si la reserva vuelve a un estado anterior, el envío guardado no se muestra.
  const shipping = order.status === 'enviada' ? order.shipping : null;
  if (shipping?.carrier) trackDetails.append(detail('Empresa de envío', shipping.carrier));
  if (shipping?.number) trackDetails.append(detail('Número de seguimiento', shipping.number));
  if (order.gift)
    trackDetails.append(
      detail('Regalo', order.giftTo ? 'Regalo para ' + order.giftTo : 'Es un regalo'),
      ...(order.giftMessage ? [detail('Dedicatoria', order.giftMessage)] : [])
    );
  document.querySelector('#tracking-contact').href =
    'mailto:contacto.amiguito3d@gmail.com?subject=' + encodeURIComponent('Mi pedido ' + order.code);
  const whatsapp = document.querySelector('#tracking-whatsapp');
  loadSite().then(({ phone }) => {
    whatsapp.hidden = !phone;
    if (phone)
      whatsapp.querySelector('a').href = whatsappLink(
        phone,
        'Hola, tengo una consulta sobre mi pedido ' + order.code + '.'
      );
  });
  trackFigure.hidden = !order.hasModel && !order.hasPreview;
  trackViewerBox.hidden = true;
  trackViewerBox.replaceChildren();
  if (modelUrl) URL.revokeObjectURL(modelUrl);
  modelUrl = '';
  showPreview(order);
  // El 3D se genera al reservar y tarda unos minutos; mientras, se ve la imagen que eligió.
  trackModelNote.textContent =
    order.modelState === 'generando'
      ? 'Estamos armando su amiguito en 3D. Vuelve a buscar tu reserva en unos minutos para verlo.'
      : order.modelState === 'error'
        ? 'El taller está revisando su amiguito en 3D y te avisará si hace falta algo.'
        : order.modelState === 'pago'
          ? 'Cuando confirmemos tu transferencia, armamos su amiguito en 3D. Vuelve a buscar tu reserva después para verlo.'
          : '';
  trackViewButton.hidden = !order.hasModel;
  trackViewButton.disabled = false;
  trackViewButton.textContent = 'Ver su amiguito en 3D';
  setAccountMessage(figureMessage, '');
  trackForm.hidden = true;
  trackResult.hidden = false;
  // Ya está viendo su pedido: la explicación de cómo buscarlo sobra.
  document.querySelector('#tracking-lead').hidden = true;
  trackResult.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // El formulario se ocultó con el foco adentro: se lleva al título del resultado, que el lector de pantalla anuncia.
  document.querySelector('#tracking-title').focus({ preventScroll: true });
}
trackForm.addEventListener('input', (event) => clearFieldError(event.target));
trackForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = trackCode.value.trim();
  const email = trackEmail.value.trim();
  setAccountMessage(trackMessage, '');
  if (!code) return showFieldError(trackCode, 'Escribe el código de tu reserva.');
  if (!email || !trackEmail.checkValidity()) return showFieldError(trackEmail, 'Revisa tu correo.');
  setAccountMessage(trackMessage, 'Buscando tu reserva…');
  try {
    const result = await requestJson(
      '/api/tracking',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, email }) },
      'No pudimos buscar tu reserva.'
    );
    tracked = { code: result.code, email };
    setAccountMessage(trackMessage, '');
    renderTracking(result);
  } catch (error) {
    setAccountMessage(trackMessage, error.message, true);
  }
});
document.querySelector('#tracking-another').addEventListener('click', () => {
  tracked = null;
  trackResult.hidden = true;
  trackForm.hidden = false;
  document.querySelector('#tracking-lead').hidden = false;
  trackCode.value = '';
  trackCode.focus();
});

// La vista previa 2D que eligió al reservar (pesa poco: se muestra al tiro).
let previewUrl = '';
async function showPreview(order) {
  trackPreview.hidden = true;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = '';
  if (!order.hasPreview || !tracked) return;
  const asked = tracked;
  try {
    const response = await fetch('/api/tracking/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(asked)
    });
    if (!response.ok || tracked !== asked) return;
    previewUrl = URL.createObjectURL(await response.blob());
    trackPreview.src = previewUrl;
    trackPreview.hidden = false;
  } catch {
    /* sin imagen: queda el resto del seguimiento */
  }
}

// La figura (y el visor) se cargan solo si el cliente la pide, para no descargarlos sin necesidad.
trackViewButton.addEventListener('click', async () => {
  if (!tracked) return;
  // Si mientras descarga se busca otra reserva, esta descarga ya no es de la que se ve y se descarta.
  const asked = tracked;
  trackViewButton.disabled = true;
  trackViewButton.textContent = 'Cargando el amiguito…';
  setAccountMessage(figureMessage, ''); // el error de un intento anterior ya no aplica
  try {
    const [response] = await Promise.all([
      request(
        '/api/tracking/model',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(asked) },
        'No pudimos cargar el amiguito.'
      ),
      loadViewer()
    ]);
    const blob = await response.blob();
    if (tracked !== asked) return;
    modelUrl = URL.createObjectURL(blob);
    const viewer = document.createElement('model-viewer');
    viewer.setAttribute('camera-controls', '');
    viewer.setAttribute('touch-action', 'pan-y');
    viewer.setAttribute('auto-rotate', '');
    viewer.setAttribute('shadow-intensity', '1');
    viewer.setAttribute('environment-image', 'neutral');
    viewer.setAttribute('exposure', '0.9');
    viewer.setAttribute('alt', 'Vista 3D de tu amiguito, en blanco como se imprime');
    viewer.addEventListener('load', () => paintMaterials(viewerMaterials(viewer), true, SAMPLE_WHITE), { once: true });
    viewer.src = modelUrl;
    trackViewerBox.replaceChildren(viewer);
    trackViewerBox.hidden = false;
    trackViewButton.hidden = true;
    // El botón se ocultó con el foco: pasa al recuadro del visor (model-viewer no recibe foco en su elemento,
    // solo en su parte interna); desde ahí, Tab entra al visor, que se gira con las flechas.
    trackViewerBox.focus({ preventScroll: true });
  } catch (error) {
    if (tracked !== asked) return;
    trackViewButton.disabled = false;
    trackViewButton.textContent = 'Ver su amiguito en 3D';
    // El formulario está oculto mientras se ve el resultado: el error va junto al botón, donde se ve y se anuncia.
    setAccountMessage(figureMessage, error.message, true);
  }
});

// Entrada: ?codigo=F-... rellena el código. El antiguo ingresar.html#admin lleva al ingreso del panel.
if (window.location.hash === '#admin') window.location.replace('admin.html');
const startCode = new URLSearchParams(window.location.search).get('codigo');
if (startCode && ORDER_CODE.test(startCode.toUpperCase())) trackCode.value = startCode.toUpperCase();
// Reservada en este navegador: el código y el correo ya quedan escritos. Desde el enlace de la reserva
// (?codigo=… igual al guardado) además se busca sola; entrando por el menú se espera el botón, porque una reserva
// con Flow que no se pagó no existe y saldría un error sin que la persona haya hecho nada.
let lastOrder = null;
try {
  lastOrder = JSON.parse(window.localStorage.getItem(LAST_ORDER_KEY));
} catch {
  /* sin almacenamiento o dato dañado */
}
const remembered = lastOrder?.code && lastOrder.email && (!startCode || startCode.toUpperCase() === lastOrder.code);
if (remembered) {
  trackCode.value = lastOrder.code;
  trackEmail.value = lastOrder.email;
  if (startCode) trackForm.requestSubmit();
} else if (startCode) trackEmail.focus();
