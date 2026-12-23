import { loadCatalog } from './catalog.js';
import { loadViewer, createViewer, SAMPLE_WHITE, viewerMaterials, paintMaterials } from './viewer.js';
import { canPaint, formatPrice, CONTACT_EMAIL, CONTACT_MAILTO } from './rules.js';
import { el, PHONE_QUERY } from './dom.js';
import { loadSite, whatsappLink, formatPhone, payMode, applyPayTexts } from './site.js';

// Enlaces al correo de contacto (js/rules.js): los que no traen texto propio muestran el correo.
for (const link of document.querySelectorAll('[data-contact-email]')) {
  link.href = CONTACT_MAILTO;
  link.textContent ||= CONTACT_EMAIL;
}

// WhatsApp en el pie de cada página, antes del correo, solo si el servidor tiene un número configurado.
// Los textos de pago dicen lo que el servidor ofrece (transferencia, Webpay o las dos).
loadSite().then(({ payments }) => applyPayTexts(payMode(payments)));
// En Privacidad, lo de Turnstile se dice solo si está activado.
loadSite().then(({ turnstile }) => {
  for (const text of document.querySelectorAll('[data-turnstile]')) text.hidden = !turnstile;
});
loadSite().then(({ phone }) => {
  if (!phone) return;
  for (const links of document.querySelectorAll('.footer-links')) {
    const link = el(
      'a',
      { href: whatsappLink(phone), rel: 'noopener', target: '_blank' },
      'WhatsApp ' + formatPhone(phone)
    );
    links.insertBefore(link, links.querySelector('[data-contact-email]'));
  }
});

const menuButton = document.querySelector('.menu-toggle');
const nav = document.querySelector('.nav');
const themeButton = document.querySelector('#theme-toggle');
const themeLabel = document.querySelector('#theme-label');

function setTheme(isDark, savePreference = false) {
  // El sistema de colores lee el modo desde la raíz (:root[data-mode]).
  document.documentElement.dataset.mode = isDark ? 'dark' : 'light';
  // La barra del navegador en el celular toma el color de fondo del modo elegido.
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.content = isDark ? '#0f0907' : '#faf6f1';
  // Sin aria-pressed: la etiqueta dice a qué modo cambia, y "Modo claro, presionado" se leía al revés.
  themeLabel.textContent = isDark ? 'Modo claro' : 'Modo oscuro';
  if (savePreference) {
    try {
      localStorage.setItem('amiguito-theme', isDark ? 'dark' : 'light');
    } catch {}
  }
}

// Sin una elección guardada el sitio queda en oscuro (como js/theme-boot.js); el botón fija una preferencia.
function savedTheme() {
  try {
    const saved = localStorage.getItem('amiguito-theme');
    return saved === 'dark' || saved === 'light' ? saved : null;
  } catch {
    return null;
  }
}
setTheme(savedTheme() !== 'light');
themeButton.addEventListener('click', () => {
  const nextIsDark = document.documentElement.dataset.mode !== 'dark';
  if (document.startViewTransition) document.startViewTransition(() => setTheme(nextIsDark, true));
  else setTheme(nextIsDark, true);
});

// Tallas de la portada: la misma figura dibujada a escala sobre cada precio, desde data/catalog.json.
// La altura sale de la medida ("8 cm" → 8) relativa a la talla más grande, así que se actualiza sola.
const sizeRow = document.querySelector('#size-row');
if (sizeRow) {
  loadCatalog()
    .finally(() => sizeRow.removeAttribute('aria-busy'))
    .then((catalog) => {
      const cms = catalog.tallas.map((size) => parseFloat(String(size.medida).replace(',', '.')) || 0);
      const tallest = Math.max(...cms);
      sizeRow.replaceChildren(
        ...catalog.tallas.map((size, index) => {
          const item = el(
            'li',
            { className: size.destacada ? 'size--featured' : '' },
            el('img', {
              className: 'size-figure',
              src: 'assets/images/sample-figure.webp',
              width: 900,
              height: 1200,
              alt: '',
              loading: 'lazy'
            }),
            el('span', { className: 'size-cm' }, size.medida),
            el('span', { className: 'size-price' }, formatPrice(size.precio)),
            el(
              'span',
              { className: 'size-note' },
              canPaint(size) ? 'Pintada, +' + formatPrice(size.pintada) : size.descripcion
            ),
            size.destacada ? el('span', { className: 'size-badge' }, 'La más elegida') : ''
          );
          item.style.setProperty('--scale', tallest ? cms[index] / tallest : 1);
          return item;
        })
      );
      const formats = (catalog.extras?.formatos || []).filter((format) => format.precio > 0);
      const formatsLine = document.querySelector('#size-formats');
      if (formatsLine && formats.length)
        formatsLine.textContent =
          'También como ' +
          formats
            .map((format) => format.nombre[0].toLowerCase() + format.nombre.slice(1))
            .join(', ')
            .replace(/, ([^,]*)$/, ' o $1') +
          '.';
      const shipping = document.querySelector('#shipping-note');
      if (shipping) shipping.textContent = catalog.envio || '';
    })
    .catch(() => {
      sizeRow.replaceChildren(
        el(
          'li',
          { className: 'size-fallback' },
          'No pudimos cargar los precios. ',
          el('a', { href: CONTACT_MAILTO }, 'Escríbenos'),
          ' y te los enviamos.'
        )
      );
    });
}

