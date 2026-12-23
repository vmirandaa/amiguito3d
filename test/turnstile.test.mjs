/* global document, window -- las funciones de waitForFunction corren dentro del navegador */
// Turnstile (opcional) contra una comprobación simulada: nunca llama a Cloudflare. Se corre con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { freePort, listen } from '../tools/ports.mjs';
import { startSite, launchBrowser } from '../tools/sitio-prueba.mjs';
import { startFakeTripo, siteEnv } from '../tools/fake-tripo.mjs';
import { turnstileConfig, passesTurnstile } from '../lib/turnstile.mjs';
import { contentSecurityPolicy } from '../lib/http.mjs';

// Lo que responde Cloudflare: cada token que empieza con "bueno" vale una vez.
const asked = [];
const spent = new Set();
let answer = null; // otra respuesta (clave mala, caída)
const cloudflare = http.createServer(async (request, response) => {
  let text = '';
  for await (const chunk of request) text += chunk;
  const body = Object.fromEntries(new URLSearchParams(text));
  asked.push(body);
  if (answer === 'caida') return request.socket.destroy();
  const good = body.response.startsWith('bueno') && !spent.has(body.response);
  spent.add(body.response);
  const result = answer || (good ? { success: true } : { success: false, 'error-codes': ['timeout-or-duplicate'] });
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
});
const url = 'http://127.0.0.1:' + (await listen(cloudflare, 0));
const keys = { TURNSTILE_SITE_KEY: 'sitio-prueba', TURNSTILE_SECRET_KEY: 'secreto-prueba', TURNSTILE_API: url };
const ordersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-turnstile-'));
let site;
let tripo;
let browser;
after(async () => {
  await browser?.close();
  await site?.stop();
  await tripo?.close();
  cloudflare.close();
  fs.rmSync(ordersDir, { recursive: true, force: true });
});
// Antes de la primera prueba: un await entre dos pruebas deja sin correr la limpieza de after().
browser = await launchBrowser();
const send = (token) => passesTurnstile({ headers: token === undefined ? {} : { 'x-amiguito-turnstile': token } });

test('sin las dos claves queda apagado, y la página no deja cargar nada de Cloudflare', async () => {
  assert.equal(turnstileConfig({ TURNSTILE_SITE_KEY: 'x' }), null);
  assert.equal(turnstileConfig({ TURNSTILE_SECRET_KEY: 'x' }), null);
  Object.assign(process.env, { TURNSTILE_SITE_KEY: ' ', TURNSTILE_SECRET_KEY: ' ' });
  assert.equal(await send(), true);
  assert.doesNotMatch(contentSecurityPolicy(''), /cloudflare/);
});

test('activado: exige una comprobación buena, una vez; si Cloudflare o la clave fallan, deja pasar', async (t) => {
  Object.assign(process.env, keys);
  t.after(() => Object.assign(process.env, { TURNSTILE_SITE_KEY: ' ' }));
  t.mock.method(console, 'error', () => {});
  assert.match(contentSecurityPolicy(''), /script-src [^;]*https:\/\/challenges\.cloudflare\.com/);
  assert.match(contentSecurityPolicy(''), /frame-src 'self' https:\/\/challenges\.cloudflare\.com/);
  assert.equal(await send(), false);
  assert.equal(await send('x'.repeat(2049)), false);
  assert.equal(asked.length, 1, 'sin token solo se mira si Cloudflare responde, una vez por minuto');
  // Con Cloudflare caído no carga en ninguna página: sin comprobación también se deja pasar.
  const later = Date.now() + 61_000;
  const clock = t.mock.method(Date, 'now', () => later);
  answer = 'caida';
  assert.equal(await send(), true);
  answer = null;
  clock.mock.mockImplementation(() => later + 61_000);
  assert.equal(await send(), false);
  clock.mock.restore();
  assert.equal(await send('bueno-1'), true);
  assert.deepEqual(asked.at(-1), { secret: 'secreto-prueba', response: 'bueno-1' }, 'sin la dirección del visitante');
  assert.equal(await send('bueno-1'), false, 'repetido');
  assert.equal(await send('inventado'), false);
  answer = { success: false, 'error-codes': ['invalid-input-secret'] };
  assert.equal(await send('bueno-2'), true);
  answer = 'caida';
  assert.equal(await send('bueno-3'), true);
  answer = null;
});

