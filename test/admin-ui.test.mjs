/* global document -- las funciones de waitForFunction corren dentro del navegador */
// Prueba del panel en un navegador de verdad (Edge o Chrome ya instalados, sin ventana), con el servidor real y
// tres reservas de ejemplo: ingreso, filtros, búsqueda, estados, lo escrito sin guardar, notas, envío y salir.
// Si el equipo no tiene Edge ni Chrome, la prueba se salta (lo dice al correr). Se corre con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { freePort } from '../tools/ports.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ordersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-panel-'));
const ADMIN = { user: 'admin-prueba', password: 'clave-prueba-' + Date.now() };
const [ANA, BERTA, CARLOS] = ['F-0000A001', 'F-0000B002', 'F-0000C003'];

function seedOrder(code, name, email, petName) {
  return {
    code,
    createdAt: new Date().toISOString(),
    size: 'M',
    measure: '10 cm',
    finish: 'blanco',
    basePrice: 22990,
    paintPrice: 0,
    format: 'figura',
    style: 'realista',
    base: 'sin-base',
    baseName: '',
    extraPrice: 0,
    extrasText: '',
    quantity: 1,
    unitPrice: 22990,
    price: 22990,
    name,
    email,
    petName,
    species: 'perro',
    petNotes: '',
    notes: '',
    photos: [],
    provider: 'tripo',
    providerTask: 'prueba-panel'
  };
}
fs.writeFileSync(
  path.join(ordersDir, 'pedidos.jsonl'),
  [
    seedOrder(ANA, 'Ana Pérez', 'ana@example.test', 'Toby'),
    seedOrder(BERTA, 'Berta Soto', 'berta@example.test', 'Luna'),
    // Carlos paga por transferencia: su tarjeta dice qué buscar en la cuenta hasta que se marca pagada.
    { ...seedOrder(CARLOS, 'Carlos Ruiz', 'carlos@example.test', 'Max'), payment: 'transfer' }
  ]
    .map((order) => JSON.stringify(order) + '\n')
    .join('')
);
// Un mensaje de contacto con la fecha dañada: no debe mostrarse como 1970.
fs.writeFileSync(
  path.join(ordersDir, 'contacto.jsonl'),
  JSON.stringify({ at: null, name: 'Dora Díaz', email: 'dora@example.test', message: 'Hola' }) + '\n'
);

// Edge viene con Windows; si no está, Chrome. Sin ninguno, la prueba se salta.
async function launchBrowser() {
  for (const channel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel });
    } catch {
      /* se prueba el siguiente */
    }
  }
  return null;
}

let browser;
let site;
after(async () => {
  await browser?.close();
  if (site && site.exitCode === null && site.signalCode === null) {
    const exited = new Promise((resolve) => site.once('exit', resolve));
    site.kill();
    await exited;
  }
  fs.rmSync(ordersDir, { recursive: true, force: true });
});

