import { loadCatalog } from './catalog.js';
import { loadViewer, SAMPLE_WHITE, viewerMaterials, paintMaterials } from './viewer.js';
import { canPaint, formatPrice } from './rules.js';
import { el, PHONE_QUERY } from './dom.js';
import { loadSite, whatsappLink, formatPhone } from './site.js';

// WhatsApp en el pie de cada página, antes del correo, solo si el servidor tiene un número configurado.
loadSite().then(({ phone }) => {
  if (!phone) return;
  for (const links of document.querySelectorAll('.footer-links')) {
    const link = el(
      'a',
      { href: whatsappLink(phone), rel: 'noopener', target: '_blank' },
      'WhatsApp ' + formatPhone(phone)
    );
    links.insertBefore(link, links.querySelector('a[href^="mailto:"]'));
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
  if (themeColor) themeColor.content = isDark ? '#171b18' : '#f6f4ee';
  // Sin aria-pressed: la etiqueta dice a qué modo cambia, y "Modo claro, presionado" se leía al revés.
  themeLabel.textContent = isDark ? 'Modo claro' : 'Modo oscuro';
  if (savePreference) {
    try {
      localStorage.setItem('forma-theme', isDark ? 'dark' : 'light');
    } catch {}
  }
}

// Sin una elección guardada, el tema sigue al del dispositivo (y cambia con él); el botón fija una preferencia.
const deviceTheme = window.matchMedia('(prefers-color-scheme: dark)');
function savedTheme() {
  try {
    const saved = localStorage.getItem('forma-theme');
    return saved === 'dark' || saved === 'light' ? saved : null;
  } catch {
    return null;
  }
}
setTheme(savedTheme() ? savedTheme() === 'dark' : deviceTheme.matches);
deviceTheme.addEventListener('change', (event) => {
  if (!savedTheme()) setTheme(event.matches);
});
themeButton.addEventListener('click', () => {
  const nextIsDark = document.documentElement.dataset.mode !== 'dark';
  if (document.startViewTransition) document.startViewTransition(() => setTheme(nextIsDark, true));
  else setTheme(nextIsDark, true);
});

const sizeGrid = document.querySelector('#size-grid');
if (sizeGrid) {
  loadCatalog()
    .then((catalog) => {
      sizeGrid.replaceChildren();
      catalog.tallas.forEach((size) => {
        sizeGrid.append(
          el(
            'article',
            { className: 'size-card' + (size.destacada ? ' featured' : '') },
            // La etiqueta va dentro del nombre: en su propia celda se montaba sobre él en anchos medianos.
            el(
              'span',
              { className: 'size-name' },
              size.nombre,
              size.destacada && el('span', { className: 'size-tag' }, 'Recomendada')
            ),
            el('div', { className: 'size-measure' }, size.medida),
            el('p', size.descripcion),
            el('div', { className: 'size-price' }, formatPrice(size.precio)),
            canPaint(size) &&
              el('span', { className: 'size-painted' }, 'Pintada por el taller: +' + formatPrice(size.pintada))
          )
        );
      });
      const shipping = document.querySelector('#shipping-note');
      if (shipping) shipping.textContent = catalog.envio || '';
      buildSizeCompare(catalog.tallas);
    })
    .catch(() => {
      sizeGrid.innerHTML =
        '<p class="size-fallback">No pudimos cargar los precios. <a href="mailto:hola@forma3d.cl">Escríbenos</a> y te los enviamos.</p>';
    });
}

// Comparador de tamaños: las tallas dibujadas a escala junto a una taza y una regla en centímetros.
// La altura de cada figura sale de la medida del catálogo ("8 cm" → 8), así que se actualiza sola.
const MUG_CM = 9;
function buildSizeCompare(sizes) {
  const box = document.querySelector('#size-compare');
  const stage = document.querySelector('#compare-stage');
  if (!box || !stage) return;
  const svgNS = 'http://www.w3.org/2000/svg';
  const items = sizes
    .map((size) => ({ size, cm: parseFloat(String(size.medida).replace(',', '.')) }))
    .filter((item) => item.cm > 0);
  if (!items.length) return;
  const tallest = Math.max(MUG_CM, ...items.map((item) => item.cm));
  const rulerCm = Math.ceil(tallest) + 1;
  stage.style.setProperty('--max-cm', rulerCm);
  stage.replaceChildren();

  const ruler = el('div', { className: 'compare-ruler', 'aria-hidden': 'true' });
  for (let cm = 5; cm < rulerCm; cm += 5) {
    const mark = el('span', String(cm));
    mark.style.setProperty('--at', cm);
    ruler.append(mark);
  }
  stage.append(ruler);

  const makeItem = (cm, label, detail, art, extraClass) => {
    const item = el(
      'div',
      { className: 'compare-item' + (extraClass ? ' ' + extraClass : '') },
      art,
      el('span', { className: 'compare-label' }, el('strong', label), ' ' + detail)
    );
    item.style.setProperty('--h', cm);
    stage.append(item);
  };
  items.forEach(({ size, cm }) => {
    // La silueta es un render real de la figura de muestra, recortado justo a su alto: así la escala en cm es exacta.
    const art = el('img', {
      src: 'assets/images/figure-silhouette.webp',
      width: 191,
      height: 480,
      alt: '',
      className: 'compare-art compare-figure'
    });
    makeItem(cm, size.id, size.medida, art, size.destacada ? 'featured' : '');
  });
  const mug = document.createElementNS(svgNS, 'svg');
  mug.setAttribute('viewBox', '0 0 112 100');
  mug.setAttribute('class', 'compare-art compare-mug');
  mug.setAttribute('aria-hidden', 'true');
  mug.innerHTML =
    '<path d="M84 26h8a16 16 0 0 1 0 32h-9" fill="none" stroke-width="7"/>' +
    '<path d="M4 2h80v76a20 20 0 0 1-20 20H24A20 20 0 0 1 4 78z"/>' +
    '<path class="mug-shine" d="M14 12v58" fill="none" stroke-width="5" stroke-linecap="round"/>';
  makeItem(MUG_CM, 'Taza', MUG_CM + ' cm', mug, 'reference');
  stage.setAttribute('role', 'img');
  stage.setAttribute(
    'aria-label',
    'Comparación a escala: ' +
      items.map(({ size }) => 'talla ' + size.id + ' de ' + size.medida).join(', ') +
      ', junto a una taza de ' +
      MUG_CM +
      ' cm.'
  );

  // En celular se compara una talla a la vez con la taza, para dibujarlas más grandes.
  // Los botones solo se muestran en pantallas chicas; en computador se ven todas juntas.
  const figures = [...stage.querySelectorAll('.compare-item:not(.reference)')];
  const picker = el('div', { className: 'compare-picker', role: 'group', 'aria-label': 'Talla para comparar' });
  const choose = (index) => {
    figures.forEach((figure, i) => figure.classList.toggle('selected', i === index));
    [...picker.children].forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
  };
  items.forEach(({ size }, index) => {
    const button = el('button', { type: 'button', 'aria-label': 'Talla ' + size.id + ', ' + size.medida }, size.id);
    button.addEventListener('click', () => choose(index));
    picker.append(button);
  });
  box.querySelector('.compare-picker')?.remove();
  box.prepend(picker);
  choose(
    Math.max(
      0,
      items.findIndex(({ size }) => size.destacada)
    )
  );
  box.hidden = false;
}

function setMenu(open) {
  nav.classList.toggle('open', open);
  menuButton.setAttribute('aria-expanded', String(open));
  menuButton.setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú');
}
menuButton.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
nav.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => setMenu(false)));
// Escape cierra el menú abierto y devuelve el foco al botón, como cualquier menú desplegable.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !nav.classList.contains('open')) return;
  setMenu(false);
  menuButton.focus();
});

