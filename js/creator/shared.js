// Estado compartido de las partes del creador (fotos, pasos en celular, espera y reserva).

export const form = document.querySelector('#generation-form');
const stateBox = document.querySelector('#generation-state');
const tailNotesInput = document.querySelector('#tail-notes');
const consentInput = document.querySelector('#consent');

// Fotos elegidas: { file, sourceKey, label, previewUrl }. label es el ángulo (Front, Left…) o '?' si no se sabe.
export const selectedFiles = [];

export const state = {
  serviceReady: false, // el servidor tiene conectado el servicio 3D
  serviceProblem: '', // por qué no se puede generar ahora (servicio no conectado o sin conexión)
  generationBusy: false, // hay una vista previa en curso
  preparingPhotos: 0, // fotos que se están achicando en el navegador
  hasGeneratedModel: false, // ya hay una vista previa lista para reservar
  taskId: null // vista previa que se reserva
};

// Cada parte avisa cuando cambia algo que afecta a los botones; creator.js decide qué se habilita.
let listener = () => {};
export function onChange(fn) {
  listener = fn;
}
export function notifyChange() {
  listener();
}

// Mensaje bajo el formulario de fotos. kind: 'success' o vacío.
export function showState(message, kind) {
  stateBox.textContent = message || '';
  stateBox.className = 'generation-state' + (kind ? ' ' + kind : '');
}
export function stateIsSuccess() {
  return stateBox.classList.contains('success');
}

// La cola es lo que más falla cuando no aparece en las fotos, así que se pregunta siempre.
export function tailChoice() {
  const checked = form.querySelector('input[name="tail"]:checked');
  return checked ? checked.value : '';
}
function tailReady() {
  return tailChoice() !== '' && (tailChoice() !== 'not-visible' || tailNotesInput.value.trim().length >= 3);
}

// Lo que falta para generar, en orden, con la parte del asistente de celular donde se resuelve.
// Una sola lista para el creador ("Falta a, b y c.") y para el asistente: así no se desfasan.
export function missingSteps() {
  const missing = [];
  if (state.preparingPhotos) missing.push({ step: 1, text: 'esperar a que se preparen las fotos' });
  else if (!selectedFiles.length) missing.push({ step: 1, text: 'subir al menos una foto' });
  if (!tailChoice()) missing.push({ step: 2, text: 'contarnos si se ve su cola' });
  else if (!tailReady()) missing.push({ step: 2, text: 'describir su cola' });
  // El nombre para la base va en la imagen: sin él no se puede generar.
  const baseName = document.querySelector('.look-options .base-name');
  if (baseName && !baseName.hidden && !baseName.querySelector('input').value.trim())
    missing.push({ step: 3, text: 'escribir el nombre para la base' });
  if (!consentInput.checked) missing.push({ step: 3, text: 'aceptar el envío de las fotos' });
  return missing;
}
// "a", "a y b", "a, b y c".
export function joinList(items) {
  return items.length > 1 ? items.slice(0, -1).join(', ') + ' y ' + items.at(-1) : items[0] || '';
}

export function wait(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}
