// Modelos: el visor los abre por enlace directo. La descarga se pide aparte para que, si la sesión venció,
// se vea el aviso en vez de bajar un archivo de error con nombre .glb.
import { request } from '../api.js';
import { loadViewer, viewerMaterials, paintMaterials, VIEWER_HINT } from '../viewer.js';
import { el } from '../dom.js';
import { endSessionOn401 } from './shared.js';
import { photoThumb } from './photos.js';

const modelDialog = document.querySelector('#model-dialog');
const modelTitle = document.querySelector('#model-dialog-title');
const modelStatus = document.querySelector('#model-dialog-status');
const adminViewer = document.querySelector('#admin-viewer');
const viewWhite = document.querySelector('#view-white');
const viewColor = document.querySelector('#view-color');
const viewDownload = document.querySelector('#view-download');
const modelPhotos = document.querySelector('#model-photos');
let openCode = '';
let openUrl = '';
let openMaterials = [];

function modelSrc(code) {
  return '/api/admin/model/' + code;
}
export async function downloadModel(code) {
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
  setModelStatus(VIEWER_HINT);
});
adminViewer.addEventListener('error', () => {
  showViewer(false);
  setModelStatus('El archivo del modelo no se pudo abrir.', true);
});

export function openModel(order) {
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