test('en el navegador', { timeout: 60_000, skip: !browser && 'no hay Edge ni Chrome' }, async () => {
  tripo = await startFakeTripo({ delayMs: 300 });
  const port = await freePort();
  site = await startSite(
    siteEnv(tripo, { ...keys, PORT: String(port), HOST: '127.0.0.1', ORDERS_DIR: ordersDir, SMTP_HOST: ' ' })
  );
  const base = 'http://127.0.0.1:' + port;
  // Sin la comprobación, el servidor rechaza aunque el pase sirva.
  const { pass } = await (await fetch(base + '/api/pass')).json();
  await new Promise((resolve) => setTimeout(resolve, 4100));
  const bare = await fetch(base + '/api/generate', { method: 'POST', headers: { 'x-amiguito-pass': pass }, body: 'x' });
  assert.equal(bare.status, 403);
  assert.equal((await bare.json()).code, 'turnstile');

  const errors = [];
  // Una visita nueva (`first`: lo que hace Cloudflare en vez de dar el token al tiro). En vez del script de Cloudflare, uno que entrega un token nuevo cada vez (o ninguno: bloqueador).
  const visit = async (address, { blocked = false, failOnce = false, first = '' } = {}) => {
    const page = await (await browser.newContext()).newPage();
    page.scripts = 0;
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => /Content Security/.test(message.text()) && errors.push(message.text()));
    await page.route('https://challenges.cloudflare.com/**', (route) => {
      page.scripts += 1;
      if (blocked || (failOnce && page.scripts === 1)) return route.abort();
      return route.fulfill({
        contentType: 'text/javascript',
        body: `let n = 0; let give; window.turnstile = {
          render(box, options) { give = () => setTimeout(() => options.callback('bueno-' + Math.random() + ++n), 50); ${first || 'give()'}; return 'w1'; },
          reset() { give(); }
        };`
      });
    });
    await page.goto(base + address);
    return page;
  };
  const write = async (page) => {
    await page.fill('#contact-name', 'Ana');
    await page.fill('#contact-email', 'ana@example.test');
    await page.fill('#contact-message', 'Hola');
    await page.click('#contact-submit');
    await page.waitForFunction(() => /error|success/.test(document.querySelector('#contact-status').className));
    return page.textContent('#contact-status');
  };
  // Las tres visitas a la vez: cada envío espera los 4 segundos del pase.
  await Promise.all([
    (async () => {
      const page = await visit('/#preguntas');
      await page.waitForTimeout(300);
      assert.equal(page.scripts, 0, 'solo mirar la página no carga nada de Cloudflare');
      assert.match(await write(page), /Recibimos tu mensaje/);
      assert.match(await write(page), /Recibimos tu mensaje/, 'un segundo envío usa una comprobación nueva');
      assert.equal(page.scripts, 1);
    })(),
    (async () => {
      // Con un bloqueador, el mensaje explica qué hacer y deja el correo a mano.
      assert.match(await write(await visit('/', { blocked: true })), /persona.*bloqueador.*@/);
    })(),
    (async () => {
      // El script falla una vez (la red): el envío lo pide de nuevo, sin recargar.
      const page = await visit('/', { failOnce: true });
      await page.focus('#contact-name');
      await page.waitForTimeout(300);
      assert.match(await write(page), /Recibimos tu mensaje/);
      assert.equal(page.scripts, 2);
    })(),
    (async () => {
      // Clave o dominio mal puestos: no se espera en vano.
      const page = await visit('/', { first: "options['error-callback']('110200')" });
      const start = Date.now();
      assert.match(await write(page), /persona/);
      assert.ok(Date.now() - start < 15_000);
    })(),
    (async () => {
      // Cloudflare pide marcar la casilla, y antes tuvo un error pasajero: se avisa y se sigue esperando.
      const page = await visit('/', {
        first: "options['error-callback']('200500'); options['before-interactive-callback'](); window.mark = give"
      });
      const sent = write(page);
      await page.getByText('Marca la casilla para continuar.').waitFor();
      await page.waitForFunction(() => /Enviando/.test(document.querySelector('#contact-status').textContent));
      await page.evaluate(() => window.mark());
      assert.match(await sent, /Recibimos tu mensaje/);
    })(),
    (async () => {
      const page = await visit('/crear.html');
      await page.waitForFunction(() => !document.querySelector('#size-options .size-skeleton'));
      await page.setInputFiles('#reference-images', 'assets/images/corgi-photo.jpg');
      await page.click('.wizard-next');
      await page.check('#consent', { force: true });
      await page.waitForFunction(() => !document.querySelector('#generate-model').disabled);
      await page.click('#generate-model');
      await page.waitForFunction(() => document.querySelector('#model-state').classList.contains('ready'));
      await page.goto(base + '/privacidad.html');
      await page.getByText('usamos Turnstile, de Cloudflare').waitFor();
    })()
  ]);
  assert.equal(fs.readFileSync(path.join(ordersDir, 'contacto.jsonl'), 'utf8').trim().split('\n').length, 4);
  assert.deepEqual(errors, []);
});
