// Creador (crear.html): coordina las partes que están en js/creator/ y genera la vista previa.
//   shared.js   estado compartido y mensajes
//   photos.js  subida de fotos (libre o por ángulos)
//   wizard.js  el formulario en dos pantallas en celular
//   waiting.js  pantalla de espera mientras se genera
//   order.js   tamaño, extras, total y reserva
import { loadViewer, viewerMaterials, VIEWER_HINT } from './viewer.js';
import { requestJson, NO_SERVER } from './api.js';
import { loadSite } from './site.js';
import {
  form,
  selectedFiles,
  state,
  onChange,
  showState,
  tailChoice,
  missingSteps,
  joinList,
  wait
} from './creator/shared.js';
import { photosToSend, currentUploadMode, savedPhotos, restorePhotos } from './creator/photos.js';
import './creator/wizard.js';
import { startWaiting, stopWaiting, setWaitStep, pollTask } from './creator/waiting.js';
import {
  setOrderStatus,
  syncOrderButtons,
  previewReady,
  readOrderChoices,
  applyOrderChoices,
  orderReady,
  readPaymentResult
} from './creator/order.js';
import { loadDraft, scheduleSave, clearDraft } from './creator/draft.js';

const tabs = [
  { button: document.querySelector('#tab-prepare'), panel: document.querySelector('#panel-prepare'), name: 'prepare' },
  { button: document.querySelector('#tab-view'), panel: document.querySelector('#panel-view'), name: 'view' }
];
const petNameInput = document.querySelector('#pet-name');
const consentInput = document.querySelector('#consent');
const tailDescribe = document.querySelector('#tail-describe');
const tailNotesInput = document.querySelector('#tail-notes');
const generateHint = document.querySelector('#generate-hint');
const generateButton = document.querySelector('#generate-model');
const viewer = document.querySelector('#model-viewer');
const modelState = document.querySelector('#model-state');
const modelStage = document.querySelector('#model-stage');
const viewerHint = document.querySelector('#viewer-hint');
const figureTitle = document.querySelector('#figure-title');
const speciesSelect = document.querySelector('#pet-species');
const petNotesInput = document.querySelector('#pet-notes');
const orderForm = document.querySelector('#order-form');
const draftNotice = document.querySelector('#draft-notice');
const draftText = document.querySelector('#draft-text');
// Vista previa que se está generando (aún no lista): se guarda en el borrador para retomarla al recargar.
let pendingTaskId = null;
// Mientras se lee el borrador no se guarda nada: se pisaría con el creador todavía vacío.
let draftLoaded = false;

// --- Pestañas: preparar (fotos y datos) y ver (la figura y la reserva) ---
function setActiveTab(name, focusButton = false) {
  tabs.forEach((tab) => {
    const active = tab.name === name;
    tab.button.classList.toggle('active', active);
    tab.button.setAttribute('aria-selected', String(active));
    tab.button.tabIndex = active ? 0 : -1;
    tab.panel.hidden = !active;
    if (active && focusButton) tab.button.focus();
  });
  if (name === 'view')
    requestAnimationFrame(() => {
      if (viewer.updateFraming) viewer.updateFraming();
    });
}
tabs.forEach((tab, index) => {
  tab.button.addEventListener('click', () => setActiveTab(tab.name));
  tab.button.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    setActiveTab(tabs[next].name, true);
  });
});

function setModelState(message, ready) {
  modelState.textContent = message;
  modelState.classList.toggle('ready', Boolean(ready));
}

// --- Qué falta para generar, y qué botones se habilitan ---
function syncButtons() {
  const missing = missingSteps();
  generateButton.disabled = state.generationBusy || missing.length > 0 || !state.serviceReady;
  // El motivo de un servicio no disponible queda junto al botón: el aviso de arriba lo pisan los de las fotos.
  generateHint.textContent = state.serviceProblem
    ? state.serviceProblem
    : state.serviceReady && !state.generationBusy && missing.length
      ? 'Falta ' + joinList(missing.map((item) => item.text)) + '.'
      : '';
  syncOrderButtons();
  saveDraftSoon();
}
onChange(syncButtons);
consentInput.addEventListener('change', syncButtons);
form.querySelectorAll('input[name="tail"]').forEach((radio) =>
  radio.addEventListener('change', () => {
    tailDescribe.hidden = tailChoice() !== 'not-visible';
    if (!tailDescribe.hidden) tailNotesInput.focus();
    syncButtons();
  })
);
tailNotesInput.addEventListener('input', syncButtons);

async function checkServer() {
  if (NO_SERVER) {
    state.serviceReady = false;
    state.serviceProblem = 'La vista previa todavía no está disponible en esta versión del sitio.';
    showState(state.serviceProblem);
    syncButtons();
    return;
  }
  try {
    const result = await requestJson('/api/health');
    state.serviceReady = Boolean(result.ready);
    if (!state.serviceReady)
      state.serviceProblem = 'La vista previa no está disponible en este momento. Vuelve a intentarlo más tarde.';
  } catch {
    state.serviceReady = false;
    state.serviceProblem = 'No pudimos conectar con el estudio. Recarga la página para intentarlo de nuevo.';
  }
  showState(state.serviceProblem);
  syncButtons();
}
checkServer();