function setMenu(open) {
  nav.classList.toggle('open', open);
  menuButton.setAttribute('aria-expanded', String(open));
  menuButton.setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú');
}
menuButton.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
nav.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => setMenu(false)));
// Tocar fuera del menú abierto lo cierra, como el teclado al tocar fuera de un campo.
document.addEventListener('click', (event) => {
  if (nav.classList.contains('open') && !nav.contains(event.target) && !menuButton.contains(event.target))
    setMenu(false);
});
// Escape cierra el menú abierto y devuelve el foco al botón, como cualquier menú desplegable.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !nav.classList.contains('open')) return;
  setMenu(false);
  menuButton.focus();
});

// Figura 3D de muestra en la portada. Si existe assets/models/sample-figure.glb se carga el visor y la figura gira
// sobre la imagen fija (assets/images/sample-figure.webp); si el modelo o el visor no cargan, queda esa imagen.
const heroModelSlot = document.querySelector('#hero-model');
// Se arma después de que la página terminó de cargar: el visor (1 MB) y la figura (0,5 MB comprimida) no compiten
// con la imagen fija, los textos y las fuentes, que es lo que se ve primero (sobre todo con datos móviles).
function startHeroModel() {
  // Sin visor o sin modelo (evento error) queda la imagen fija. 'eager': el espacio está oculto hasta que
  // carga, así que con 'lazy' nunca empezaría.
  loadViewer().catch(() => {});
  const viewer = createViewer({
    src: 'assets/models/sample-figure.glb',
    alt: 'Amiguito 3D de muestra, en blanco como se imprime',
    loading: 'eager',
    'camera-controls': '',
    'disable-zoom': '',
    'disable-pan': '',
    'touch-action': 'pan-y',
    'interaction-prompt': 'none',
    'shadow-intensity': '0',
    'environment-image': 'neutral',
    // Más luz que en el resto del sitio: en la portada oscura la figura tiene que verse blanca.
    exposure: '1.15',
    'field-of-view': '24deg',
    'camera-orbit': '25deg 78deg auto'
  });
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    viewer.setAttribute('auto-rotate', '');
    viewer.setAttribute('rotation-per-second', '18deg');
  }
  viewer.addEventListener(
    'load',
    () => {
      paintMaterials(viewerMaterials(viewer), true, SAMPLE_WHITE);
      document.querySelector('.hero-stage').classList.add('has-figure');
      const caption = document.querySelector('#hero-caption');
      if (caption)
        caption.textContent = 'Amiguito de muestra hecho con IA, en blanco como llega. Arrástralo para girarlo.';
    },
    { once: true }
  );
  // El foco queda dentro del visor (su sombra), donde la página no lo puede pintar: se marca solo cuando llega con
  // el teclado, así el contorno se ve al usar Tab y no al hacer clic para girar la figura.
  viewer.addEventListener('focusin', () =>
    viewer.toggleAttribute('data-keyboard-focus', Boolean(viewer.shadowRoot?.activeElement?.matches(':focus-visible')))
  );
  viewer.addEventListener('focusout', () => viewer.removeAttribute('data-keyboard-focus'));
  heroModelSlot.append(viewer);
}
// Y recién cuando el navegador queda libre: así la portada se pinta antes de que el visor ocupe el procesador
// (en un celular lento, ~1 s de trabajo que de otro modo atrasa todo lo demás).
function startWhenIdle() {
  // Dos cuadros: el primero es el pintado de la portada; recién después se espera a que el navegador quede libre.
  window.requestAnimationFrame(() =>
    window.requestAnimationFrame(() => {
      if ('requestIdleCallback' in window) window.requestIdleCallback(startHeroModel, { timeout: 3000 });
      else window.setTimeout(startHeroModel, 200);
    })
  );
}
// En pantallas táctiles (celular, tablet) queda la imagen fija: el visor es ~1 MB de código que un celular tarda en
// procesar, y la figura 0,5 MB más de datos.
if (heroModelSlot && !window.matchMedia('(pointer: coarse)').matches) {
  if (document.readyState === 'complete') startWhenIdle();
  else window.addEventListener('load', startWhenIdle, { once: true });
}

