// Pantalla de espera mientras se genera la vista previa: etapas, tiempo transcurrido, avance y consejos.
import { wait } from './shared.js';
import { requestJson } from '../api.js';
import { loadSite, payMode, PAY_TEXTS } from '../site.js';

const progressBox = document.querySelector('#generation-progress');
const progressFill = document.querySelector('#progress-fill');
const progressText = document.querySelector('#progress-text');
const progressTime = document.querySelector('#progress-time');
const waitSteps = document.querySelector('#wait-steps');
const waitTip = document.querySelector('#wait-tip');

const WAIT_STEPS = {
  send: 'Enviando las fotos…',
  queue: 'Revisando sus fotos…',
  shape: 'Dibujando su amiguito…',
  detail: 'Afinando los detalles…',
  viewer: 'Mostrando la vista previa…'
};
const WAIT_TIPS = [
  'La medida de cada talla es el lado más largo del amiguito. En la portada las ves a escala, una junto a otra.',
  'El amiguito llega en blanco, listo para pintar o para dejarlo así. Si prefieres, al reservar puedes pedirlo pintado por el taller.',
  'Reservar no te cobra nada todavía: te escribimos para confirmar el pago y el envío.',
  'Con el código de tu reserva y tu correo puedes ver en qué etapa va en «Mi pedido».',
  'Si la imagen no te convence, puedes pedir otra (hasta 3 por amiguito) o cambiar el estilo y el formato.',
  'Cuando se confirma tu pago, armamos su amiguito en 3D a partir de la imagen que elegiste. Lo verás en Mi pedido.',
  'Los detalles muy finos, como bigotes o pelos sueltos, se simplifican para que el amiguito se pueda imprimir.'
];
// El consejo del pago dice lo que el servidor ofrece.
const PAY_TIP = 2;
loadSite().then(({ payments }) => {
  WAIT_TIPS[PAY_TIP] = PAY_TEXTS.espera[payMode(payments)] || WAIT_TIPS[PAY_TIP];
});
const PAGE_TITLE = document.title;
const waitState = { started: 0, clock: null, tipIndex: 0, realProgress: 0 };

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
export function setWaitStep(step) {
  const order = Object.keys(WAIT_STEPS);
  const current = order.indexOf(step);
  waitSteps.querySelectorAll('li').forEach((item) => {
    const index = order.indexOf(item.dataset.step);
    item.classList.toggle('done', index < current);
    item.classList.toggle('current', index === current);
  });
  progressText.textContent = WAIT_STEPS[step];
}
function tickWait() {
  const elapsed = Date.now() - waitState.started;
  progressTime.textContent = formatElapsed(elapsed);
  // Avance estimado: se acerca al 95 % sin llegar, porque el servicio no informa un porcentaje real.
  // Si el servicio informa su avance real (Tripo lo hace), se usa cuando va por delante de la estimación.
  const estimate = Math.max(4 + 91 * (1 - Math.exp(-elapsed / 25000)), Math.min(95, waitState.realProgress));
  progressFill.style.setProperty('--progress', Number(estimate.toFixed(1)) / 100);
  const seconds = Math.floor(elapsed / 1000);
  if (seconds > 0 && seconds % 10 === 0) showWaitTip(waitState.tipIndex + 1);
}
function showWaitTip(index) {
  waitState.tipIndex = index % WAIT_TIPS.length;
  waitTip.textContent = WAIT_TIPS[waitState.tipIndex];
}
export function startWaiting() {
  waitState.started = Date.now();
  waitState.realProgress = 0;
  progressBox.hidden = false;
  progressBox.classList.remove('finished', 'failed');
  progressFill.style.setProperty('--progress', 0.04);
  progressTime.textContent = '0:00';
  showWaitTip(Math.floor(Math.random() * WAIT_TIPS.length));
  setWaitStep('send');
  window.clearInterval(waitState.clock);
  waitState.clock = window.setInterval(tickWait, 1000);
  // Las opciones se acaban de ocultar: se espera ese cambio y se centra la espera, para que se note que ya empezó.
  window.requestAnimationFrame(() => progressText.scrollIntoView({ behavior: 'smooth', block: 'center' }));
}
export function hideWaiting() {
  progressBox.hidden = true;
}
export function stopWaiting(ok) {
  window.clearInterval(waitState.clock);
  progressBox.classList.add(ok ? 'finished' : 'failed');
  if (ok) {
    waitSteps.querySelectorAll('li').forEach((item) => {
      item.classList.add('done');
      item.classList.remove('current');
    });
    progressFill.style.setProperty('--progress', 1);
    progressText.textContent = 'La vista previa está lista.';
    // Si el cliente se fue a otra pestaña, el título le avisa que ya puede volver.
    if (document.hidden) document.title = '✓ Su amiguito está listo · AMIGUITO 3D';
  } else {
    progressText.textContent = 'No se pudo completar.';
    if (document.hidden) document.title = 'No se pudo crear el amiguito · AMIGUITO 3D';
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) document.title = PAGE_TITLE;
});

// Pregunta al servidor cómo va la vista previa hasta que esté lista, falle o pasen 20 minutos.
export async function pollTask(id) {
  const deadline = Date.now() + 20 * 60 * 1000;
  let delay = 3000;
  let failures = 0;
  // Tras un fallo se vuelve a preguntar aunque el plazo haya vencido: al volver al celular después de un rato, la primera
  // consulta suele fallar y el servidor ya la tiene lista. El tope de fallos seguidos lo limita.
  while (failures || Date.now() < deadline) {
    await wait(delay);
    let result;
    try {
      result = await requestJson('/api/status/' + encodeURIComponent(id), {}, 'No se pudo consultar el avance.');
      failures = 0;
    } catch (error) {
      // Un corte de red o un tropiezo del servidor no pierde la vista previa (ya costó créditos): se sigue esperando.
      // Solo se rinde si el servidor ya no la tiene (404) o tras varios fallos seguidos.
      failures += 1;
      if (error.status === 404 || failures >= 6) throw error;
      delay = Math.min(delay + 2000, 15000);
      continue;
    }
    if (result.status === 'failed')
      throw Object.assign(new Error(result.error || 'No pudimos crear la vista previa con esta foto.'), {
        final: true,
        attempts: result.attempts
      });
    if (result.status === 'done') return result;
    if (Number(result.progress) > 0) waitState.realProgress = Number(result.progress);
    if (result.status === 'generating' || result.status === 'downloading') {
      setWaitStep(Date.now() - waitState.started > 20000 || result.status === 'downloading' ? 'detail' : 'shape');
    }
    delay = Math.min(delay + 1000, 8000);
  }
  throw Object.assign(new Error('La vista previa está tardando más de lo esperado. Inténtalo nuevamente más tarde.'), {
    final: true
  });
}
