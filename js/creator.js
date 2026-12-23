// Creador (crear.html): coordina las partes que están en js/creator/ y genera la vista previa.
//   shared.js   estado compartido y mensajes
//   photos.js  subida de fotos (libre o por ángulos)
//   wizard.js  el formulario en dos pantallas en celular
//   waiting.js  pantalla de espera mientras se genera
//   order.js   tamaño, extras, total y reserva
import { loadViewer, VIEWER_HINT } from './viewer.js';
import { requestJson, jsonPost, passSender, DEMO } from './api.js';
import { humanCheck } from './turnstile.js';
import { PHONE_QUERY } from './dom.js';
import { MAX_PREVIEWS, LINK } from './rules.js';
import { loadSite, readLastOrder } from './site.js';
import {
  form,
  selectedFiles,
  state,
  onChange,
  showState,
  focusState,
  missingSteps,
  joinList,
  wait
} from './creator/shared.js';
import { photosToSend, currentUploadMode, savedPhotos, restorePhotos } from './creator/photos.js';
import { showLook } from './creator/wizard.js';
import { startWaiting, stopWaiting, hideWaiting, setWaitStep, pollTask } from './creator/waiting.js';
import {
  setOrderStatus,
  syncOrderButtons,
  previewReady,
  lookChoices,
  lookSummary,
  onReserved,
  onPreviewLost,
  onPreviewChanged,
  onPetDetails,
  isReserved,
  showOrderStep,
  readOrderChoices,
  applyOrderChoices,
  orderReady,
  readPaymentResult
} from './creator/order.js';
import { loadDraft, scheduleSave, clearDraft, resumeSaving } from './creator/draft.js';

const tabs = [
  { button: document.querySelector('#tab-prepare'), panel: document.querySelector('#panel-prepare'), name: 'prepare' },
  { button: document.querySelector('#tab-view'), panel: document.querySelector('#panel-view'), name: 'view' }
];
const petNameInput = document.querySelector('#pet-name');
const consentInput = document.querySelector('#consent');
const generateHint = document.querySelector('#generate-hint');
const generateButton = document.querySelector('#generate-model');
const viewer = document.querySelector('#model-viewer');
const previewImage = document.querySelector('#preview-image');
const previewActions = document.querySelector('#preview-actions');
const previewAgain = document.querySelector('#preview-again');
const previewLeft = document.querySelector('#preview-left');
const previewChoices = document.querySelector('#preview-choices');
// En celular los consejos de fotos parten plegados: si no, ocupan toda la primera pantalla y la subida queda abajo.
if (window.matchMedia(PHONE_QUERY).matches) document.querySelector('#photo-checklist').open = false;
const modelState = document.querySelector('#model-state');
const modelStage = document.querySelector('#model-stage');
// Sin el menú de "guardar imagen" sobre la figura (la marca de agua va encima; una captura igual la lleva).
modelStage.addEventListener('contextmenu', (event) => event.preventDefault());
const viewerHint = document.querySelector('#viewer-hint');
const figureTitle = document.querySelector('#figure-title');
const petNotesInput = document.querySelector('#pet-notes');
const orderForm = document.querySelector('#order-form');
const draftNotice = document.querySelector('#draft-notice');
const draftText = document.querySelector('#draft-text');
// Vista previa que se está generando (aún no lista): se guarda en el borrador para retomarla al recargar.
let pendingTaskId = null;
// Mientras se lee el borrador no se guarda nada: se pisaría con el creador todavía vacío.
let draftLoaded = false;
// Cuenta las esperas del 3D tras reservar: si sube (llegó una vista previa nueva), la espera anterior se corta.
let run3d = 0;
// Las fotos con que se creó la vista previa: con las mismas, "Ver cómo quedaría" pide otra imagen sin volver a subirlas.
let uploadedKey = '';
const photosKey = () =>
  photosToSend()
    .map((entry) => [entry.label, entry.file.name, entry.file.size, entry.file.lastModified].join('/'))
    .join('|');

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
  // La barra fija del pedido depende de qué pestaña se ve.
  syncOrderButtons();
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
    if (!tabs[next].button.disabled) setActiveTab(tabs[next].name, true);
  });
});

