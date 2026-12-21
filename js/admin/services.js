// "Estado de los servicios", arriba del panel: un punto por servicio y, si algo falla, el motivo. La revisión la hace
// el servidor (lib/services.mjs) al abrir el panel, con "Actualizar" y cada 5 minutos con la lista a la vista.
import { el } from '../dom.js';
import { requestJson } from '../api.js';

const list = document.querySelector('#admin-services');
const note = document.querySelector('#services-note');
const alertBox = document.querySelector('#services-alert');
const CHECK_EVERY = 5 * 60 * 1000;
const SAVED_KEY = 'amiguito-panel-servicios';
const NAMES = {
  tripo: 'Tripo (vistas previas y 3D)',
  webpay: 'Webpay (pagos)',
  mail: 'Correo',
  disk: 'Guardado de reservas'
};
const STATES = { ok: 'Normal', error: 'Con problemas', off: 'Sin configurar', unknown: 'Sin revisar' };
let checkedAt = 0;

const when = (iso) => new Date(iso).toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short' });
function draw(services) {
  list.replaceChildren(
    ...services.map(({ id, state, detail, since, lastPaymentAt }) =>
      el(
        'li',
        { className: 'admin-service', 'data-state': state },
        el('strong', NAMES[id] || id),
        el('span', { className: 'admin-service-state' }, STATES[state]),
        detail && el('small', detail),
        lastPaymentAt && el('small', 'Último pago: ' + when(lastPaymentAt)),
        since && el('small', 'Detectado: ' + when(since))
      )
    )
  );
}
const drawUnknown = () => draw(Object.keys(NAMES).map((id) => ({ id, state: 'unknown' })));

// Mientras llega la revisión se ve la anterior de esta pestaña: con la altura ya puesta, recargar no mueve la página.
try {
  draw(JSON.parse(sessionStorage.getItem(SAVED_KEY)));
} catch {
  drawUnknown(); // primera vez, o sin almacenamiento
}

export async function loadServices() {
  checkedAt = Date.now();
  note.textContent = 'Revisando los servicios…';
  let services;
  try {
    ({ services } = await requestJson('/api/admin/services', { cache: 'no-store' }, 'No se pudo revisar.'));
  } catch (error) {
    // Sin conexión o con la sesión vencida, lo anterior ya no se sabe si sigue así: no se deja un "Normal" viejo.
    // La sesión vencida no saca a nadie del panel a mitad de una nota; lo hará su próxima acción.
    drawUnknown();
    note.textContent = 'No se pudieron revisar los servicios. ' + error.message;
    return;
  }
  draw(services);
  note.textContent = 'Revisado a las ' + new Date().toLocaleTimeString('es-CL', { timeStyle: 'short' });
  // Para el lector de pantalla: solo habla cuando cambia qué está fallando, no en cada revisión.
  const broken = services.filter((service) => service.state === 'error').map((service) => NAMES[service.id]);
  const alert = broken.length ? 'Con problemas: ' + broken.join(', ') + '.' : '';
  if (alertBox.textContent !== alert) alertBox.textContent = alert;
  try {
    sessionStorage.setItem(SAVED_KEY, JSON.stringify(services));
  } catch {
    /* sin almacenamiento: al recargar parte en "Sin revisar" */
  }
}
// Se mira seguido para revisar apenas se vuelve a la pestaña o a la lista (oculta con Mensajes o el ingreso).
setInterval(() => {
  if (!document.hidden && list.offsetParent && Date.now() - checkedAt >= CHECK_EVERY) loadServices();
}, 15_000);