// --- Pase del creador (protección contra envíos automáticos) ---
// El servidor lo entrega al abrir la página y lo exige para generar. Cada pase sirve una vez.
let previewPass = '';
async function refreshPass() {
  if (NO_SERVER) return;
  try {
    const result = await requestJson('/api/pass', { cache: 'no-store' });
    previewPass = result.pass || '';
  } catch {
    previewPass = '';
  }
}
refreshPass();
function startGeneration(payload) {
  return requestJson(
    '/api/generate',
    { method: 'POST', body: payload, headers: { 'x-amiguito-pass': previewPass } },
    'No se pudo iniciar la vista previa.'
  );
}

// --- Generación de la vista previa ---
async function waitForViewerLoad(source) {
  await loadViewer();
  // Al terminar (carga, error o plazo) se quitan las dos escuchas, para que no se acumulen con cada vista previa.
  const done = new AbortController();
  let timeout = 0;
  try {
    await new Promise((resolve, reject) => {
      timeout = window.setTimeout(() => reject(new Error('La figura no se pudo abrir en el visor.')), 90000);
      viewer.addEventListener('load', resolve, { signal: done.signal });
      viewer.addEventListener('error', () => reject(new Error('La figura generada no se pudo abrir.')), {
        signal: done.signal
      });
      viewer.src = source;
    });
  } finally {
    window.clearTimeout(timeout);
    done.abort();
  }
}
// Genera una vista previa nueva o, con resume, retoma una que ya existe en el servidor (al recargar con un borrador):
// así no se genera otra, que costaría créditos. Al retomar, si la vista previa ya no está, no se muestra ningún error.
async function runGeneration(resume = null) {
  if (state.generationBusy || (!resume && !selectedFiles.length)) return false;
  state.generationBusy = true;
  syncButtons();
  // El visor (1 MB) se pide recién aquí, mientras se espera la figura; el error, si lo hay, lo muestra waitForViewerLoad.
  loadViewer().catch(() => {});
  // Si ya estaba lista, se abre directo en el visor, sin pasar por la pantalla de espera.
  const showWaiting = !resume || !resume.done;
  if (showWaiting) startWaiting();
  if (!resume) showState('');
  setModelState('Preparando la figura', false);
  if (showWaiting) generateButton.textContent = 'Creando la vista previa…';
  const petName = petNameInput.value.trim();
  try {
    let id = resume?.id;
    if (!id) id = await uploadPhotos(petName);
    pendingTaskId = id;
    saveDraftSoon();
    setModelState('Modelando', false);
    setWaitStep('queue');
    // Si ya estaba lista (borrador recuperado), se abre directo: pollTask espera 4 s antes de su primera consulta.
    const completed = resume?.done ? { modelReady: true } : await pollTask(id);
    if (!completed.modelReady) throw new Error('La figura se generó, pero no se pudo preparar la vista previa.');
    setWaitStep('viewer');
    await waitForViewerLoad('/api/model/' + encodeURIComponent(id) + '?v=' + Date.now());
    previewReady(id, viewerMaterials(viewer));
    modelStage.classList.add('ready');
    viewerHint.textContent = VIEWER_HINT;
    viewerHint.hidden = false;
    figureTitle.textContent = petName ? 'La figura de ' + petName : 'Su figura';
    setModelState('Vista previa lista', true);
    if (showWaiting) stopWaiting(true);
    showState('Listo. Revisa la figura y, si te gusta, elige el tamaño.', 'success');
    setOrderStatus('Revisa el tamaño y completa tus datos para reservar.');
    generateButton.textContent = 'Probar con otras fotos';
    // Con foco: el botón de generar quedó deshabilitado mientras se esperaba y el foco cayó al inicio de la página;
    // así el teclado y el lector de pantalla siguen en la pestaña nueva. Al recuperar un borrador no se mueve el foco.
    setActiveTab('view', !resume);
    return true;
  } catch (error) {
    // Si falló la conexión y no la vista previa, queda en el borrador: al recargar se retoma sin pagar otra.
    const recoverable = pendingTaskId && !error.final && error.status !== 404;
    if (!recoverable) pendingTaskId = null;
    setModelState(state.hasGeneratedModel ? 'Vista previa anterior' : 'Sin figura todavía', state.hasGeneratedModel);
    if (showWaiting) stopWaiting(false);
    generateButton.textContent = resume ? 'Ver su figura en 3D' : 'Intentar de nuevo';
    if (!resume)
      showState(
        recoverable
          ? 'Perdimos la conexión mientras se creaba la figura. Recarga la página para retomarla sin volver a empezar.'
          : error.message || 'Ocurrió un error al crear la vista previa.'
      );
    return false;
  } finally {
    state.generationBusy = false;
    syncButtons();
  }
}
// Envía las fotos y devuelve el id de la vista previa que empezó a generarse.
async function uploadPhotos(petName) {
  const payload = new FormData();
  photosToSend().forEach((entry) => {
    payload.append('images', entry.file, entry.file.name);
    payload.append('image_label', entry.label);
  });
  payload.append('species', speciesSelect.value);
  payload.append('petName', petName);
  payload.append('notes', petNotesInput.value.trim());
  payload.append('tail', tailChoice());
  payload.append('tailNotes', tailChoice() === 'not-visible' ? tailNotesInput.value.trim() : '');
  payload.append('website', document.querySelector('#website').value);
  if (!previewPass) await refreshPass();
  let started;
  try {
    started = await startGeneration(payload).catch(async (error) => {
      // Si el pase venció (por ejemplo, el servidor se reinició), se pide uno nuevo y se reintenta una vez.
      if (error.status !== 403 || error.code !== 'pass') throw error;
      await refreshPass();
      await wait(4500);
      return startGeneration(payload);
    });
  } finally {
    // Cada pase sirve una vez: se pide otro para la siguiente vista previa.
    refreshPass();
  }
  return started.id;
}
form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (missingSteps().length) return;
  runGeneration();
});