// Figura 3D de muestra en la portada. Si existe assets/models/sample-figure.glb se carga el visor y la figura gira
// sobre la imagen fija (assets/images/figura-muestra.webp); si el modelo o el visor no cargan, queda esa imagen.
const heroModelSlot = document.querySelector('#hero-model');
if (heroModelSlot) {
  // Sin visor o sin modelo (evento error) queda la imagen fija. 'eager': el espacio está oculto hasta que
  // carga, así que con 'lazy' nunca empezaría.
  loadViewer().catch(() => {});
  const viewer = document.createElement('model-viewer');
  viewer.setAttribute('src', 'assets/models/sample-figure.glb');
  viewer.setAttribute('alt', 'Figura 3D de muestra, en blanco como se imprime');
  viewer.setAttribute('loading', 'eager');
  viewer.setAttribute('camera-controls', '');
  viewer.setAttribute('disable-zoom', '');
  viewer.setAttribute('disable-pan', '');
  viewer.setAttribute('touch-action', 'pan-y');
  viewer.setAttribute('interaction-prompt', 'none');
  viewer.setAttribute('shadow-intensity', '1');
  viewer.setAttribute('environment-image', 'neutral');
  viewer.setAttribute('exposure', '0.9');
  viewer.setAttribute('shadow-softness', '0.6');
  viewer.setAttribute('field-of-view', '24deg');
  viewer.setAttribute('camera-orbit', '25deg 78deg auto');
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    viewer.setAttribute('auto-rotate', '');
    viewer.setAttribute('rotation-per-second', '18deg');
  }
  viewer.addEventListener(
    'load',
    () => {
      paintMaterials(viewerMaterials(viewer), true, SAMPLE_WHITE);
      document.querySelector('.hero-visual').classList.add('has-figure');
      const caption = document.querySelector('#hero-caption');
      if (caption)
        caption.innerHTML = 'Figura de muestra hecha con IA,<br>en blanco como llega. Arrástrala para girarla.';
    },
    { once: true }
  );
  heroModelSlot.append(viewer);
}