// Movimiento con el scroll (portada): cada parte recibe su avance de 0 a 1 y el CSS decide qué mover.
// --p: cuánto ha pasado por la pantalla ([data-scroll]). --pin: avance dentro de una escena fija ([data-pin]).
// --page: avance de toda la página (la línea bajo la barra). Con "reducir movimiento" el CSS no usa estos valores.
const flowing = [...document.querySelectorAll('[data-scroll]')];
const pinned = [...document.querySelectorAll('[data-pin]')];
// Mismo ancho que scss/pages/_home.scss: en celular, o con "reducir movimiento", el CSS no mueve nada y no se calcula.
const MOTION_QUERY = window.matchMedia('(prefers-reduced-motion: no-preference) and (min-width: 700.0625px)');
if (flowing.length || pinned.length) {
  const root = document.documentElement;
  const clamp = (n) => Math.min(1, Math.max(0, n)).toFixed(4);
  let scenesQueued = false;
  const updateScenes = () => {
    scenesQueued = false;
    const vh = window.innerHeight;
    root.style.setProperty('--page', clamp(window.scrollY / Math.max(1, root.scrollHeight - vh)));
    if (!MOTION_QUERY.matches) return;
    for (const part of flowing) {
      const box = part.getBoundingClientRect();
      part.style.setProperty('--p', clamp((vh - box.top) / (vh + box.height)));
    }
    for (const part of pinned) {
      const box = part.getBoundingClientRect();
      part.style.setProperty('--pin', clamp(-box.top / Math.max(1, box.height - vh)));
    }
  };
  const queueScenes = () => {
    if (scenesQueued) return;
    scenesQueued = true;
    requestAnimationFrame(updateScenes);
  };
  window.addEventListener('scroll', queueScenes, { passive: true });
  window.addEventListener('resize', queueScenes);
  MOTION_QUERY.addEventListener('change', queueScenes);
  updateScenes();
}

// iPhone: tocar fuera de un campo no cierra el teclado. Un toque corto (no al deslizar, que termina en pointercancel)
// sobre algo que no es un control saca el foco del campo y el teclado se cierra.
let tapStart = null;
document.addEventListener(
  'pointerdown',
  (event) => (tapStart = event.pointerType === 'touch' ? [event.clientX, event.clientY] : null),
  { passive: true }
);
document.addEventListener('pointerup', (event) => {
  if (!tapStart || Math.hypot(event.clientX - tapStart[0], event.clientY - tapStart[1]) > 10) return;
  tapStart = null;
  const field = document.activeElement;
  if (!field?.matches('input, textarea, select')) return;
  if (event.target.closest('input, textarea, select, label, button, a, summary, [role="button"]')) return;
  field.blur();
});

// Índice de términos y privacidad: marca con aria-current la sección que se está leyendo (la que cruza la franja
// alta de la pantalla). Solo visual; sin script el índice sigue llevando a cada sección.
const legalLinks = [...document.querySelectorAll('.legal-index a')];
if (legalLinks.length && 'IntersectionObserver' in window) {
  const linkFor = new Map(legalLinks.map((link) => [link.hash.slice(1), link]));
  const observer = new IntersectionObserver(
    (entries) => {
      const seen = entries.filter((entry) => entry.isIntersecting);
      if (!seen.length) return;
      legalLinks.forEach((link) => link.removeAttribute('aria-current'));
      linkFor.get(seen[0].target.id)?.setAttribute('aria-current', 'true');
    },
    { rootMargin: '-20% 0px -70% 0px' }
  );
  document.querySelectorAll('.legal-section').forEach((section) => observer.observe(section));
}