// --- Borrador: lo avanzado se guarda en este navegador y se recupera al volver ---
// La casilla de aceptación no se guarda: cada vez se acepta de nuevo el envío de las fotos.
async function collectDraft() {
  // Sin fotos ni vista previa no hay nada que recuperar.
  if (!selectedFiles.length && !pendingTaskId && !state.taskId) return null;
  return {
    uploadMode: currentUploadMode(),
    photos: await savedPhotos(),
    petName: petNameInput.value,
    species: speciesSelect.value,
    tail: tailChoice(),
    tailNotes: tailNotesInput.value,
    petNotes: petNotesInput.value,
    order: readOrderChoices(),
    taskId: pendingTaskId || state.taskId
  };
}
function saveDraftSoon() {
  if (draftLoaded) scheduleSave(collectDraft);
}
form.addEventListener('input', saveDraftSoon);
form.addEventListener('change', saveDraftSoon);
orderForm.addEventListener('input', saveDraftSoon);
orderForm.addEventListener('change', saveDraftSoon);

function showDraftNotice(text) {
  draftText.textContent = text;
  draftNotice.hidden = false;
}
document.querySelector('#draft-reset').addEventListener('click', async () => {
  if (!window.confirm('Se borrarán las fotos y lo que escribiste. ¿Empezar de cero?')) return;
  await clearDraft();
  window.location.reload();
});
async function restoreDraft() {
  const draft = await loadDraft();
  if (!draft || (!draft.photos?.length && !draft.taskId)) {
    draftLoaded = true;
    return;
  }
  await restorePhotos(draft.uploadMode, draft.photos);
  petNameInput.value = String(draft.petName || '');
  if ([...speciesSelect.options].some((option) => option.value === draft.species)) speciesSelect.value = draft.species;
  const tail = form.querySelector('input[name="tail"][value="' + CSS.escape(String(draft.tail || '')) + '"]');
  if (tail) tail.checked = true;
  tailNotesInput.value = String(draft.tailNotes || '');
  tailDescribe.hidden = tailChoice() !== 'not-visible';
  petNotesInput.value = String(draft.petNotes || '');
  await orderReady;
  applyOrderChoices(draft.order);
  const restored = 'Recuperamos lo que habías avanzado.';
  showDraftNotice(draft.taskId ? restored + ' Estamos abriendo su vista previa…' : restored);
  draftLoaded = true;
  syncButtons();
  if (!draft.taskId) return;
  // Solo se retoma si el servidor todavía la tiene; si se reinició o venció, se sigue sin ella y sin mostrar error.
  let status = null;
  try {
    status = await requestJson('/api/status/' + encodeURIComponent(draft.taskId), { cache: 'no-store' });
  } catch {
    /* ya no existe */
  }
  const ok =
    status && status.status !== 'failed' && (await runGeneration({ id: draft.taskId, done: status.status === 'done' }));
  showDraftNotice(ok ? restored + ' Su vista previa sigue lista.' : restored);
  if (!ok) saveDraftSoon();
}
// Al cargar, el navegador acomoda el scroll después de nuestro foco: se espera un cuadro y se centra el elemento.
// Espera además a las tallas y a la elección de pago, que aparecen más arriba y empujaban el aviso hacia abajo.
function bringIntoView(element) {
  if (!element) return;
  element.focus({ preventScroll: true });
  Promise.all([orderReady, loadSite()]).then(() =>
    window.requestAnimationFrame(() => element.scrollIntoView({ block: 'center' }))
  );
}
// Al volver de pagar con Flow: pagada, se muestra la reserva; si no, se recupera todo y se explica qué pasó.
const payment = readPaymentResult();
if (payment.paid) {
  draftLoaded = true;
  setActiveTab('view');
  // El aviso de la reserva pagada queda bajo el formulario: se lleva la vista (y el foco) a su enlace.
  bringIntoView(document.querySelector('#order-status a'));
} else
  restoreDraft().then(() => {
    if (!payment.notice) return;
    setActiveTab('view');
    setOrderStatus(...payment.notice);
    // El aviso va junto al botón de reservar: se lleva la vista ahí para intentarlo de nuevo.
    bringIntoView(document.querySelector('#order-submit'));
  });