function setModelState(message, ready) {
  modelState.textContent = message;
  modelState.classList.toggle('ready', Boolean(ready));
}

// --- Qué falta para generar, y qué botones se habilitan ---
function syncButtons() {
  // "Su figura" se abre recién con una vista previa (o si ya se está mostrando, como al volver de pagar).
  tabs[1].button.disabled = !state.hasGeneratedModel && previewImage.hidden && tabs[1].panel.hidden;
  const missing = missingSteps();
  generateButton.disabled = state.generationBusy || missing.length > 0 || !state.serviceReady;
  // Mientras se crea la vista previa solo queda a la vista la espera: las opciones ya se enviaron.
  form.classList.toggle('generating', state.generationBusy);
  // En el celular la espera queda en la otra pestaña: el propio botón dice que ya se está creando.
  previewAgain.textContent = state.generationBusy ? 'Creando otra…' : 'Probar otra';
  previewAgain.setAttribute('aria-disabled', String(state.generationBusy));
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

async function checkServer() {
  try {
    const result = await requestJson('/api/health');
    state.serviceReady = Boolean(result.ready);
    if (!state.serviceReady)
      state.serviceProblem = 'La vista previa no está disponible en este momento. Vuelve a intentarlo más tarde.';
  } catch {
    state.serviceReady = false;
    state.serviceProblem = 'No pudimos conectar con el estudio. Recarga la página para intentarlo de nuevo.';
  }
  // Sin problema no se borra lo que haya: puede ser el aviso de que Webpay no cobró nada.
  if (state.serviceProblem) showState(state.serviceProblem);
  syncButtons();
}
checkServer();

// Pase contra envíos automáticos: el servidor lo exige para generar (se pide al abrir la página).
const sendWithPass = passSender(humanCheck(form, document.querySelector('#human-check')));

// --- Generación de la vista previa (una imagen 2D; el 3D se genera al reservar) ---
function loadImage(source) {
  // Aparte primero: si no carga, a la vista sigue la anterior y no una imagen rota.
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      previewImage.src = source;
      resolve();
    };
    image.onerror = () => reject(new Error('La vista previa no se pudo abrir.'));
    image.src = source;
  });
}
// Cuántas vistas previas le quedan a esta figura y si se puede pedir otra.
function showAttempts(attempts) {
  state.attempts = attempts || 1;
  const left = Math.max(0, MAX_PREVIEWS - state.attempts);
  previewAgain.disabled = left === 0;
  previewLeft.textContent = left
    ? 'Te ' +
      (left === 1 ? 'queda 1 vista previa más' : 'quedan ' + left + ' vistas previas más') +
      ' para este amiguito.'
    : 'Usaste las ' + MAX_PREVIEWS + ' vistas previas de este amiguito. Para otro, sube otras fotos.';
  previewLeft.classList.toggle('none-left', !left);
}
// El servidor ya no tiene la vista previa (se reinició, o pasaron 24 horas): se olvida, así "Ver cómo quedaría" crea
// una nueva con las mismas fotos en vez de insistir con la perdida. Lo escrito en el pedido no se toca.
// quiet: al retomar un borrador, el aviso lo da restoreDraft, sin mover la página.
function forgetPreview(quiet = false) {
  pendingTaskId = null;
  state.taskId = null;
  uploadedKey = '';
  backToPreview.hidden = true;
  generateButton.textContent = 'Ver cómo quedaría';
  hideWaiting();
  // Ya reservada: su código y su figura siguen a la vista.
  if (!isReserved()) {
    state.hasGeneratedModel = false;
    state.lookOptions = null;
    previewImage.hidden = previewActions.hidden = previewChoices.hidden = true;
    modelStage.classList.remove('ready');
    figureTitle.classList.add('visually-hidden');
    setModelState('Sin amiguito todavía', false);
    setOrderStatus('');
  }
  setActiveTab('prepare');
  // Si se perdió mientras se creaba, ya terminó: las opciones vuelven ahora y no después de acomodar la vista.
  state.generationBusy = false;
  syncButtons();
  if (quiet) return;
  // Con la pestaña ya abierta: el lector de pantalla no anuncia un texto escrito mientras estaba oculto.
  showState('Esta vista previa ya no está disponible. Puedes crear otra con las mismas fotos.');
  focusState();
}
onPreviewLost(() => forgetPreview());
onPreviewChanged(async () => {
  if (!(await runGeneration({ id: state.taskId, done: true }))) return;
  setOrderStatus('La vista previa elegida era otra: revisa la imagen y el total antes de reservar.', 'error');
  // Al abrirla la página sube hasta la pestaña, y el aviso quedaba fuera de la pantalla.
  document.querySelector('#order-status').scrollIntoView({ block: 'center' });
});
// Con otras fotos (a medio preparar, o que se cortaron al crear su figura) o sin ninguna, lo escrito puede ser de otra
// mascota: valen los datos de la vista previa.
onPetDetails(() =>
  state.taskId === pendingTaskId && uploadedKey && uploadedKey === photosKey()
    ? { petName: petNameInput.value, petNotes: petNotesInput.value }
    : {}
);
// Genera una vista previa nueva (sin id), pide otra para la misma figura (again) o retoma una que ya existe en el
// servidor (al recargar con un borrador): así no se genera otra, que costaría créditos. Al retomar (quiet), si la vista
// previa ya no está, no se muestra ningún error.
let lastFailed = false; // el servicio no pudo crear la última que se consultó (lo cuenta restoreDraft)
async function runGeneration({ id = null, done = false, again = false, quiet = false } = {}) {
  if (state.generationBusy || (!id && !selectedFiles.length)) return false;
  // El servidor rechaza enlaces en estos nombres (van en el correo de la reserva): mejor avisar antes de subir fotos.
  if (!id && [petNameInput.value, lookChoices().baseName].some((text) => LINK.test(text || ''))) {
    showState('El nombre de tu mascota no puede llevar enlaces ni direcciones web.');
    return false;
  }
  state.generationBusy = true;
  syncButtons();
  // Si ya estaba lista, se muestra directo, sin pasar por la pantalla de espera.
  const showWaiting = !done;
  if (showWaiting) startWaiting();
  else hideWaiting();
  if (!quiet) showState('');
  setModelState('Preparando la vista previa', false);
  if (showWaiting) generateButton.textContent = 'Creando la vista previa…';
  const petName = petNameInput.value.trim();
  let polling = false;
  try {
    if (again)
      await requestJson(
        '/api/again/' + encodeURIComponent(id),
        jsonPost(lookChoices()),
        'No se pudo pedir otra vista previa.'
      );
    if (!id) {
      id = await uploadPhotos(petName);
      uploadedKey = photosKey();
      // Otra mascota después de reservar: vuelve a guardarse el borrador, sin la que ya se reservó.
      if (isReserved()) {
        state.taskId = null;
        resumeSaving();
      }
    }
    // "Probar otra" de la figura anterior, con otras fotos a medio crear: las que están a la vista no son las suyas.
    if ((again || id === state.taskId) && pendingTaskId !== id) uploadedKey = '';
    pendingTaskId = id;
    polling = true;
    saveDraftSoon();
    setModelState('Dibujando', false);
    setWaitStep('queue');
    // Si ya estaba lista (borrador recuperado), se abre directo: pollTask espera antes de su primera consulta.
    const completed = done
      ? await requestJson('/api/status/' + encodeURIComponent(id), { cache: 'no-store' })
      : await pollTask(id);
    if (!completed.imageReady) throw new Error('La vista previa se generó, pero no se pudo mostrar.');
    setWaitStep('viewer');
    // En la demo (sin servidor) una imagen no pasa por el fetch simulado: se usa la de muestra directo.
    await loadImage(
      DEMO
        ? 'assets/images/vista-previa-muestra.png'
        : '/api/image/' + encodeURIComponent(id) + '?v=' + completed.attempts
    );
    previewReady(id, completed.options, completed.chosen ?? 0);
    showAttempts(completed.attempts);
    showChoices(id, completed.images || [], completed.chosen ?? 0);
    modelStage.classList.add('ready');
    // Un amiguito nuevo tras reservar otro: se quita el 3D anterior (visor, pista y aviso) y se corta su espera.
    run3d += 1;
    viewer.hidden = true;
    viewer.removeAttribute('src');
    viewerHint.hidden = true;
    document.querySelectorAll('.model-note').forEach((note) => note.remove());
    previewImage.hidden = false;
    previewImage.alt = previewAlt(completed.options);
    previewActions.hidden = false;
    // "Tu amiguito 2D" mientras se ve la vista previa; pasa a "Tu amiguito 3D" cuando llega el modelo.
    figureTitle.textContent = 'Tu amiguito 2D';
    figureTitle.classList.remove('visually-hidden');
    setModelState(lookSummary(completed.options) || 'Vista previa lista', true);
    if (showWaiting) stopWaiting(true);
    showState('Listo. Revisa cómo quedaría y, si te gusta, elige el tamaño.', 'success');
    generateButton.textContent = 'Ver cómo quedaría';
    // Con foco: el botón de generar quedó deshabilitado mientras se esperaba y el foco cayó al inicio de la página;
    // así el teclado y el lector de pantalla siguen en la pestaña nueva. Al recuperar un borrador no se mueve el foco.
    // Antes hay que habilitar la pestaña: deshabilitada no recibe el foco.
    syncButtons();
    setActiveTab('view', !quiet);
    return true;
  } catch (error) {
    // Si falló la conexión y no la vista previa, queda en el borrador: al recargar se retoma sin pagar otra. Sin id
    // falló la subida de fotos: no hay nada nuevo que retomar, y la que hubiera de antes no se toca.
    const recoverable = id && !error.final && error.status !== 404 && error.status !== 429;
    const lost = recoverable && (polling || !error.status);
    lastFailed = Boolean(error.final);
    // Se cortó al pedir otra de esta misma figura: el servidor puede tener ya elegida una que no se ha visto, con otras
    // opciones y otro precio. No se reserva hasta retomarla ("Probar otra" y "Ver cómo quedaría" la abren).
    if (lost && id === state.taskId && !isReserved()) {
      state.hasGeneratedModel = false;
      previewChoices.hidden = true; // vuelven, con la nueva, al retomarla
    }
    // Falló de verdad: el borrador vuelve a la anterior, y con estas fotos no se pide "otra" de aquella mascota.
    if (id && !recoverable && id !== state.taskId) {
      pendingTaskId = state.taskId || null;
      uploadedKey = '';
    }
    // El servidor cuenta también la que falló.
    if (error.attempts && id === state.taskId && state.hasGeneratedModel) showAttempts(error.attempts);
    setModelState(
      state.hasGeneratedModel || !previewImage.hidden ? 'Vista previa anterior' : 'Sin amiguito todavía',
      state.hasGeneratedModel
    );
    if (showWaiting) stopWaiting(false);
    generateButton.textContent = quiet ? 'Ver cómo quedaría' : 'Intentar de nuevo';
    if (error.status === 404) forgetPreview(quiet);
    else if (!quiet) {
      const message =
        // Un rechazo del servidor al pedirla (límite, servicio ocupado) muestra su propio motivo.
        lost
          ? 'Perdimos la conexión mientras se creaba la vista previa. Recarga la página para retomarla sin volver a empezar.'
          : error.message || 'Ocurrió un error al crear la vista previa.';
      showState(message);
      // "Probar otra" está en la pestaña de la figura: el aviso va también junto a la reserva, y siempre que quedó
      // apagada (si ya se reservó, no: ahí está el código).
      if ((!tabs[1].panel.hidden || !state.hasGeneratedModel) && !isReserved()) setOrderStatus(message, 'error');
    }
    return false;
  } finally {
    state.generationBusy = false;
    syncButtons();
  }
}
// Envía las fotos y las opciones, y devuelve el id de la vista previa que empezó a generarse.
async function uploadPhotos(petName) {
  const payload = new FormData();
  photosToSend().forEach((entry) => {
    payload.append('images', entry.file, entry.file.name);
    payload.append('image_label', entry.label);
  });
  payload.append('petName', petName);
  payload.append('notes', petNotesInput.value.trim());
  for (const [key, value] of Object.entries(lookChoices())) payload.append(key, value);
  payload.append('website', document.querySelector('#website').value);
  const started = await sendWithPass((headers) =>
    requestJson('/api/generate', { method: 'POST', body: payload, headers }, 'No se pudo iniciar la vista previa.')
  );
  return started.id;
}
// Con las mismas fotos se pide otra imagen de la misma figura (cuenta para el máximo); con otras, es una figura nueva.
const backToPreview = document.querySelector('#back-to-preview');
// Lleva a "Su figura", donde puede elegir entre las que ya generó.
backToPreview.addEventListener('click', () => {
  setActiveTab('view', true);
  previewChoices.scrollIntoView({ behavior: 'smooth', block: 'center' });
});
function generate() {
  // pendingTaskId distinto: unas fotos nuevas quedaron a medias por un corte de red, y no son las de state.taskId.
  const same = state.taskId && state.taskId === pendingTaskId && uploadedKey === photosKey();
  // Quedó a medias por un corte: se abre la que ya se pidió, sin gastar otro intento.
  if (same && !state.hasGeneratedModel) return runGeneration({ id: state.taskId });
  // Sin intentos: no se envía nada (el servidor lo rechazaría) y el aviso queda junto al botón, con la salida.
  if (same && state.attempts >= MAX_PREVIEWS) {
    showState(
      'Ya usaste las ' +
        MAX_PREVIEWS +
        ' vistas previas de este amiguito. Puedes volver a la que ya tienes, o subir otras fotos para crear un amiguito nuevo (si llegaste al límite del día, podrás seguir mañana).'
    );
    backToPreview.hidden = false;
    return;
  }
  backToPreview.hidden = true;
  return same ? runGeneration({ id: state.taskId, again: true }) : runGeneration();
}
previewAgain.addEventListener('click', () => runGeneration({ id: state.taskId, again: state.hasGeneratedModel }));
document.querySelector('#preview-change').addEventListener('click', () => {
  setActiveTab('prepare');
  showLook();
  document.querySelector('#look-options').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

const previewAlt = (options) => 'Vista previa del amiguito: ' + lookSummary(options);
// Miniaturas de las vistas previas ya generadas: tocar una la elige (sin costo, ya están hechas).
function showChoices(id, images, chosen) {
  previewChoices.hidden = images.length < 2;
  previewChoices.replaceChildren(
    ...images.map((options, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'preview-choice';
      button.setAttribute('aria-pressed', String(index === chosen));
      button.setAttribute('aria-label', 'Vista previa ' + (index + 1) + ': ' + lookSummary(options));
      const thumb = document.createElement('img');
      thumb.alt = '';
      thumb.src = DEMO
        ? 'assets/images/vista-previa-muestra.png'
        : '/api/image/' + encodeURIComponent(id) + '?n=' + index;
      button.append(thumb);
      button.addEventListener('click', async () => {
        try {
          const result = await requestJson(
            '/api/choose/' + encodeURIComponent(id),
            jsonPost({ index }),
            'No se pudo elegir esa vista previa.'
          );
          if (isReserved()) return;
          previewImage.src = thumb.src;
          previewImage.alt = previewAlt(result.options);
          previewReady(id, result.options, index);
          setModelState(lookSummary(result.options), true);
          previewChoices
            .querySelectorAll('button')
            .forEach((other) => other.setAttribute('aria-pressed', String(other === button)));
          showState('');
        } catch (error) {
          // Si ya se está creando otra, no se toca: olvidar aquí la sacaría también del borrador.
          if (error.status === 404 && !state.generationBusy) forgetPreview();
          else {
            showState(error.message);
            if (!isReserved()) setOrderStatus(error.message, 'error');
          }
        }
      });
      return button;
    })
  );
}

// --- Después de reservar: el 3D se genera desde la vista previa elegida y aparece aquí cuando está listo ---
async function show3d(code, email, awaitingPayment) {
  const run = ++run3d;
  previewActions.hidden = previewChoices.hidden = true;
  // Por transferencia (o sin forma de pago), el 3D se arma recién cuando el taller confirma el pago: no hay nada
  // que esperar aquí.
  if (awaitingPayment) {
    // El botón quedó abajo: la vista va a los datos para transferir, que es lo que el cliente tiene que hacer ahora.
    (
      document.querySelector('#order-status .transfer-details') || document.querySelector('#order-status')
    ).scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'center'
    });
    return;
  }
  setModelState('Armando su amiguito en 3D…', false);
  // El aviso va bajo la figura, donde aparecerá el 3D.
  const note = document.createElement('p');
  note.className = 'model-note';
  note.textContent = 'Tu amiguito en 3D aparecerá aquí en un par de minutos.';
  modelStage.after(note);
  const ask = (path) => fetch(path, jsonPost({ code, email }));
  // Unos 2 minutos en el servicio; se consulta cada 10 segundos, hasta 15 minutos.
  for (let tries = 0; tries < 90; tries += 1) {
    await wait(10000);
    const tracking = await ask('/api/tracking')
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    if (run !== run3d) return;
    if (tracking?.modelState === 'error') break;
    if (tracking?.modelState !== 'listo') continue;
    try {
      const model = await ask('/api/tracking/model');
      if (!model.ok) break;
      await loadViewer();
      const blob = await model.blob();
      if (run !== run3d) return;
      viewer.src = URL.createObjectURL(blob);
      viewer.hidden = false;
      previewImage.hidden = true;
      viewerHint.textContent = VIEWER_HINT;
      viewerHint.hidden = false;
      setModelState('Su amiguito en 3D', true);
      figureTitle.textContent = 'Tu amiguito 3D';
      note.textContent = '¡Tu amiguito en 3D está listo!';
      return;
    } catch {
      break;
    }
  }
  // Un error del 3D viejo no pisa el estado de una vista previa nueva que llegó mientras se descargaba.
  if (run !== run3d) return;
  setModelState('El 3D está tardando: lo verás en Mi pedido', false);
  note.textContent =
    'Si tu amiguito en 3D no aparece, vuelve a intentarlo más tarde en Mi pedido con tu código de reserva.';
}
onReserved((code, email, { awaitingPayment } = {}) => show3d(code, email, awaitingPayment));

