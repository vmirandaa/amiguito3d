/* global document, Element -- las funciones de waitForFunction corren dentro del navegador */
// Prueba del creador en un navegador de verdad, con el Tripo simulado: avisos y detalles que no dependen de una falla
// del servicio (esos van en creator-recover.test.mjs). Sin Edge ni Chrome se salta. Se corre con: npm test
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
const ordersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-detalles-'));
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
test('creador: avisos y detalles', { timeout: 90_000, skip: !browser && 'no hay Edge ni Chrome' }, async () => {
  fake = await startFakeTripo({ delayMs: 300 });
  const port = await freePort();
  site = await startSite(
    siteEnv(fake, {
      PORT: String(port),
      HOST: '127.0.0.1',
      ORDERS_DIR: ordersDir,
      SMTP_HOST: ' ',
      BANK_NAME: ' ',
      PREVIEW_LIMIT_PER_HOUR: '0',
      PREVIEW_LIMIT_PER_DAY: '0',
      PREVIEW_DAILY_BUDGET: '0'
    })
  );
  const errors = [];
  const url = 'http://127.0.0.1:' + port + '/crear.html';
  const waitText = (page, selector, part) =>
    page.waitForFunction(([s, p]) => document.querySelector(s).textContent.includes(p), [selector, part]);
  const ready = (page) =>
    page.waitForFunction(() => document.querySelector('#model-state').classList.contains('ready'), null, {
      timeout: 30_000
    });
  const open = async () => {
    const page = await (await browser.newContext()).newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    return page;
  };
  const generate = async (page) => {
    await page.setInputFiles('#reference-images', PHOTO);
    await waitText(page, '#generation-state', 'Foto lista');
    await page.click('.wizard-next');
    await page.check('#consent');
    await page.waitForFunction(() => !document.querySelector('#generate-model').disabled);
    await page.click('#generate-model');
  };

  // Escrito por código: el campo puede estar en la otra pestaña o en la otra parte del formulario.
  const rename = (page, name) =>
    page.locator('#pet-name').evaluate((input, value) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, name);

  await Promise.all([
    // Un nombre largo con un espacio de más no avisa nada; y si la última vista previa falla, el aviso deja de mandar a
    // "Probar otra", que ya está apagado.
    (async () => {
      const page = await open();
      await page.goto(url);
      await page.waitForFunction(() => !document.querySelector('#size-options .size-skeleton'));
      await page.fill('#pet-name', 'Princesa  Valentina Rosalinda');
      await page.locator('input[name="base"][value="base-nombre"]').evaluate((input) => input.click());
      await page.setViewportSize({ width: 360, height: 740 });
      await generate(page);
      await ready(page);
      // El teclado y el lector de pantalla siguen en la pestaña que se acaba de habilitar.
      assert.equal(await page.evaluate(() => document.activeElement.id), 'tab-view');
      // En el celular, el nombre de la base se lee entero en la etiqueta sobre la vista previa.
      assert.match(await page.textContent('#model-state'), /Princesa Valentina Rosa/);
      const label = await page.locator('#model-state').boundingBox();
      assert.ok(label.x >= 0 && label.x + label.width <= 360, 'la etiqueta se corta: ' + JSON.stringify(label));
      await page.click('#order-continue');
      assert.match(await page.textContent('#order-summary'), /«Princesa Valentina Rosa»/);
      assert.doesNotMatch(await page.textContent('#order-summary'), /Ojo/);
      await rename(page, 'Luna');
      assert.match(await page.textContent('#order-summary'), /toca «Probar otra»/);
      await page.route(
        '**/api/status/*',
        (route) =>
          route.fulfill({
            contentType: 'application/json',
            body: '{"status":"failed","error":"No salió esta vez.","attempts":3}'
          }),
        { times: 1 }
      );
      await page.click('#preview-again');
      await waitText(page, '#order-status', 'No salió esta vez.');
      assert.match(await page.textContent('#order-summary'), /«Luna», escríbenos antes de reservar/);
    })(),
    // Sin tallas no se puede reservar: el motivo sigue ahí después de la vista previa.
    (async () => {
      const page = await open();
      await page.route('**/data/catalog.json*', (route) => route.abort());
      await page.goto(url);
      await waitText(page, '#order-status', 'No pudimos cargar los tamaños');
      await generate(page);
      await ready(page);
      await waitText(page, '#order-status', 'No pudimos cargar los tamaños');
    })(),
    (async () => {
      const page = await open();
      await page.goto(url);
      await page.waitForFunction(() => !document.querySelector('#size-options .size-skeleton'));
      // "Falta subir una foto" se va solo cuando la foto queda lista.
      await page.click('.wizard-next');
      await waitText(page, '.wizard-hint', 'subir al menos una foto');
      await page.setInputFiles('#reference-images', PHOTO);
      await waitText(page, '#generation-state', 'Foto lista');
      assert.equal(await page.textContent('.wizard-hint'), '');

      // Recarga mientras se crea: la espera se ve, aunque el formulario vuelva a las fotos.
      await page.fill('#pet-name', 'Lnua');
      await page.click('.wizard-next');
      await page.check('input[name="base"][value="base-nombre"]');
      await page.check('#consent');
      await page.route('**/api/status/*', (route) =>
        route.fulfill({ contentType: 'application/json', body: '{"status":"waiting"}' })
      );
      await page.click('#generate-model');
      await page.waitForResponse((response) => response.url().endsWith('/api/generate') && response.ok());
      await page.waitForTimeout(1200); // el borrador se guarda con un pequeño retraso
      await page.reload();
      await page.locator('#generation-progress').waitFor();
      assert.equal(await page.locator('#generation-form').getAttribute('data-wizard-current'), '1');
      await page.unroute('**/api/status/*');
      await ready(page);

      // El primer botón tras recuperar el borrador quita el aviso, y lo que abre queda bajo la cabecera, no tapado.
      assert.equal(await page.locator('#draft-notice').isVisible(), true);
      const jump = page.evaluate(
        () =>
          new Promise((resolve) => {
            const { scrollIntoView } = Element.prototype;
            // La posición de destino se decide en este momento: el aviso ya no debe ocupar lugar.
            Element.prototype.scrollIntoView = function (options) {
              Element.prototype.scrollIntoView = scrollIntoView;
              resolve(document.querySelector('#draft-notice').hidden);
              return scrollIntoView.call(this, options);
            };
          })
      );
      await page.click('#preview-change');
      assert.equal(await jump, true, 'el aviso seguía a la vista al calcular hasta dónde bajar');
      await page.click('#tab-view');

      // "Cambiar opciones" abre las opciones, también después de recargar.
      await page.click('#preview-change');
      await page.check('input[name="style"][value="animado"]');
      await page.click('#tab-view');
      await page.click('#preview-again');
      await waitText(page, '#preview-left', '1 vista previa más');
      await ready(page);
      // El texto de la imagen acompaña a la miniatura elegida.
      const alt = () => page.getAttribute('#preview-image', 'alt');
      assert.match(await alt(), /Animado/);
      await page.locator('.preview-choice').first().click();
      await waitText(page, '#model-state', 'Realista');
      assert.match(await alt(), /Realista/);

      // Corrige el nombre después de la vista previa: el resumen avisa que la base lleva el anterior, también si ya
      // estaba a la vista. Cambiar solo mayúsculas no avisa.
      await page.click('#order-continue');
      assert.doesNotMatch(await page.textContent('#order-summary'), /Ojo/);
      await rename(page, 'Luna');
      assert.match(
        await page.textContent('#order-summary'),
        /La base dice «Lnua»\. Para que diga «Luna», toca «Probar otra»/
      );
      await rename(page, 'LNUA');
      assert.doesNotMatch(await page.textContent('#order-summary'), /Ojo/);
      await rename(page, 'Luna');
      await page.click('#preview-again');
      await waitText(page, '#preview-left', 'Usaste las 3');
      await page.waitForFunction(() => !document.querySelector('#order-summary').textContent.includes('Ojo'));
      await rename(page, 'Lunita');
      assert.match(await page.textContent('#order-summary'), /Para que diga «Lunita», escríbenos antes de reservar/);

      // Un pago de Webpay que no se completa: Mi pedido vuelve a la reserva anterior, también si antes de anularlo dejó
      // uno a medias y siguió en otra pestaña. Pagado, queda el nuevo.
      const tab = page;
      const last = () => page.evaluate(() => JSON.parse(localStorage.getItem('amiguito-mi-pedido'))?.code);
      const reserve = async (code, back, page = tab) => {
        await page.route(
          '**/api/order',
          (route) =>
            route.fulfill({
              contentType: 'application/json',
              body: JSON.stringify({ code, payUrl: url + (back ? '?pago=' + back + '&codigo=' + code : '?') })
            }),
          { times: 1 }
        );
        if (await page.locator('#order-continue').isVisible()) await page.click('#order-continue');
        const home = page.waitForEvent('load');
        await page.click('#order-submit');
        await home;
        await page.waitForFunction(() => !document.querySelector('#size-options .size-skeleton'));
        if (back === 'ok') return;
        await ready(page);
        await page.click('#tab-view');
      };
      await page.fill('#order-name', 'Ana');
      await page.fill('#order-email', 'ana@example.test');
      await page.fill('#order-phone', '9 1234 5678');
      await page.selectOption('#order-region', 'Valparaíso');
      await page.selectOption('#order-commune', 'Viña del Mar');
      await page.fill('#order-address', 'Calle Falsa 123');
      await page.evaluate(() =>
        localStorage.setItem('amiguito-mi-pedido', '{"code":"F-0000AAAA","email":"ana@example.test"}')
      );
      await reserve('F-0000BBBB', 'fallido');
      assert.equal(await last(), 'F-0000AAAA');
      await reserve('F-0000CCCC', '');
      assert.equal(await last(), 'F-0000CCCC', 'mientras no se sabe, queda el del pago');
      const other = await page.context().newPage();
      await other.goto(url);
      await ready(other);
      await other.click('#tab-view');
      await reserve('F-0000DDDD', 'fallido', other);
      assert.equal(await last(), 'F-0000AAAA');
      await reserve('F-0000EEEE', 'ok');
      assert.equal(await last(), 'F-0000EEEE');
    })()
  ]);
  assert.deepEqual(errors, []);
});