browser = await launchBrowser();
test('panel en el navegador', { timeout: 60_000, skip: !browser && 'no hay Edge ni Chrome' }, async () => {
  const port = await freePort();
  // Un espacio deja vacía la variable y evita que .env la llene. Sin Tripo: el panel no lo usa.
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    ORDERS_DIR: ordersDir,
    ADMIN_USER: ADMIN.user,
    ADMIN_PASSWORD: ADMIN.password,
    TRIPO_API_KEY: ' ',
    SMTP_HOST: ' ',
    SMTP_USER: ' ',
    TRUST_PROXY: ' ',
    COOKIE_SECURE: ' '
  };
  site = spawn(process.execPath, ['server.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  site.stdout.on('data', (chunk) => (log += chunk));
  site.stderr.on('data', (chunk) => (log += chunk));
  for (let i = 0; i < 50 && !log.includes('AMIGUITO 3D disponible'); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.match(log, /AMIGUITO 3D disponible/, 'el servidor no arrancó:\n' + log);

  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  // Lo que el panel guarda, para comprobar cuántas veces y qué.
  const saves = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/admin\/orders\//.test(request.url()))
      saves.push(request.url().split('/orders/')[1] + ' ' + request.postData());
  });
  const status = (code) => page.getByLabel('Estado de la reserva ' + code);
  const note = (code) => page.getByLabel('Nota interna de la reserva ' + code);
  const visibleCards = () => page.locator('#admin-orders .order-card:visible');
  const filter = (state) => page.locator('#admin-filter').selectOption(state);
  const savedOrders = async () =>
    (await page.evaluate(() => fetch('/api/admin/orders').then((response) => response.json()))).orders;
  const answerConfirm = (accept) => page.once('dialog', (dialog) => (accept ? dialog.accept() : dialog.dismiss()));

  // Ingreso.
  await page.goto('http://127.0.0.1:' + port + '/admin.html');
  await page.locator('#admin-user').fill(ADMIN.user);
  await page.locator('#admin-password').fill(ADMIN.password);
  await page.locator('#admin-password').press('Enter');
  await visibleCards().first().waitFor();
  assert.equal(await visibleCards().count(), 3);
  const carlosCard = page.locator('#admin-orders .order-card').filter({ hasText: CARLOS });
  assert.match(await carlosCard.textContent(), /Transferencia por comprobar: busca \$22\.990 con el código F-0000C003/);

  // Una nota escrita sin guardar sobrevive a filtros, búsqueda y cambios de estado de otra reserva.
  await note(ANA).fill('Llamar el lunes');
  answerConfirm(true);
  await status(BERTA).selectOption('fabricacion');
  await page.waitForFunction(() =>
    document.querySelector('#board-message').textContent.includes('como en fabricación')
  );
  await filter('fabricacion');
  assert.equal(await visibleCards().count(), 1);
  assert.match(await page.locator('#admin-count').textContent(), /Mostrando 1 de 3 reservas/);
  assert.equal(await page.locator('#admin-filter option:checked').textContent(), 'En fabricación (1)');
  await filter('todas');
  await page.locator('#admin-search').fill('berta');
  assert.equal(await visibleCards().count(), 1);
  await page.locator('#admin-search').fill('nadie-se-llama-asi');
  assert.equal(await visibleCards().count(), 0);
  assert.match(await page.locator('.admin-empty').first().textContent(), /No hay reservas que coincidan/);
  assert.equal(await page.locator('#admin-csv').isDisabled(), true);
  await page.locator('#admin-search').fill('');
  assert.equal(await visibleCards().count(), 3);
  assert.equal(await note(ANA).inputValue(), 'Llamar el lunes');

  // "Actualizar" vuelve a pedir las reservas y la nota sin guardar sigue ahí.
  await page.locator('#admin-refresh').click();
  await page.waitForFunction(() => !document.querySelector('#board-message').textContent.includes('Cargando'));
  assert.equal(await note(ANA).inputValue(), 'Llamar el lunes');

  // Pasar a "Pagada" pide confirmación: si se cancela, el estado vuelve atrás y no se guarda nada.
  const before = saves.length;
  answerConfirm(false);
  await status(CARLOS).selectOption('pagada');
  assert.equal(await status(CARLOS).inputValue(), 'nueva');
  assert.equal(saves.length, before);
  answerConfirm(true);
  await status(CARLOS).selectOption('pagada');
  await page.locator('#carrier-' + CARLOS).waitFor();
  assert.match(await carlosCard.textContent(), /Pagada por transferencia/);

  // Con el envío escrito sin guardar, pasar a "Enviada" lo guarda primero.
  await page.locator('#carrier-' + CARLOS).fill('Starken');
  await page.locator('#shipping-number-' + CARLOS).fill('123456789');
  answerConfirm(true);
  await status(CARLOS).selectOption('enviada');
  await page.waitForFunction(() => document.querySelector('#board-message').textContent.includes('como enviada'));
  const carlos = (await savedOrders()).find((order) => order.code === CARLOS);
  assert.equal(carlos.status, 'enviada');
  assert.deepEqual(carlos.shipping, { carrier: 'Starken', number: '123456789' });

  // Con el teclado, las flechas no guardan; Enter guarda una sola vez el estado elegido.
  const beforeKeys = saves.length;
  await status(ANA).focus();
  // Nueva → Pagada (una flecha).
  await page.keyboard.press('ArrowDown');
  assert.equal(saves.length, beforeKeys, 'las flechas no deben guardar');
  assert.equal(await status(ANA).inputValue(), 'pagada');
  answerConfirm(true);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#board-message').textContent.includes('como pagada'));
  assert.deepEqual(saves.slice(beforeKeys), [ANA + '/status {"status":"pagada"}']);

  // Guardar la nota y recargar: queda guardada.
  await page.getByLabel('Guardar la nota de la reserva ' + ANA).click();
  await page.waitForFunction(() => document.querySelector('#board-message').textContent.includes('Nota'));
  await page.reload();
  await visibleCards().first().waitFor();
  assert.equal(await note(ANA).inputValue(), 'Llamar el lunes');

  // Mensajes de contacto: el de fecha dañada aparece sin fecha (no 1970).
  await page.locator('#admin-messages').click();
  // Recargar (F5) deja el panel en los mensajes.
  await page.reload();
  await page.locator('#admin-contacts .contact-card').first().waitFor();
  assert.equal(await page.locator('#admin-orders').isHidden(), true);
  const contacts = await page.locator('#admin-contacts').textContent();
  assert.match(contacts, /Dora Díaz/);
  assert.doesNotMatch(contacts, /19(69|70)/); // la fecha cero, según la zona horaria
  // Marcarlo como respondido cambia su etiqueta (que se guarde lo prueba contact.test.mjs).
  const dora = page.locator('#admin-contacts .contact-card').filter({ hasText: 'Dora Díaz' });
  assert.match(await dora.locator('.contact-tag').textContent(), /Nuevo/);
  await dora.getByRole('button', { name: 'Marcar como respondido' }).click();
  await dora.getByRole('button', { name: 'Marcar como nuevo' }).waitFor();
  assert.match(await dora.locator('.contact-tag').textContent(), /Respondido/);
  // "Mostrar: Nuevos" lo oculta; la búsqueda encuentra por el texto del mensaje.
  await page.locator('#contact-filter').selectOption('nuevos');
  assert.equal(await dora.count(), 0);
  await page.locator('#contact-filter').selectOption('todos');
  await page.locator('#contact-search').fill('dora');
  assert.equal(await page.locator('#admin-contacts .contact-card').count(), 1);
  await page.locator('#contact-search').fill('');
  // "Atrás" del navegador vuelve a las reservas, sin salir del panel.
  await page.goBack();
  await page.locator('#admin-orders').waitFor();
  assert.equal(await page.locator('#admin-contacts').isHidden(), true);
  assert.match(page.url(), /admin\.html$/);

  // El CSV se descarga con el nombre de la marca.
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#admin-csv').click()]);
  assert.match(download.suggestedFilename(), /^reservas-amiguito3d-\d{4}-\d{2}-\d{2}\.csv$/);

  // Salir vuelve al ingreso.
  await page.locator('#admin-logout').click();
  await page.locator('#admin-form').waitFor();
  assert.equal(await page.locator('#admin-board').isHidden(), true);
  assert.deepEqual(pageErrors, [], 'errores en la página');
});