// Botón fijo "Crear mi amiguito" en celular: se muestra una vez que el botón de la portada quedó atrás
// y se esconde cuando hay otro botón para crear la figura a la vista (las tallas, que lo traen) o al llegar al pie.
const stickyCta = document.querySelector('#sticky-cta');
if (stickyCta) {
  const stickyQuery = window.matchMedia(PHONE_QUERY);
  const heroCta = document.querySelector('.hero-actions');
  const otherCtas = [document.querySelector('#precios'), document.querySelector('.footer')].filter(Boolean);
  const stickyLink = stickyCta.querySelector('a');
  let stickyQueued = false;
  const onScreen = (element) => {
    const box = element.getBoundingClientRect();
    return box.bottom > 0 && box.top < window.innerHeight;
  };
  const updateSticky = () => {
    stickyQueued = false;
    const show =
      stickyQuery.matches && heroCta && heroCta.getBoundingClientRect().bottom < 0 && !otherCtas.some(onScreen);
    stickyCta.classList.toggle('visible', show);
    stickyCta.setAttribute('aria-hidden', String(!show));
    stickyLink.tabIndex = show ? 0 : -1;
  };
  const queueSticky = () => {
    if (stickyQueued) return;
    stickyQueued = true;
    window.setTimeout(updateSticky, 60);
  };
  window.addEventListener('scroll', queueSticky, { passive: true });
  window.addEventListener('resize', queueSticky);
  stickyQuery.addEventListener('change', queueSticky);
  updateSticky();
}

// Encabezado: el logo es más grande al principio de la página y se achica al bajar. Dos límites (40 y 4 px)
// para que no cambie de ida y vuelta justo en el borde.
const header = document.querySelector('.header');
if (header) {
  const updateHeader = () => {
    if (window.scrollY > 40) header.classList.add('scrolled');
    else if (window.scrollY < 4) header.classList.remove('scrolled');
  };
  window.addEventListener('scroll', updateHeader, { passive: true });
  updateHeader();
  const moved = () => header.classList.add('moved');
  for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'])
    window.addEventListener(type, moved, { once: true, passive: true });
}

// Al recargar (F5) la página parte desde arriba y baja con una animación hasta donde estaba la persona (en el panel,
// sin animación). Al volver
// con "atrás" o "adelante" vuelve a esa posición sin animación. La posición se guarda al salir de la página.
const SCROLL_KEY = 'amiguito-scroll:' + location.pathname;
const navigation = performance.getEntriesByType('navigation')[0]?.type;
let savedScroll = 0;
try {
  savedScroll = Number(sessionStorage.getItem(SCROLL_KEY)) || 0;
} catch {
  /* almacenamiento bloqueado: el navegador hace lo de siempre */
}
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
window.addEventListener('pagehide', () => {
  try {
    sessionStorage.setItem(SCROLL_KEY, String(Math.round(window.scrollY)));
  } catch {
    /* almacenamiento bloqueado */
  }
});
if (savedScroll > 0 && (navigation === 'reload' || navigation === 'back_forward')) {
  window.scrollTo({ top: 0, behavior: 'instant' });
  // En el panel (reservas y mensajes) vuelve sin animación: ahí se recarga seguido y el recorrido estorbaba.
  const admin = document.body.classList.contains('admin-page');
  const animate = navigation === 'reload' && !admin && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Animación propia de 1 s (la del navegador se sentía muy rápida). Si la persona toca o mueve la página, se detiene.
  const glide = () => {
    const start = performance.now();
    let frame = 0;
    const stop = () => cancelAnimationFrame(frame);
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'])
      window.addEventListener(type, stop, { once: true, passive: true });
    const step = (now) => {
      const t = Math.min(1, (now - start) / 1000);
      window.scrollTo({ top: savedScroll * (1 - (1 - t) ** 3), behavior: 'instant' });
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };
  // Después de "load": las imágenes y escenas ya tienen su alto y la posición guardada vuelve a estar en su lugar.
  const restore = () => (animate ? glide() : window.scrollTo({ top: savedScroll, behavior: 'instant' }));
  // El panel dibuja sus reservas y mensajes después de "load": avisa con este evento cuando ya tienen su alto.
  if (admin) document.addEventListener('amiguito:cargado', restore, { once: true });
  else if (document.readyState === 'complete') restore();
  else window.addEventListener('load', restore, { once: true });
}