form.addEventListener('submit', (event) => {
  event.preventDefault();
  // Enter en el nombre, desde la primera parte: el botón de crear y la espera están en la segunda.
  if (missingSteps().length || form.dataset.wizardCurrent === '1') return;
  generate();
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
    petNotes: petNotesInput.value,
    order: readOrderChoices(),
    taskId: pendingTaskId || state.taskId,
    // La última que estuvo lista: si la que se está creando falla, se vuelve a ella.
    previousId: state.taskId,
    // Si las fotos son las de esa vista previa, o ya las cambió por otras.
    samePhotos: uploadedKey === photosKey()
  };
}
function saveDraftSoon() {
  if (draftLoaded) scheduleSave(collectDraft);
}
form.addEventListener('input', saveDraftSoon);
form.addEventListener('change', saveDraftSoon);
orderForm.addEventListener('input', saveDraftSoon);
orderForm.addEventListener('change', saveDraftSoon);

// El aviso se quita apenas la persona sigue avanzando (toca un botón o escribe): ya eligió continuar.
let draftContinued = false;
function showDraftNotice(text) {
  draftText.textContent = text;
  if (draftContinued) return;
  draftNotice.hidden = false;
}
function continueDraft(event) {
  if (!event.isTrusted || draftNotice.hidden || draftNotice.contains(event.target)) return;
  if (event.type === 'click' && !event.target.closest('button, input, select, textarea, label, a, summary')) return;
  draftContinued = true;
  draftNotice.hidden = true;
}
// En captura: el aviso deja de ocupar lugar antes de que el botón tocado calcule hasta dónde bajar.
for (const type of ['click', 'input']) document.querySelector('main').addEventListener(type, continueDraft, true);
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
  const restoredKey = photosKey(); // antes de esperar las tallas: mientras tanto puede cambiar las fotos
  petNameInput.value = String(draft.petName || '');
  petNotesInput.value = String(draft.petNotes || '');
  await orderReady;
  applyOrderChoices(draft.order);
  const restored = 'Recuperamos lo que habías avanzado.';
  showDraftNotice(draft.taskId ? restored + ' Estamos abriendo su vista previa…' : restored);
  // Antes de volver a guardar: un corte de red al consultarla no la saca del borrador. Con las mismas fotos, "Ver cómo
  // quedaría" sigue pidiendo otra de la misma figura.
  if (draft.taskId) {
    pendingTaskId = draft.taskId;
    state.taskId = draft.previousId || null;
    if (draft.samePhotos !== false) uploadedKey = restoredKey;
  }
  draftLoaded = true;
  syncButtons();
  if (!draft.taskId) return;
  // Solo se retoma si el servidor todavía la tiene; si se reinició o venció, se sigue sin ella y el aviso lo dice.
  const open = async (id) => {
    let status;
    try {
      status = await requestJson('/api/status/' + encodeURIComponent(id), { cache: 'no-store' });
    } catch (error) {
      if (error.status === 404) {
        pendingTaskId = state.taskId = null;
        uploadedKey = '';
      }
      return false;
    }
    if (status.status !== 'failed') return runGeneration({ id, done: status.status === 'done', quiet: true });
    lastFailed = true;
    if (id !== state.taskId) {
      pendingTaskId = state.taskId;
      uploadedKey = '';
    }
    return false;
  };
  // Dos intentos: si falló "Probar otra", el servidor lo avisa una vez y después responde con la imagen buena; si falló
  // una figura nueva, el segundo abre la anterior.
  const ok = (await open(pendingTaskId)) || (pendingTaskId && (await open(pendingTaskId)));
  // No esperó y ya pidió otra, que sigue en curso: esa muestra su propio avance.
  if (state.generationBusy) {
    draftNotice.hidden = true;
    return;
  }
  // Se perdió, ahora o mientras se retomaba (con un corte de red no: pendingTaskId queda para el próximo intento).
  const gone = !ok && !pendingTaskId;
  showDraftNotice(
    restored +
      (ok
        ? lastFailed
          ? ' La última que pediste no se pudo crear: esta es la anterior.'
          : ' Su vista previa sigue lista.'
        : gone
          ? ' Su vista previa ya no está disponible: puedes crear otra con las mismas fotos.'
          : ' No pudimos abrir su vista previa: recarga la página para retomarla.')
  );
  // Si ya siguió avanzando, el aviso de arriba está cerrado: va junto al botón.
  if (!ok && draftContinued) showState(draftText.textContent);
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
// Al volver de pagar con Webpay: pagada, se muestra la reserva; si no, se recupera todo y se explica qué pasó.
const payment = readPaymentResult();
// Al volver de pagar, la página parte de cero: la vista previa elegida y el 3D se piden con el código y el correo que
// se guardaron antes de ir a Webpay (si no están, queda el aviso con el enlace a Mi pedido).
async function showPaidFigure() {
  const last = readLastOrder();
  const code = document.querySelector('#order-status .order-code')?.textContent;
  if (!last?.email || last.code !== code) return;
  const preview = await fetch('/api/tracking/preview', jsonPost({ code, email: last.email })).catch(() => null);
  if (preview?.ok) {
    previewImage.src = URL.createObjectURL(await preview.blob());
    previewImage.hidden = false;
    modelStage.classList.add('ready');
  }
  show3d(code, last.email);
}
if (payment.paid) {
  draftLoaded = true;
  setActiveTab('view');
  showPaidFigure();
  // El aviso de la reserva pagada queda bajo el formulario: se lleva la vista (y el foco) a su enlace.
  bringIntoView(document.querySelector('#order-status a'));
} else
  restoreDraft().then(() => {
    if (!payment.notice) return;
    // Volvió sin pagar y el servidor ya no tiene su vista previa: sin ella no puede reservar, así que parte por crear otra.
    if (payment.retry && !state.hasGeneratedModel) {
      showState(
        payment.notice[0] +
          (pendingTaskId
            ? ' No pudimos abrir su vista previa: recarga la página para retomarla.'
            : ' Primero crea otra vista previa: la anterior ya no está disponible.')
      );
      Promise.all([orderReady, loadSite()]).then(() => window.requestAnimationFrame(focusState));
      return;
    }
    setActiveTab('view');
    // Volvió de Webpay sin pagar: sus datos siguen ahí, en la segunda parte, listos para reintentar.
    showOrderStep('data');
    setOrderStatus(...payment.notice);
    // El aviso va junto al botón de reservar: se lleva la vista ahí para intentarlo de nuevo.
    bringIntoView(document.querySelector('#order-submit'));
  });
