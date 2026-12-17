/* global document -- las funciones de waitForFunction corren dentro del navegador */
// Prueba del creador en un navegador de verdad (Edge o Chrome ya instalados, sin ventana), con el servidor real y el
// Tripo simulado: subir una foto, generar la vista previa, recargar y recuperar el borrador, elegir talla y
// terminación, reservar y comprobar lo que guardó el servidor. Sin Edge ni Chrome se salta. Se corre con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startFakeTripo, siteEnv } from '../tools/fake-tripo.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ordersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-creador-'));
const PHOTO = path.join(root, 'assets', 'images', 'corgi-photo.jpg');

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
function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

let browser;
let site;
let fake;
after(async () => {
  await browser?.close();
  if (site && site.exitCode === null && site.signalCode === null) {
    const exited = new Promise((resolve) => site.once('exit', resolve));
    site.kill();
    await exited;
  }
  if (fake?.server.listening) await fake.close();
  fs.rmSync(ordersDir, { recursive: true, force: true });
});

browser = await launchBrowser();
test('creador en el navegador', { timeout: 90_000, skip: !browser && 'no hay Edge ni Chrome' }, async () => {
  fake = await startFakeTripo({ delayMs: 600 });
  const port = await freePort();
  // Un espacio deja vacía la variable y evita que .env la llene.
  const env = siteEnv(fake, {
    PORT: String(port),
    HOST: '127.0.0.1',
    ORDERS_DIR: ordersDir,
    SMTP_HOST: ' ',
    SMTP_USER: ' ',
    TRUST_PROXY: ' ',
    COOKIE_SECURE: ' ',
    PREVIEW_LIMIT_PER_HOUR: '0',
    PREVIEW_LIMIT_PER_DAY: '0',
    PREVIEW_DAILY_BUDGET: '0',
    // Sin datos bancarios: la reserva sin pago en línea, como antes (el .env local puede tenerlos).
    BANK_NAME: ' '
  });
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
  const base = 'http://127.0.0.1:' + port;
  const modelReady = () =>
    page.waitForFunction(() => document.querySelector('#model-state')?.classList.contains('ready'), null, {
      timeout: 30_000
    });

  // 1. Foto, estilo y base con nombre, y permiso: se habilita "Ver cómo quedaría" y la vista previa queda lista.
  await page.goto(base + '/crear.html');
  await page.waitForFunction(() => !document.querySelector('#size-options .size-skeleton'));
  assert.ok(await page.locator('#generate-model').isDisabled(), 'sin foto no debería poder generar');
  await page.setInputFiles('#reference-images', PHOTO);
  // En dos partes, también en computador: las fotos con su nombre, y cómo la quiere.
  await page.click('.wizard-next');
  await page.check('input[name="style"][value="animado"]', { force: true });
  // La base con nombre usa el nombre de la mascota: sin él, aparece aquí mismo una caja para escribirlo.
  await page.check('input[name="base"][value="base-nombre"]', { force: true });
  await page.waitForFunction(() => document.activeElement?.id === 'base-name');
  await page.fill('#base-name', 'Toby');
  assert.equal(await page.inputValue('#pet-name'), 'Toby', 'es el mismo nombre de la primera parte');
  await page.check('#consent', { force: true });
  await page.waitForFunction(() => !document.querySelector('#generate-model').disabled);
  await page.click('#generate-model');
  await modelReady();
  assert.match(await page.textContent('#model-state'), /Animado.*«Toby»/);
  assert.match(await page.textContent('#preview-left'), /2 vistas previas más/);
  // Otra de la misma figura: cuenta para el máximo de 3.
  await page.click('#preview-again');
  await page.waitForFunction(() => /1 vista previa más/.test(document.querySelector('#preview-left').textContent));

  // 2. Recargar: el borrador recupera el nombre y abre la misma vista previa.
  await page.waitForTimeout(1500); // el borrador se guarda con un pequeño retraso
  await page.reload();
  await page.waitForTimeout(1200); // al recargar, la página baja con una animación hasta donde estaba
  await page.waitForFunction(() => !document.querySelector('#draft-notice').hidden);
  assert.match(await page.textContent('#draft-text'), /Recuperamos lo que habías avanzado/);
  assert.equal(await page.inputValue('#pet-name'), 'Toby');
  await modelReady();

  // 3. Reserva sin nombre: el campo queda marcado y no se envía nada.
  await page.check('input[name="size"][value="L"]', { force: true });
  await page.check('input[name="finish"][value="pintada"]', { force: true });
  // Primera parte del pedido: la figura y su total; al continuar, los datos.
  const shownTotal = await page.textContent('#order-total');
  await page.waitForFunction(() => !document.querySelector('#order-continue').disabled);
  await page.click('#order-continue');
  assert.match(await page.textContent('#order-summary'), /12 cm \(Talla L\).*Pintado por el taller/);
  await page.click('#order-submit');
  assert.equal(await page.getAttribute('#order-name', 'aria-invalid'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'order-name');

  // 4. Reserva completa, con la dirección: el código aparece y el servidor guarda el precio que mostró la página.
  await page.fill('#order-name', '  Ana Prueba  ');
  await page.fill('#order-email', 'ana@example.test');
  await page.click('#order-submit');
  // Sin teléfono no se envía: el foco va a él. Con el teléfono, falta la región.
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'order-phone');
  await page.fill('#order-phone', '+56 9 1234 5678');
  await page.click('#order-submit');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'order-region');
  await page.selectOption('#order-region', 'Valparaíso');
  await page.selectOption('#order-commune', 'Viña del Mar');
  await page.fill('#order-address', 'Calle Falsa 123');
  await page.click('#order-submit');
  await page.waitForSelector('#order-status .order-code', { timeout: 15_000 });
  const code = (await page.textContent('#order-status .order-code')).trim();
  const saved = fs
    .readFileSync(path.join(ordersDir, 'pedidos.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(saved.length, 1);
  const [order] = saved;
  assert.equal(order.code, code);
  assert.equal(order.name, 'Ana Prueba');
  assert.equal(order.petName, 'Toby');
  assert.equal(order.size, 'L');
  assert.equal(order.finish, 'pintada');
  assert.equal(order.style, 'animado');
  assert.deepEqual(
    [order.phone, order.region, order.commune, order.address],
    ['+56 9 1234 5678', 'Valparaíso', 'Viña del Mar', 'Calle Falsa 123']
  );
  assert.equal(order.baseName, 'Toby');
  assert.equal(order.price, 31990 + 18990 + 4990 + 5990);
  assert.match(shownTotal.replace(/\D/g, ''), new RegExp(String(order.price)));

  // El 3D se genera desde la imagen elegida y aparece en la misma página (se consulta cada 10 s).
  await page.waitForFunction(() => document.querySelector('#model-state').textContent === 'Su amiguito en 3D', null, {
    timeout: 40_000
  });

  // 5. Después de reservar el borrador se borra: al volver, el creador parte vacío.
  await page.reload();
  await page.waitForTimeout(1200); // al recargar, la página baja con una animación hasta donde estaba
  await page.waitForFunction(() => !document.querySelector('#size-options .size-skeleton'));
  await page.waitForTimeout(500);
  assert.ok(await page.locator('#draft-notice').isHidden(), 'el borrador debería haberse borrado');
  assert.equal(await page.inputValue('#pet-name'), '');

  assert.deepEqual(pageErrors, []);
});
