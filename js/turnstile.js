// Turnstile de Cloudflare en el navegador (ver lib/turnstile.mjs). Solo si el servidor lo tiene activado; el script se
// carga recién cuando la persona empieza a usar el formulario, y casi siempre comprueba sin mostrar nada.
import { el } from './dom.js';
import { loadSite } from './site.js';

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const WAIT = 30_000; // todo junto: cargar el script y comprobar
const WAIT_PERSON = 120_000; // con la casilla a la vista, el tiempo de verla y marcarla
// Errores de configuración (clave o dominio): Cloudflare dice que no sirve reintentar.
const BROKEN = /^(110100|110110|110200|400020)$/;

function loadScript() {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Turnstile no cargó'));
    document.head.append(script);
  });
}

// `box` es donde aparece la casilla si Cloudflare la necesita. Devuelve una función que entrega las cabeceras de un
// envío: con la comprobación, o vacías si no está activado o no se pudo hacer (el servidor decide y explica qué pasó).
export function humanCheck(form, box) {
  const note = el('p', { className: 'human-check-note', role: 'status' });
  box.before(note);
  let widget = null;
  let token = '';
  let used = false;
  let broken = false;
  let finish = () => {}; // termina la espera en curso
  let extend = () => {}; // o la alarga
  let started = null;
  const start = () =>
    (started ??= loadSite().then(async ({ turnstile }) => {
      if (!turnstile) return;
      await loadScript();
      widget = window.turnstile.render(box, {
        sitekey: turnstile,
        appearance: 'interaction-only',
        size: 'flexible',
        language: 'es',
        theme: document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light',
        callback(value) {
          token = value;
          note.textContent = '';
          finish();
        },
        'expired-callback': () => (token = ''),
        // Los demás errores (la red, por ejemplo) los reintenta solo a los pocos segundos: se sigue esperando.
        'error-callback'(code) {
          if (!BROKEN.test(code)) return;
          broken = true;
          finish();
        },
        'before-interactive-callback'() {
          note.textContent = 'Marca la casilla para continuar.';
          extend();
        }
      });
    })).catch(() => (started = null)); // si el script no cargó, el próximo envío lo pide de nuevo
  for (const type of ['focusin', 'pointerdown', 'change']) form.addEventListener(type, start, { once: true });
  return async () => {
    // Cada comprobación sirve para un solo envío.
    if (used) {
      used = false;
      token = '';
      window.turnstile.reset(widget);
    }
    await new Promise((resolve) => {
      let timer = setTimeout(resolve, WAIT);
      finish = () => {
        clearTimeout(timer);
        resolve();
      };
      extend = () => {
        clearTimeout(timer);
        timer = setTimeout(resolve, WAIT_PERSON);
      };
      // La casilla ya estaba a la vista antes de enviar.
      if (note.textContent) extend();
      start().then(() => {
        if (widget === null || token || broken) finish();
      });
    });
    used = Boolean(token);
    return token ? { 'x-amiguito-turnstile': token } : {};
  };
}
