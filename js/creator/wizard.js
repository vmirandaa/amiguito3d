// Creador por pasos, en computador y en celular.
// El formulario se muestra en dos pantallas: las fotos con su nombre y comentarios, y cómo la quiere (estilo, formato
// y base) con el permiso y el botón.
// No se mueven elementos (salvo los botones Atrás y Siguiente): cada uno lleva su número de paso y el CSS oculta los de los otros pasos.
import { el } from '../dom.js';
import { form, state, onChange, showState, stateIsSuccess, missingSteps } from './shared.js';

const WIZARD_STEPS = [
  {
    title: 'Sus fotos',
    parts: [
      '.studio-form-heading',
      '#upload-mode',
      '#angle-slots',
      '#upload-zone',
      '#file-list',
      '#more-angles',
      '.studio-fields',
      '#pet-name',
      '#pet-notes'
    ]
  },
  {
    title: 'Cómo la quieres',
    parts: [
      '#look-options',
      '.consent-row',
      '#generate-model',
      '#generate-hint',
      '#generation-progress',
      '.privacy-message'
    ]
  }
];
// tabIndex -1: recibe el foco al cambiar de paso (ver renderWizard), pero no es una parada de Tab.
const wizardHead = el('div', { className: 'wizard-head', tabIndex: -1 });
const wizardBack = el('button', { type: 'button', className: 'wizard-back' }, 'Atrás');
const wizardNext = el('button', { type: 'button', className: 'button button-dark wizard-next' });
const wizardHint = el('p', { className: 'wizard-hint', role: 'status' });
const wizardNav = el('div', { className: 'wizard-nav' }, wizardBack, wizardNext, wizardHint);
let wizardStep = 1;

WIZARD_STEPS.forEach((step, index) => {
  step.parts.forEach((selector) => {
    const element = form.querySelector(selector);
    const block =
      element &&
      (element.closest('.field-block') && !element.matches('fieldset') ? element.closest('.field-block') : element);
    if (block) block.dataset.wizardStep = String(index + 1);
  });
});
form.prepend(wizardHead);

function wizardBlocker(step) {
  const blocker = missingSteps().find((item) => item.step === step);
  return blocker ? 'Falta ' + blocker.text + ' para seguir.' : '';
}
function renderWizard(scroll) {
  form.classList.add('wizard');
  form.dataset.wizardCurrent = String(wizardStep);
  const dots = el('ol', { 'aria-hidden': 'true' });
  WIZARD_STEPS.forEach((step, index) => {
    const dotClass = index + 1 < wizardStep ? 'done' : index + 1 === wizardStep ? 'current' : '';
    dots.append(el('li', dotClass ? { className: dotClass } : {}));
  });
  // Solo los puntos de avance: el título de cada parte ya está en la página ("Sube fotos de tu mascota",
  // "¿Cómo la quieres?") y repetirlo junto a las pestañas era redundante. El nombre queda para el lector de pantalla.
  wizardHead.replaceChildren(el('span', { className: 'visually-hidden' }, WIZARD_STEPS[wizardStep - 1].title), dots);
  // En la primera parte, "Siguiente" va justo bajo los comentarios: al final del formulario, la foto recién subida (que
  // crece en la otra columna) lo empujaba fuera de la pantalla.
  (wizardStep === 1 ? form.querySelector('.studio-fields') : form).append(wizardNav);
  wizardBack.hidden = wizardStep === 1;
  wizardNext.hidden = wizardStep === WIZARD_STEPS.length;
  wizardNext.textContent =
    'Siguiente: ' + WIZARD_STEPS[Math.min(wizardStep, WIZARD_STEPS.length - 1)].title.toLowerCase();
  wizardHint.textContent = '';
  // Un aviso de éxito del paso anterior ("Foto lista.") ya no aporta al cambiar de paso.
  if (scroll && stateIsSuccess()) showState('');
  if (scroll) {
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // Sin esto el foco queda en "Siguiente", que va después de los campos del paso nuevo (o se oculta en el último):
    // con teclado se saltaba el paso entero, y el lector de pantalla no anunciaba el cambio.
    wizardHead.focus({ preventScroll: true });
  }
}

wizardNext.addEventListener('click', () => {
  const blocker = wizardBlocker(wizardStep);
  if (blocker) {
    wizardHint.textContent = blocker;
    return;
  }
  wizardStep = Math.min(wizardStep + 1, WIZARD_STEPS.length);
  renderWizard(true);
});
wizardBack.addEventListener('click', () => {
  if (state.generationBusy) return;
  wizardStep = Math.max(wizardStep - 1, 1);
  renderWizard(true);
});
// "Cambiar opciones": abre la parte del estilo, el formato y la base (al recargar, el formulario parte en las fotos).
export function showLook() {
  wizardStep = WIZARD_STEPS.length;
  renderWizard(false);
}
// Lo que faltaba ya está (la foto terminó de prepararse): el aviso se va solo.
onChange(() => {
  const blocker = wizardBlocker(wizardStep);
  // Solo si cambió: reescribir el mismo texto lo haría sonar de nuevo en el lector de pantalla.
  if (wizardHint.textContent && wizardHint.textContent !== blocker) wizardHint.textContent = blocker;
});
renderWizard(false);