// Entrada suave de las secciones de la portada al bajar por la página.
// Se revisa al desplazarse: aparece todo lo que ya está en pantalla o quedó más arriba,
// así nada queda oculto si se salta con un enlace del menú. No se activa si se pide reducir el movimiento.
const revealEnabled = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const revealPending = new Set();
let revealQueued = false;
function revealVisible() {
  revealQueued = false;
  const limit = window.innerHeight * 0.92;
  revealPending.forEach((element) => {
    if (element.getBoundingClientRect().top < limit) {
      element.classList.add('visible');
      revealPending.delete(element);
    }
  });
  if (!revealPending.size) window.removeEventListener('scroll', queueReveal);
}
function queueReveal() {
  if (revealQueued) return;
  revealQueued = true;
  window.setTimeout(revealVisible, 60);
}
function revealOnScroll(elements) {
  if (!revealEnabled) return;
  const groups = new Map();
  elements.forEach((element) => {
    // Las tarjetas de una misma fila entran una tras otra.
    const siblings = groups.get(element.parentElement) || 0;
    groups.set(element.parentElement, siblings + 1);
    element.style.setProperty('--reveal-delay', Math.min(siblings, 4) * 80 + 'ms');
    element.classList.add('reveal');
    revealPending.add(element);
  });
  window.addEventListener('scroll', queueReveal, { passive: true });
  queueReveal();
}
if (document.querySelector('.how-section')) {
  revealOnScroll(
    document.querySelectorAll(
      '.how-heading, .how-steps article, #la-foto .section-intro, .tip-grid .offer, #precios .section-intro, .faq-intro, .faq-list details'
    )
  );
  loadCatalog()
    .then(() => revealOnScroll(document.querySelectorAll('.size-card, .size-compare')))
    .catch(() => {});
}

// Botón fijo "Crear mi figura" en celular: se muestra una vez que el botón de la portada quedó atrás
// y se esconde cuando hay otro botón para crear la figura a la vista (precios) o al llegar al pie.
const stickyCta = document.querySelector('#sticky-cta');
if (stickyCta) {
  const stickyQuery = window.matchMedia(PHONE_QUERY);
  const heroCta = document.querySelector('.hero-actions');
  const otherCtas = [document.querySelector('.price-cta'), document.querySelector('.footer')].filter(Boolean);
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
