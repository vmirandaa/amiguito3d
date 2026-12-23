/* global document, window -- las funciones de waitForFunction y evaluate corren dentro del navegador */
// Cortes de red, recargas y errores en el creador, en un navegador de verdad: una vista previa ya pagada no se pierde y
// el aviso dice lo que pasó. Con el servidor real y el Tripo simulado. Sin Edge ni Chrome se salta. Se corre con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFakeTripo, siteEnv } from '../tools/fake-tripo.mjs';
import { freePort } from '../tools/ports.mjs';
import { startSite, launchBrowser } from '../tools/sitio-prueba.mjs';

const ordersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-recuperar-'));
const PHOTO = 'assets/images/corgi-photo.jpg';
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
test(
  'creador: recuperarse de cortes y errores',
  { timeout: 90_000, skip: !browser && 'no hay Edge ni Chrome' },
  async () => {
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
    const text = (page, selector) => page.textContent(selector);
    const waitText = (page, selector, part) =>
      page.waitForFunction(([s, p]) => document.querySelector(s).textContent.includes(p), [selector, part]);
    const saved = (page) => page.waitForTimeout(1200); // el borrador se guarda con un pequeño retraso
    // Abre el creador con una foto y todo aceptado; `calls` anota lo que se le pide al servidor.
    const visit = async (photo = PHOTO, fast = true) => {
      const page = await (await browser.newContext()).newPage();
      page.calls = [];
      page.on('pageerror', (error) => errors.push(error.message));
      // Sin los 403: el pase recién pedido no sirve en los primeros 4 segundos y el sitio reintenta solo.
      page.on('response', (response) => {
        const [, call] = response.url().match(/\/api\/(generate|again)/) || [];
        if (call && response.status() !== 403) page.calls.push(call);
      });
      // Las consultas del avance, diez veces más seguidas (rendirse tras seis cortes toma 48 segundos). La espera de
      // 4,5 segundos por un pase nuevo no se toca: esa la mide el servidor.
      if (fast)
        await page.addInitScript(() => {
          const { setTimeout } = window;
          window.setTimeout = (work, ms, ...rest) =>
            setTimeout(work, ms >= 3000 && ms !== 4500 ? ms / 10 : ms, ...rest);
        });
      await page.goto('http://127.0.0.1:' + port + '/crear.html');
      await page.waitForFunction(() => !document.querySelector('#size-options .size-skeleton'));
      await page.setInputFiles('#reference-images', photo);
      await accept(page);
      return page;
    };
    const newPhoto = (name) => ({ name, mimeType: 'image/jpeg', buffer: fs.readFileSync(PHOTO) });
    const accept = async (page) => {
      // Sin clic: con varias pestañas a la vez, la página todavía se acomoda por la foto y el clic caía al lado.
      await page.locator('#consent').evaluate((consent) => {
        consent.checked = true;
        consent.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await page.waitForFunction(() => !document.querySelector('#generate-model').disabled);
      await page.click('.wizard-next'); // al final: con la foto a medio preparar no avanza
    };
    // Escribe en un campo aunque su pestaña esté oculta.
    const type = (page, selector, value) =>
      page.locator(selector).evaluate((input, typed) => {
        input.value = typed;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
    const fillData = async (page) => {
      await page.fill('#order-name', 'Ana');
      await page.fill('#order-email', 'ana@example.test');
      await page.fill('#order-phone', '+56 9 1234 5678');
      await page.selectOption('#order-region', 'Valparaíso');
      await page.selectOption('#order-commune', 'Viña del Mar');
      await page.fill('#order-address', 'Calle Falsa 123');
    };
    const ready = (page) =>
      page.waitForFunction(() => document.querySelector('#model-state').classList.contains('ready'), null, {
        timeout: 30_000
      });

    await Promise.all([
      // Cambia la foto, recarga y la primera consulta se corta: la vista previa no se pierde, y con la foto nueva se crea
      // otra figura (no "otra" de la mascota anterior).
      (async () => {
        const page = await visit();
        await page.click('#generate-model');
        await ready(page);
        await page.click('#tab-prepare');
        await page.setInputFiles('#reference-images', newPhoto('otra.jpg'));
        await saved(page);
        await page.route('**/api/status/*', (route) => route.abort());
        await page.reload();
        await waitText(page, '#draft-text', 'recarga la página para retomarla');
        await saved(page);
        await page.unroute('**/api/status/*');
        await page.reload();
        await waitText(page, '#draft-text', 'Su vista previa sigue lista');
        await ready(page);
        // Si falla la subida de las fotos nuevas, se ve el motivo del servidor.
        await page.route('**/api/generate', (route) =>
          route.fulfill({
            status: 502,
            contentType: 'application/json',
            body: '{"error":"El servicio 3D está ocupado."}'
          })
        );
        await page.click('#tab-prepare');
        await accept(page);
        page.calls.length = 0;
        await page.click('#generate-model');
        await waitText(page, '#generation-state', 'El servicio 3D está ocupado.');
        await page.unroute('**/api/generate');
        const accepted = page.waitForResponse((response) => response.url().endsWith('/api/generate') && response.ok());
        await page.click('#generate-model');
        await accepted;
        assert.deepEqual(page.calls, ['generate', 'generate']);
      })(),
      // La respuesta de "Probar otra" no llega: el aviso dice que recargue, y al recargar se retoma la que ya se pidió.
      (async () => {
        const page = await visit();
        await page.click('#generate-model');
        await ready(page);
        await page.route('**/api/again/*', async (route) => {
          await route.fetch();
          await page.waitForTimeout(300);
          await route.abort();
        });
        await page.click('#preview-again');
        assert.equal(await text(page, '#preview-again'), 'Creando otra…');
        await waitText(page, '#generation-state', 'Recarga la página');
        assert.equal(await text(page, '#preview-again'), 'Probar otra');
        await saved(page);
        await page.reload();
        await waitText(page, '#draft-text', 'Su vista previa sigue lista');
        await waitText(page, '#preview-left', '1 vista previa más');
        assert.equal(await page.locator('.preview-choice').count(), 2);
      })(),
      // Enter en el nombre no envía las fotos desde la primera parte. Si el archivo de la foto desaparece, el borrador no
      // lanza. Y al volver pasados 20 minutos, un primer corte no da por perdida la vista previa.
      (async () => {
        const photo = path.join(ordersDir, 'foto.jpg');
        fs.copyFileSync(PHOTO, photo);
        const page = await visit(photo, false);
        await page.click('.wizard-back');
        await page.fill('#pet-name', 'Toby');
        await page.press('#pet-name', 'Enter');
        await page.waitForTimeout(300);
        assert.deepEqual(page.calls, []);
        await page.click('.wizard-next');
        await page.route('**/api/status/*', (route) => route.abort(), { times: 1 });
        const sent = page.waitForResponse((response) => response.url().endsWith('/api/generate') && response.ok());
        await page.click('#generate-model');
        await sent;
        await page.evaluate(() => {
          const now = Date.now;
          Date.now = () => now() + 21 * 60_000;
        });
        await ready(page);
        fs.rmSync(photo);
        await page.click('#tab-prepare');
        await page.locator('#pet-notes').evaluate((notes) => {
          notes.value = 'Collar azul';
          notes.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await saved(page);
      })(),
      // Unas fotos nuevas quedan a medias (la imagen no carga) y se pide otra de la anterior: después, con las fotos
      // nuevas a la vista, se crea su figura y no una más de la otra mascota.
      (async () => {
        const page = await visit();
        await page.click('#generate-model');
        await ready(page);
        await page.click('#tab-prepare');
        await page.setInputFiles('#reference-images', newPhoto('gato.jpg'));
        await page.waitForFunction(() => !document.querySelector('#generate-model').disabled);
        await page.route('**/api/image/**', (route) => route.abort(), { times: 1 });
        await page.click('#generate-model');
        await waitText(page, '#generation-state', 'Recarga la página');
        await page.click('#tab-view');
        await page.click('#preview-again');
        await waitText(page, '#preview-left', '1 vista previa más');
        await page.click('#tab-prepare');
        await page.click('#generate-model');
        await waitText(page, '#preview-left', '2 vistas previas más');
        assert.deepEqual(page.calls, ['generate', 'generate', 'again', 'generate']);
      })(),
      // Recarga mientras se crea, sigue escribiendo y la red se corta: el aviso aparece junto al botón.
      (async () => {
        const page = await visit();
        await page.route('**/api/status/*', (route) => route.abort());
        await page.click('#generate-model');
        await page.waitForResponse((response) => response.url().endsWith('/api/generate') && response.ok());
        await saved(page);
        // Sigue en curso hasta que toca el nombre (sin contar consultas: la página de antes de recargar también pregunta).
        let cut = false;
        await page.route('**/api/status/*', (route) =>
          cut ? route.abort() : route.fulfill({ contentType: 'application/json', body: '{"status":"waiting"}' })
        );
        await page.reload();
        await waitText(page, '#draft-text', 'Estamos abriendo su vista previa');
        await page.click('#pet-name');
        cut = true;
        await waitText(page, '#generation-state', 'recarga la página para retomarla');
      })(),
      // La imagen de "otra", con otro formato y precio, no carga: sigue a la vista la anterior, no se puede reservar la que
      // no se vio, y "Probar otra" abre esa misma sin gastar otro intento.
      (async () => {
        const page = await visit();
        await page.click('#generate-model');
        await ready(page);
        await page.check('input[name="size"][value="S"]');
        await page.waitForFunction(() => !document.querySelector('#order-continue').disabled);
        await page.click('#preview-change');
        await page.check('input[name="format"][value="cuadro"]');
        await page.click('#tab-view');
        await page.route('**/api/image/**', (route) => route.abort(), { times: 1 });
        await page.click('#preview-again');
        await waitText(page, '#generation-state', 'Recarga la página');
        assert.ok(await page.locator('#order-continue').isDisabled());
        assert.ok(await page.locator('#preview-image').evaluate((image) => image.naturalWidth > 0));
        // Otras fotos que el servidor rechaza no cierran la pestaña de su figura, y siguen sin ser las de aquella.
        await page.click('#tab-prepare');
        await page.setInputFiles('#reference-images', newPhoto('gato.jpg'));
        await page.waitForFunction(() => !document.querySelector('#generate-model').disabled);
        await page.route(
          '**/api/generate',
          (route) =>
            route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"Vuelve mañana."}' }),
          { times: 1 }
        );
        await page.click('#generate-model');
        await waitText(page, '#generation-state', 'Vuelve mañana.');
        await page.click('#tab-view');
        assert.equal(await page.locator('.preview-choice:visible').count(), 0, 'elegir otra dejaba apagada la reserva');
        // La retoma falla: el motivo se ve junto a la reserva, y el segundo toque la abre.
        await page.route(
          '**/api/status/*',
          (route) =>
            route.fulfill({
              contentType: 'application/json',
              body: '{"status":"failed","error":"No salió esta vez."}'
            }),
          { times: 1 }
        );
        await page.click('#preview-again');
        await waitText(page, '#order-status', 'No salió esta vez.');
        await page.click('#preview-again');
        await waitText(page, '#preview-left', '1 vista previa más');
        await page.waitForFunction(() => !document.querySelector('#order-continue').disabled);
        assert.equal(await page.locator('.preview-choice:visible').count(), 2);
        assert.deepEqual(page.calls, ['generate', 'again', 'generate']);
        await page.click('#tab-prepare');
        await page.click('#generate-model');
        await waitText(page, '#preview-left', '2 vistas previas más');
        assert.deepEqual(page.calls, ['generate', 'again', 'generate', 'generate']);
      })(),
      // Con la red lenta, cambia la foto antes de que carguen las tallas y pide su figura antes de que se abra la
      // anterior: se crea la nueva, sin avisos de que recargue.
      (async () => {
        const page = await visit();
        await page.click('#generate-model');
        await ready(page);
        await saved(page);
        const late = (ms) => async (route) => {
          await page.waitForTimeout(ms);
          await route.continue();
        };
        await page.route('**/data/catalog.json*', late(2500));
        await page.route('**/api/status/*', late(3000), { times: 1 });
        await page.reload();
        await page.waitForFunction(() => document.querySelector('#file-list').children.length > 0);
        await page.setInputFiles('#reference-images', newPhoto('gato.jpg'));
        await waitText(page, '#draft-text', 'Estamos abriendo su vista previa');
        await accept(page);
        page.calls.length = 0;
        await page.route('**/api/generate', late(3500), { times: 1 });
        await page.click('#generate-model');
        await page.waitForTimeout(3200);
        assert.doesNotMatch(await text(page, '#generation-state'), /recarga/i);
        await ready(page);
        assert.deepEqual(page.calls, ['generate']);
      })(),
      // Elige una miniatura y la respuesta se pierde: se avisa junto a la reserva, y al reservar se abre la elegida, con
      // su precio, antes de registrar nada. El nombre y los comentarios escritos después de la vista previa llegan al
      // taller, y Enter en la cantidad no envía la reserva.
      (async () => {
        const page = await visit();
        await page.click('#generate-model');
        await ready(page);
        await page.check('input[name="size"][value="S"]');
        const cheap = await text(page, '#order-total');
        await page.click('#preview-change');
        await page.check('input[name="format"][value="cuadro"]');
        await page.click('#tab-view');
        await page.click('#preview-again');
        await waitText(page, '#preview-left', '1 vista previa más');
        await page.waitForFunction(() => !document.querySelector('#order-continue').disabled);
        const dear = await text(page, '#order-total');
        assert.notEqual(dear, cheap);
        await type(page, '#pet-name', 'Kira');
        await type(page, '#pet-notes', 'Le falta la oreja derecha');
        await page.route(
          '**/api/choose/*',
          async (route) => {
            await route.fetch();
            await route.abort();
          },
          { times: 1 }
        );
        await page.locator('.preview-choice').first().click();
        await page.waitForFunction(() => document.querySelector('#order-status').classList.contains('error'));
        assert.equal(await text(page, '#order-total'), dear);
        await page.click('#order-continue');
        await fillData(page);
        await page.click('#order-submit');
        await waitText(page, '#order-status', 'La vista previa elegida era otra');
        await page.waitForFunction(() => {
          const { top, bottom } = document.querySelector('#order-status').getBoundingClientRect();
          return top >= 0 && bottom <= window.innerHeight; // el aviso queda a la vista
        });
        assert.equal(await text(page, '#order-total'), cheap);
        const orders = () => {
          const file = path.join(ordersDir, 'pedidos.jsonl');
          return fs.existsSync(file)
            ? fs
                .readFileSync(file, 'utf8')
                .trim()
                .split('\n')
                .map((line) => JSON.parse(line))
            : [];
        };
        assert.equal(orders().length, 0);
        await page.locator('#order-back').click();
        await page.press('#order-quantity', 'Enter');
        await page.locator('#order-submit').waitFor();
        await page.waitForTimeout(300);
        assert.equal(orders().length, 0, 'Enter en la cantidad solo pasa a los datos');
        await page.click('#order-submit');
        await page.waitForSelector('#order-status .order-code');
        const [order] = orders();
        assert.deepEqual(
          [order.format, order.petName, order.petNotes],
          ['figura', 'Kira', 'Le falta la oreja derecha']
        );
        assert.equal(Number(cheap.replace(/\D/g, '')), order.price);
      })(),
      // Se corta la figura de otra mascota y reserva la que ya tenía: va sin el nombre ni los comentarios de la otra.
      (async () => {
        const page = await visit();
        await page.click('#generate-model');
        await ready(page);
        await page.check('input[name="size"][value="S"]');
        await page.click('#tab-prepare');
        await page.setInputFiles('#reference-images', newPhoto('gato.jpg'));
        await type(page, '#pet-name', 'Kira');
        await page.waitForFunction(() => !document.querySelector('#generate-model').disabled);
        await page.route('**/api/image/**', (route) => route.abort(), { times: 1 });
        await page.click('#generate-model');
        await waitText(page, '#generation-state', 'Recarga la página');
        await page.click('#tab-view');
        await page.click('#order-continue');
        await fillData(page);
        let sent;
        await page.route('**/api/order', (route) => {
          sent = route.request().postDataJSON();
          return route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"No se guardó."}' });
        });
        await page.click('#order-submit');
        await waitText(page, '#order-status', 'No se guardó.');
        assert.equal(sent.name, 'Ana');
        assert.equal(sent.petName, undefined);
      })(),
      // "Otra", pedida desde "Sus fotos", se corta: la pestaña de la figura dice por qué la reserva quedó apagada. Y si el
      // servicio falla, el contador descuenta ese intento.
      (async () => {
        const page = await visit();
        await page.click('#generate-model');
        await ready(page);
        await page.click('#tab-prepare');
        await page.route('**/api/image/**', (route) => route.abort(), { times: 1 });
        await page.click('#generate-model');
        await waitText(page, '#order-status', 'Recarga la página');
        assert.match(await text(page, '#model-state'), /Vista previa anterior/);
        await page.click('#generate-model');
        await waitText(page, '#preview-left', '1 vista previa más');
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
        assert.match(await text(page, '#preview-left'), /Usaste las 3/);
      })(),
      // Vuelve de Webpay sin pagar y la revisión del servidor responde al final: no borra "no se hizo ningún cobro".
      (async () => {
        const page = await (await browser.newContext()).newPage();
        await page.route('**/api/health', async (route) => {
          await page.waitForTimeout(800);
          await route.continue();
        });
        const health = page.waitForResponse('**/api/health');
        await page.goto('http://127.0.0.1:' + port + '/crear.html?pago=fallido');
        await health;
        await page.waitForTimeout(200);
        assert.match(await text(page, '#generation-state'), /no se hizo ningún cobro/);
      })()
    ]);

    // Fallas del servicio con recarga de por medio (al final y de a una: se marca como fallida la última tarea).
    const page = await visit();
    await page.click('#generate-model');
    await ready(page);
    const failAndReload = async (button, api) => {
      await page.route('**/api/status/*', (route) => route.abort());
      const sent = page.waitForResponse((response) => response.url().includes(api) && response.ok());
      await page.click(button);
      await sent;
      [...fake.tasks.values()].at(-1).fails = true;
      await saved(page);
      // Se sale antes de reponer la red: la falla se avisa una sola vez, y se la llevaba la página de antes de recargar.
      await page.goto('about:blank');
      await page.unroute('**/api/status/*');
      await page.goto('http://127.0.0.1:' + port + '/crear.html');
      await waitText(page, '#draft-text', 'La última que pediste no se pudo crear');
      await ready(page);
      assert.ok(await page.locator('#generation-progress').isHidden(), 'la espera no queda girando');
    };
    // Falló "Probar otra": vuelve la imagen buena, y el intento cuenta.
    await failAndReload('#preview-again', '/api/again/');
    assert.match(await text(page, '#preview-left'), /1 vista previa más/);
    // Falló la figura de unas fotos nuevas: vuelve la anterior, y esas fotos siguen creando una nueva.
    await page.click('#tab-prepare');
    await page.setInputFiles('#reference-images', newPhoto('gato.jpg'));
    await accept(page);
    await failAndReload('#generate-model', '/api/generate');
    assert.match(await text(page, '#preview-left'), /1 vista previa más/);
    await page.click('#tab-prepare');
    await accept(page);
    page.calls.length = 0;
    await page.click('#generate-model');
    await waitText(page, '#preview-left', '2 vistas previas más');
    assert.deepEqual(page.calls, ['generate']);
    assert.deepEqual(errors, []);
  }
);
