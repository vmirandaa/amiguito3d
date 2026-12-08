// Página "Mi pedido": seguimiento para clientes (código + correo) e ingreso de administrador.
import { loadViewer, SAMPLE_WHITE, viewerMaterials, paintMaterials } from './viewer.js';
import { ORDER_CODE, formatPrice, figureText, SPECIES_LABELS } from './rules.js';
import { request, requestJson } from './api.js';
import { el } from './dom.js';

const accountTabs = [
  {
    button: document.querySelector('#tab-customer'),
    panel: document.querySelector('#panel-customer'),
    name: 'customer'
  },
  { button: document.querySelector('#tab-admin'), panel: document.querySelector('#panel-admin'), name: 'admin' }
];
const trackForm = document.querySelector('#tracking-form');
const trackCode = document.querySelector('#tracking-code');
const trackEmail = document.querySelector('#tracking-email');
const trackMessage = document.querySelector('#tracking-message');
const trackResult = document.querySelector('#tracking-result');
const trackSteps = document.querySelector('#tracking-steps');
const trackDetails = document.querySelector('#tracking-details');
const trackFigure = document.querySelector('#tracking-figure');
const trackViewerBox = document.querySelector('#tracking-viewer');
const trackViewButton = document.querySelector('#tracking-view-figure');
const figureMessage = document.querySelector('#tracking-figure-message');
const adminForm = document.querySelector('#admin-form');
const adminUser = document.querySelector('#admin-user');
const adminPassword = document.querySelector('#admin-password');
const adminMessage = document.querySelector('#admin-message');
const STEPS = [
  { status: 'nueva', title: 'Reserva recibida', text: 'Revisamos tu figura y te escribimos.' },
  { status: 'contactada', title: 'Te contactamos', text: 'Coordinamos el pago y el envío por correo.' },
  { status: 'pagada', title: 'Pago confirmado', text: 'Tu figura entra a impresión.' },
  { status: 'enviada', title: 'En camino', text: 'Tu figura ya salió del taller.' }
];
let tracked = null;
// Enlace temporal del modelo que se está viendo: se libera al buscar otra reserva.
let modelUrl = '';

function setAccountMessage(box, text, isError) {
  box.textContent = text || '';
  box.className = 'account-message' + (isError ? ' error' : '');
}
function showAccountTab(name, focus) {
  accountTabs.forEach((tab) => {
    const active = tab.name === name;
    tab.button.setAttribute('aria-selected', String(active));
    tab.button.tabIndex = active ? 0 : -1;
    tab.panel.hidden = !active;
    if (active && focus) tab.button.focus();
  });
  if (name === 'admin') checkAdminSession();
}
accountTabs.forEach((tab, index) => {
  tab.button.addEventListener('click', () => {
    // La dirección queda en español (ingresar.html#cliente o #admin): es la que ven y comparten las personas.
    history.replaceState(null, '', tab.name === 'admin' ? '#admin' : '#cliente');
    showAccountTab(tab.name);
  });
  tab.button.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    showAccountTab(accountTabs[(index + 1) % accountTabs.length].name, true);
  });
});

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
  const current = STEPS.findIndex((step) => step.status === order.status);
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
  STEPS.forEach((step, index) => {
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
          !cancelled && index < current ? '✓' : String(index + 1)
        ),
        el('span', {}, el('strong', step.title), el('small', step.text), at && el('small', formatDate(at)))
      )
    );
  });
  const updated = order.statusUpdatedAt ? formatDate(order.statusUpdatedAt, true) : '';
  document.querySelector('#tracking-updated').textContent = updated ? 'Última actualización: ' + updated + '.' : '';
  trackDetails.replaceChildren(
    detail('Figura', figureText(order) + (order.extrasText ? ', ' + order.extrasText : '')),
    detail('Mascota', [order.petName || 'Sin nombre', SPECIES_LABELS[order.species]].filter(Boolean).join(', ')),
    detail('Precio', formatPrice(order.price) + ' más envío')
  );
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
    'mailto:hola@forma3d.cl?subject=' + encodeURIComponent('Mi pedido ' + order.code);
  trackFigure.hidden = !order.hasModel;
  trackViewerBox.hidden = true;
  trackViewerBox.replaceChildren();
  if (modelUrl) URL.revokeObjectURL(modelUrl);
  modelUrl = '';
  trackViewButton.hidden = false;
  trackViewButton.disabled = false;
  trackViewButton.textContent = 'Ver su figura en 3D';
  setAccountMessage(figureMessage, '');
  trackForm.hidden = true;
  trackResult.hidden = false;
  trackResult.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // El formulario se ocultó con el foco adentro: se lleva al título del resultado, que el lector de pantalla anuncia.
  document.querySelector('#tracking-title').focus({ preventScroll: true });
}
trackForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = trackCode.value.trim();
  const email = trackEmail.value.trim();
  if (!code) {
    setAccountMessage(trackMessage, 'Escribe el código de tu reserva.', true);
    trackCode.focus();
    return;
  }
  if (!email || !trackEmail.checkValidity()) {
    setAccountMessage(trackMessage, 'Revisa tu correo.', true);
    trackEmail.focus();
    return;
  }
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
  trackCode.value = '';
  trackCode.focus();
});

// La figura (y el visor) se cargan solo si el cliente la pide, para no descargarlos sin necesidad.
trackViewButton.addEventListener('click', async () => {
  if (!tracked) return;
  // Si mientras descarga se busca otra reserva, esta descarga ya no es de la que se ve y se descarta.
  const asked = tracked;
  trackViewButton.disabled = true;
  trackViewButton.textContent = 'Cargando la figura…';
  setAccountMessage(figureMessage, ''); // el error de un intento anterior ya no aplica
  try {
    const [response] = await Promise.all([
      request(
        '/api/tracking/model',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(asked) },
        'No pudimos cargar la figura.'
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
    viewer.setAttribute('alt', 'Vista 3D de tu figura, en blanco como se imprime');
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
    trackViewButton.textContent = 'Ver su figura en 3D';
    // El formulario está oculto mientras se ve el resultado: el error va junto al botón, donde se ve y se anuncia.
    setAccountMessage(figureMessage, error.message, true);
  }
});

// --- Administrador ---
async function checkAdminSession() {
  try {
    const response = await fetch('/api/admin/session');
    document.querySelector('#admin-session').hidden = !response.ok;
  } catch {
    /* sin conexión: el formulario sigue disponible */
  }
}
adminForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!adminUser.value.trim() || !adminPassword.value) {
    setAccountMessage(adminMessage, 'Escribe tu usuario y tu clave.', true);
    return;
  }
  setAccountMessage(adminMessage, 'Ingresando…');
  try {
    await request(
      '/api/admin/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ user: adminUser.value.trim(), password: adminPassword.value })
      },
      'No se pudo ingresar.'
    );
    adminPassword.value = '';
    window.location.href = 'admin.html';
  } catch (error) {
    adminPassword.value = '';
    setAccountMessage(adminMessage, error.message, true);
  }
});

// Entrada: #admin abre la pestaña de administrador; ?codigo=F-... rellena el código.
const startCode = new URLSearchParams(window.location.search).get('codigo');
if (startCode && ORDER_CODE.test(startCode.toUpperCase())) trackCode.value = startCode.toUpperCase();
showAccountTab(window.location.hash === '#admin' ? 'admin' : 'customer');
if (startCode) trackEmail.focus();
