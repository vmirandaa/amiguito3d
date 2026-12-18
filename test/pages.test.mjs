// El menú y el pie están copiados en cada página: esta prueba avisa si al cambiarlos se olvidó alguna.
// Se corre con: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CONTACT_EMAIL, CONTACT_MAILTO } from '../js/rules.js';

const read = (page) => fs.readFileSync(new URL('../' + page, import.meta.url), 'utf8');
const PAGES = ['index.html', 'crear.html', 'seguimiento.html', 'terminos.html', 'privacidad.html', '404.html'];

// Los enlaces de un <nav> como [destino, texto]. "index.html#x" se lee como "#x": la portada enlaza a sus secciones
// sin el nombre del archivo y las demás páginas con él.
function links(html, navClass, page) {
  const nav = html.match(new RegExp('<nav class="' + navClass + '"[\\s\\S]*?</nav>'))?.[0];
  assert.ok(nav, page + ': falta <nav class="' + navClass + '">');
  // El enlace al correo lo completa js/main.js: se compara como queda en la página.
  const filled = nav.replaceAll(
    '<a data-contact-email></a>',
    '<a href="' + CONTACT_MAILTO + '">' + CONTACT_EMAIL + '</a>'
  );
  return [...filled.matchAll(/<a href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map(([, href, text]) => [
    href.replace(/^index\.html(?=#)/, ''),
    text
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  ]);
}
const piece = (html, pattern) => html.match(pattern)?.[0];

// El menú de arriba completo. Cada página quita el enlace a sí misma; el botón final lleva a crear tu amiguito,
// salvo en el creador, donde vuelve al inicio. Términos y Privacidad son formales: dicen "figura" y no "amiguito".
const LEGAL = ['terminos.html', 'privacidad.html'];
const formal = (page, text) => (LEGAL.includes(page) ? text.replace('mi amiguito', 'mi figura') : text);
const MENU = [
  ['#como-funciona', 'Cómo funciona'],
  ['#precios', 'Tallas'],
  ['#galeria', 'Galería'],
  ['#contacto', 'Preguntas'],
  ['seguimiento.html', 'Mi pedido']
];
test('el menú de arriba es el mismo en todas las páginas', () => {
  for (const page of PAGES) {
    const expected = [
      ...MENU.filter(([href]) => href !== page),
      page === 'crear.html' ? ['index.html', 'Volver al inicio'] : ['crear.html', formal(page, 'Crear mi amiguito')]
    ];
    assert.deepEqual(links(read(page), 'nav', page), expected, page);
  }
});

// El pie completo. Cada página quita el enlace a sí misma; en la portada "Volver arriba" va a #inicio.
// La 404 tiene uno corto propio.
const FOOTER = [
  ['index.html', 'Inicio'],
  ['crear.html', 'Crear mi amiguito'],
  ['seguimiento.html', 'Mi pedido'],
  ['terminos.html', 'Términos'],
  ['privacidad.html', 'Privacidad'],
  [CONTACT_MAILTO, CONTACT_EMAIL],
  ['https://www.instagram.com/amiguito3d/', 'Instagram @amiguito3d'],
  ['#top', 'Volver arriba']
];
const FOOTER_404 = [
  ['index.html', 'Ir al inicio'],
  ['terminos.html', 'Términos'],
  ['privacidad.html', 'Privacidad'],
  [CONTACT_MAILTO, CONTACT_EMAIL],
  ['https://www.instagram.com/amiguito3d/', 'Instagram @amiguito3d']
];
test('el pie es el mismo en todas las páginas', () => {
  for (const page of PAGES) {
    const expected =
      page === '404.html'
        ? FOOTER_404
        : FOOTER.filter(([href]) => href !== page).map(([href, text]) =>
            page === 'index.html' && href === '#top' ? ['#inicio', text] : [href, formal(page, text)]
          );
    assert.deepEqual(links(read(page), 'footer-links', page), expected, page);
  }
});

test('los botones del menú, la frase del pie y el aviso legal son iguales en todas las páginas', () => {
  const parts = {
    'botón Menú': /<button class="menu-toggle"[\s\S]*?<\/button>/,
    'botón de modo oscuro': /<button class="theme-toggle" id="theme-toggle"[\s\S]*?<\/button>/,
    'frase del pie': /<p class="footer-line">[\s\S]*?<\/p>/,
    'aviso legal': /<small>© [\s\S]*?<\/small>/
  };
  for (const [name, pattern] of Object.entries(parts)) {
    // El panel (admin.html) no tiene pie, pero sí los botones del menú.
    // El aviso legal de Términos y Privacidad dice "figuras" (son formales): se compara entre las demás.
    const pages = name.startsWith('botón')
      ? [...PAGES, 'admin.html']
      : name === 'aviso legal'
        ? PAGES.filter((page) => !LEGAL.includes(page))
        : PAGES;
    const first = piece(read(pages[0]), pattern);
    assert.ok(first, pages[0] + ': falta ' + name);
    for (const page of pages.slice(1))
      assert.equal(piece(read(page), pattern), first, page + ': ' + name + ' distinto');
  }
});
