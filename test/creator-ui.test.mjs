/* global document -- las funciones de waitForFunction corren dentro del navegador */
// Prueba del creador en un navegador de verdad (Edge o Chrome ya instalados, sin ventana), con el servidor real y el
// Tripo simulado: subir una foto, generar la vista previa, recargar y recuperar el borrador, elegir talla y
// terminación, reservar y comprobar lo que guardó el servidor. Sin Edge ni Chrome se salta. Se corre con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeTripo, siteEnv } from '../tools/fake-tripo.mjs';
import { freePort } from '../tools/ports.mjs';
import { startSite, launchBrowser } from '../tools/sitio-prueba.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ordersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-creador-'));
const PHOTO = path.join(root, 'assets', 'images', 'corgi-photo.jpg');

let browser;
let site;
let fake;
after(async () => {
  await browser?.close();
  await site?.stop();
  if (fake?.server.listening) await fake.close();
  fs.rmSync(ordersDir, { recursive: true, force: true });
});

browser = await launchBrowser();
test('creador en el navegador', { timeout: 120_000, skip: !browser && 'no hay Edge ni Chrome' }, async () => {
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
  site = await startSite(env);

  // Con su propio contexto, para abrir otra pestaña con el mismo almacenamiento (paso 5).
  const context = await browser.newContext();
  const page = await context.newPage();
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

  // 2b. El servidor se reinicia (como al actualizar el sitio) y olvida las vistas previas. "Probar otra" y
  // "Reservar" (paso 4) llevan a crear una nueva con las mismas fotos, sin recargar ni quedar pegado.
  const restart = async () => {
    await site.stop();
    site = await startSite(env);
  };
  const createAgain = async (style) => {
    await page.waitForFunction(() =>
      /ya no está disponible/.test(document.querySelector('#generation-state').textContent)
    );
    assert.ok(await page.locator('#panel-prepare').isVisible());
    assert.equal(await page.evaluate(() => document.activeElement.id), 'generation-state', 'el aviso queda a la vista');
    assert.ok(await page.locator('#tab-view').isDisabled());
    // Al recargar, el formulario vuelve a su primera parte y el permiso se acepta de nuevo.
    if (await page.locator('.wizard-next').isVisible()) {
      await page.click('.wizard-next');
      await page.check('#consent', { force: true });
    }
    await page.waitForFunction(() => !document.querySelector('#generate-model').disabled);
    await page.check('input[name="style"][value="' + style + '"]', { force: true });
    await page.click('#generate-model');
    await modelReady();
    assert.match(await page.textContent('#preview-left'), /2 vistas previas más/);
  };
  await restart();
  await page.click('#preview-again');
  await createAgain('realista');
  // Mirar otras opciones sin pedir la imagen no cambia el total: se cobra lo de la vista previa.
  const looking = await page.textContent('#order-total');
  await page.click('#preview-change');
  await page.check('input[name="format"][value="anfora"]', { force: true });
  await page.click('#tab-view');
  assert.equal(await page.textContent('#order-total'), looking);
  await page.click('#tab-prepare');
  await page.check('input[name="format"][value="figura"]', { force: true });
  await page.click('#tab-view');

  // 3. Reserva sin nombre: el campo queda marcado y no se envía nada.
  await page.check('input[name="size"][value="L"]', { force: true });
  await page.check('input[name="finish"][value="pintada"]', { force: true });
  // Primera parte del pedido: la figura y su total; al continuar, los datos.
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
  // Otro reinicio justo antes de reservar: se crea otra vista previa y los datos escritos siguen ahí.
  await restart();
  await page.click('#order-submit');
  await createAgain('animado');
  assert.equal(await page.inputValue('#order-address'), 'Calle Falsa 123');
  // El resumen, que ya estaba a la vista, muestra lo de la imagen nueva: es lo que se cobra.
  assert.match(await page.textContent('#order-summary'), /Animado/);
  const shownTotal = await page.textContent('#order-summary-list dd:last-child');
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

  // Sin forma de pago configurada, el 3D espera a que el taller confirme el pago: la página no queda esperándolo.
  assert.match(await page.textContent('#order-status'), /Cuando lo confirmemos, armamos su amiguito en 3D/);
  assert.equal(await page.locator('.model-note').count(), 0);

  // 5. Después de reservar el borrador se borra: en otra pestaña el creador parte vacío.
  const other = await context.newPage();
  await other.goto(base + '/crear.html');
  await other.waitForFunction(() => !document.querySelector('#size-options .size-skeleton'));
  await other.waitForTimeout(500);
  assert.ok(await other.locator('#draft-notice').isHidden(), 'el borrador debería haberse borrado');
  assert.equal(await other.inputValue('#pet-name'), '');
  await other.close();

  // 6. Otro amiguito sin recargar: la vista previa nueva reemplaza a la de la reserva.
  // El permiso no queda en el borrador (se recargó en el paso 2): se acepta antes de la foto, y así "Ver cómo
  // quedaría" se habilita recién cuando la foto termina de prepararse.
  await page.evaluate(() => {
    const consent = document.querySelector('#consent');
    consent.checked = true;
    consent.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // Con las mismas fotos y el servidor recién reiniciado: el código de la reserva no se borra de la pantalla.
  await restart();
  await page.evaluate(() => document.querySelector('#generate-model').click());
  await page.waitForFunction(() =>
    /ya no está disponible/.test(document.querySelector('#generation-state').textContent)
  );
  assert.equal((await page.textContent('#order-status .order-code')).trim(), code);
  assert.ok(await page.locator('#tab-view').isEnabled());
  await page.setInputFiles('#reference-images', {
    name: 'otra-foto.jpg',
    mimeType: 'image/jpeg',
    buffer: fs.readFileSync(PHOTO)
  });
  await page.waitForFunction(() => !document.querySelector('#generate-model').disabled);
  await page.evaluate(() => document.querySelector('#generate-model').click());
  await page.waitForFunction(() => document.querySelector('#figure-title').textContent === 'Tu amiguito 2D', null, {
    timeout: 30_000
  });
  assert.deepEqual(
    await page.evaluate(() => ({
      visor: document.querySelector('#model-viewer').hidden,
      pista: document.querySelector('#viewer-hint').hidden,
      imagen: document.querySelector('#preview-image').hidden,
      avisos: document.querySelectorAll('.model-note').length
    })),
    { visor: true, pista: true, imagen: false, avisos: 0 }
  );

  assert.deepEqual(pageErrors, []);
});
