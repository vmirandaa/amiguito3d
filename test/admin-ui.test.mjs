/* global document -- las funciones de waitForFunction corren dentro del navegador */
// Prueba del panel en un navegador de verdad (Edge o Chrome ya instalados, sin ventana), con el servidor real y
// tres reservas de ejemplo: ingreso, filtros, búsqueda, estados, lo escrito sin guardar, notas, envío y salir.
// Si el equipo no tiene Edge ni Chrome, la prueba se salta (lo dice al correr). Se corre con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freePort } from '../tools/ports.mjs';
import { startSite, launchBrowser } from '../tools/sitio-prueba.mjs';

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
    { ...seedOrder(CARLOS, 'Carlos Ruiz', 'carlos@example.test', 'Max'), payment: 'transfer', imageTaskId: 'i' }
  ]
    .map((order) => JSON.stringify(order) + '\n')
    .join('')
);
// Un mensaje de contacto con la fecha dañada: no debe mostrarse como 1970.
fs.writeFileSync(
  path.join(ordersDir, 'contacto.jsonl'),
  [
    { at: null, name: 'Dora Díaz' },
    { at: '2026-12-01T12:00:00.000Z', name: 'Eva Ríos' },
    { at: '2026-12-02T12:00:00.000Z', name: 'Fabio Lara' }
  ]
    .map((contact) => JSON.stringify({ ...contact, email: 'contacto@example.test', message: 'Hola' }) + '\n')
    .join('')
);

let browser;
let site;
after(async () => {
  await browser?.close();
  await site?.stop();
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
    WEBPAY_COMMERCE_CODE: ' ',
    SMTP_HOST: ' ',
    SMTP_USER: ' ',
    TRUST_PROXY: ' ',
    COOKIE_SECURE: ' '
  };
  site = await startSite(env);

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
  const visibleCards = () => page.locator('#admin-orders .order-tile:visible');
  const summary = (code) => page.locator('#admin-orders .order-tile').filter({ hasText: code });
  const detail = page.locator('#order-dialog');
  // La tarjeta completa se abre con "Vista detallada", que asoma al pasar el cursor por la cartita.
  async function openDetail(code) {
    await summary(code).hover();
    await page.getByRole('button', { name: 'Vista detallada de la reserva ' + code }).click();
    await detail.waitFor();
  }
  async function closeDetail() {
    await page.locator('#order-close').click();
    await detail.waitFor({ state: 'hidden' });
  }
  const noteOf = async (code) => {
    await openDetail(code);
    const value = await note(code).inputValue();
    await closeDetail();
    return value;
  };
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
  // La tarjeta completa no está en la lista: solo la cartita, con lo que asoma al pasar el cursor.
  assert.equal(await page.locator('#admin-orders .order-card').count(), 0);
  assert.match(await summary(CARLOS).textContent(), /Transferencia por comprobar\./);
  // Estado de los servicios: el disco se prueba de verdad; lo que no tiene claves no se marca como falla.
  const service = (state) => page.locator('#admin-services li[data-state="' + state + '"]');
  await service('ok').waitFor();
  assert.match(await service('ok').textContent(), /Guardado de reservas.*Normal/);
  assert.equal(await service('off').count(), 3);

  // Una nota escrita sin guardar sobrevive a cerrar la ventana, filtros, búsqueda y cambios de estado de otra reserva.
  await openDetail(ANA);
  // Al abrir, el foco queda en el título (en el iPhone, el selector de estado enfocado abría su lista).
  assert.equal(await page.evaluate(() => document.activeElement.id), 'order-dialog-title');
  // La vista detallada es un paso del historial: "atrás" vuelve a la lista sin salir del panel.
  assert.match(page.url(), /#reserva-F-0000A001$/);
  await page.goBack();
  await detail.waitFor({ state: 'hidden' });
  // Ya cerrada del todo: abrir el enlace justo antes de que termine le quitaba el #reserva-… a la dirección.
  await page.locator('#order-dialog-body > *').waitFor({ state: 'detached' });
  assert.match(page.url(), /admin\.html$/);
  // Y recargando con #reserva-… se abre la misma reserva.
  await page.goto(page.url() + '#reserva-' + ANA);
  await page.reload();
  await detail.waitFor();
  assert.match(await page.locator('#order-dialog-title').textContent(), /F-0000A001/);
  await closeDetail();
  await page.waitForURL(/admin\.html$/);
  await openDetail(ANA);
  await note(ANA).fill('Llamar el lunes');
  // Esc cierra la ventana y el aviso del panel vuelve a la página.
  await page.keyboard.press('Escape');
  await detail.waitFor({ state: 'hidden' });
  await page.locator('#admin-board > #board-message').waitFor({ state: 'attached' });
  await openDetail(BERTA);
  answerConfirm(true);
  await status(BERTA).selectOption('fabricacion');
  await page.waitForFunction(() =>
    document.querySelector('#board-message').textContent.includes('como en fabricación')
  );
  // El aviso se ve dentro de la ventana mientras está abierta.
  assert.equal(await page.locator('#order-dialog #board-message').count(), 1);
  await closeDetail();
  // Abierta con el mouse, al cerrar el foco no se queda en la cartita (la dejaba abierta tapando la fila de abajo).
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.order-tile'))), false);
  assert.match(await summary(BERTA).locator('.tile-status').textContent(), /En fabricación/);
  // Una reserva en fabricación ya está pagada: cuenta en "Vendido en <mes>".
  assert.match(await page.locator('#admin-stats').textContent(), /Vendido en \S+\$22\.990/);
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
  assert.equal(await noteOf(ANA), 'Llamar el lunes');

  // "Actualizar" vuelve a pedir las reservas y la nota sin guardar sigue ahí.
  await page.locator('#admin-refresh').click();
  await page.waitForFunction(() => !document.querySelector('#board-message').textContent.includes('Cargando'));
  assert.equal(await noteOf(ANA), 'Llamar el lunes');

  // Pasar a "Pagada" pide confirmación: si se cancela, el estado vuelve atrás y no se guarda nada.
  const before = saves.length;
  await openDetail(CARLOS);
  // El detalle dice qué buscar en la cuenta.
  assert.match(await detail.textContent(), /Transferencia por comprobar: busca \$22\.990 con el código F-0000C003/);
  answerConfirm(false);
  await status(CARLOS).selectOption('pagada');
  assert.equal(await status(CARLOS).inputValue(), 'nueva');
  assert.equal(saves.length, before);
  // Si no se pudo guardar, sigue en "Nueva" y su 3D sigue esperando el pago.
  await page.route('**/status', (route) => route.abort(), { times: 1 });
  answerConfirm(true);
  await status(CARLOS).selectOption('pagada');
  await page.waitForFunction(() => document.querySelector('#board-message').classList.contains('error'));
  assert.equal(await status(CARLOS).inputValue(), 'nueva');
  await detail.getByText('3D al marcarla pagada').waitFor();
  answerConfirm(true);
  await status(CARLOS).selectOption('pagada');
  await page.locator('#carrier-' + CARLOS).waitFor();
  assert.match(await detail.textContent(), /Pagada por transferencia/);
  // La cartita se pone al día sin cerrar la ventana: pago y boleta pendiente.
  assert.match(await summary(CARLOS).textContent(), /Pagada por transferencia/);
  assert.match(await summary(CARLOS).textContent(), /Sin boleta todavía/);
  // Al elegir la boleta aparece su vista previa con una X que la quita antes de enviarla.
  const receiptInput = detail.locator('.order-receipt input[type="file"]');
  await receiptInput.setInputFiles({
    name: 'boleta-123.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4')
  });
  assert.match(await detail.locator('.receipt-pick').textContent(), /boleta-123\.pdf/);
  await detail.getByRole('button', { name: 'Quitar el archivo elegido, boleta-123.pdf' }).click();
  await detail.locator('.receipt-pick').waitFor({ state: 'hidden' });
  assert.equal(await receiptInput.evaluate((input) => input.files.length), 0);

  // Otra cuenta ya envió una boleta: la de aquí no sale, y al insistir se pregunta si la reemplaza.
  const receiptUrl = '/api/admin/orders/' + CARLOS + '/receipt';
  await page.evaluate((to) => fetch(to, { method: 'POST', body: '%PDF-1.4 de Beto' }), receiptUrl);
  await receiptInput.setInputFiles({
    name: 'mia.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 mía')
  });
  answerConfirm(true);
  await detail
    .getByRole('button', { name: /boleta/i })
    .filter({ hasText: /Enviar/ })
    .click();
  await page.waitForFunction(() =>
    document.querySelector('#board-message').textContent.includes('ya tiene una boleta guardada')
  );
  assert.equal(fs.readFileSync(path.join(ordersDir, CARLOS + '-boleta.pdf'), 'utf8'), '%PDF-1.4 de Beto');
  assert.equal(await receiptInput.evaluate((input) => input.files.length), 1);
  let replace = '';
  page.once('dialog', (dialog) => {
    replace = dialog.message();
    dialog.dismiss();
  });
  await detail
    .getByRole('button', { name: /boleta/i })
    .filter({ hasText: /Enviar/ })
    .click();
  assert.match(replace, /ya tiene una boleta/);
  await detail.getByRole('button', { name: 'Quitar el archivo elegido, mia.pdf' }).click();

  // Con el envío escrito sin guardar, pasar a "Enviada" lo guarda primero.
  await page.locator('#carrier-' + CARLOS).fill('Starken');
  await page.locator('#shipping-number-' + CARLOS).fill('123456789');
  answerConfirm(true);
  await status(CARLOS).selectOption('enviada');
  await page.waitForFunction(() => document.querySelector('#board-message').textContent.includes('como enviada'));
  await closeDetail();
  const carlos = (await savedOrders()).find((order) => order.code === CARLOS);
  assert.equal(carlos.status, 'enviada');
  assert.deepEqual(carlos.shipping, { carrier: 'Starken', number: '123456789' });

  // En el celular envío, notas y boleta van plegados, con lo guardado en su fila; se abren al tocarlos.
  await page.setViewportSize({ width: 375, height: 800 });
  await openDetail(CARLOS);
  // En el celular es una sección del panel, no una ventana: la lista se oculta mientras tanto.
  assert.equal(await page.evaluate(() => document.querySelector('#order-dialog').matches(':modal')), false);
  assert.equal(await page.locator('#admin-orders').isVisible(), false);
  const folds = detail.locator('.order-fold');
  assert.deepEqual(await folds.evaluateAll((list) => list.map((fold) => fold.open)), [false, false, false]);
  assert.match(await folds.first().locator('summary').textContent(), /Starken · 123456789/);
  assert.match(await folds.last().locator('summary').textContent(), /Correo pendiente/);
  await detail.locator('summary', { hasText: 'Notas internas' }).click();
  await note(CARLOS).waitFor();
  // El gesto de "atrás" vuelve a la lista.
  await page.goBack();
  await detail.waitFor({ state: 'hidden' });
  await page.locator('#admin-orders').waitFor();
  // Desde una reserva abierta, "Mensajes" la cierra y muestra los mensajes; "atrás" vuelve a la reserva.
  await openDetail(CARLOS);
  await page.locator('#admin-messages').click();
  await page.locator('#messages-view').waitFor();
  await detail.waitFor({ state: 'hidden' });
  await page.goBack();
  await detail.waitFor();
  await page.goBack();
  await detail.waitFor({ state: 'hidden' });
  await page.locator('#admin-orders').waitFor();
  await page.setViewportSize({ width: 1280, height: 720 });

  // Con el teclado, las flechas no guardan; Enter guarda una sola vez el estado elegido.
  const beforeKeys = saves.length;
  await openDetail(ANA);
  await status(ANA).focus();
  // Nueva → Pagada (una flecha).
  await page.keyboard.press('ArrowDown');
  assert.equal(saves.length, beforeKeys, 'las flechas no deben guardar');
  assert.equal(await status(ANA).inputValue(), 'pagada');
  answerConfirm(true);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#board-message').textContent.includes('como pagada'));
  assert.deepEqual(saves.slice(beforeKeys), [
    ANA + '/status {"status":"pagada","base":{"status":"nueva","shipping":null}}'
  ]);

  // Guardar la nota y recargar: queda guardada.
  await page.getByLabel('Guardar la nota de la reserva ' + ANA).click();
  await page.waitForFunction(() => document.querySelector('#board-message').textContent.includes('Nota'));
  await closeDetail();
  await page.reload();
  await visibleCards().first().waitFor();
  assert.equal(await noteOf(ANA), 'Llamar el lunes');
  // Lo que se escribe mientras se guarda queda en el campo, y al recargar sigue ahí sin guardar.
  await openDetail(ANA);
  await page.route(
    '**/notes',
    async (route) => {
      await note(ANA).pressSequentially(' Y el jueves.');
      await route.continue();
    },
    { times: 1 }
  );
  await note(ANA).fill('Llamar el lunes.');
  await page.getByLabel('Guardar la nota de la reserva ' + ANA).click();
  await page.waitForFunction(() => document.querySelector('#board-message').textContent.includes('Nota'));
  assert.equal(await note(ANA).inputValue(), 'Llamar el lunes. Y el jueves.');
  await page.reload();
  await detail.waitFor();
  assert.equal(await note(ANA).inputValue(), 'Llamar el lunes. Y el jueves.');
  await note(ANA).fill('Llamar el lunes.');
  await closeDetail();
  // Descartada a mano, no revive al recargar.
  await page.reload();
  await visibleCards().first().waitFor();
  assert.equal(await noteOf(ANA), 'Llamar el lunes.');

  // Recarga antes de la respuesta de un guardado que sí llegó: el cambio siguiente no se rechaza como de otra cuenta.
  const savedAnyway = async (kind, act) => {
    const stored = new Promise((resolve) =>
      page.route(
        '**/' + kind,
        async (route) => {
          await route.fetch();
          resolve();
        },
        { times: 1 }
      )
    );
    await act();
    await stored;
    await page.reload();
    await detail.waitFor();
  };
  await openDetail(ANA);
  await note(ANA).fill('Llamar el viernes');
  await savedAnyway('notes', () => page.getByLabel('Guardar la nota de la reserva ' + ANA).click());
  await note(ANA).fill('Llamar el lunes.');
  await page.getByLabel('Guardar la nota de la reserva ' + ANA).click();
  await page.waitForFunction(() => /Nota.*guardada/.test(document.querySelector('#board-message').textContent));
  await page.locator('#carrier-' + ANA).fill('Chilexpress');
  await savedAnyway('shipping', () => page.getByLabel('Guardar el envío de la reserva ' + ANA).click());
  await page.locator('#carrier-' + ANA).fill('');
  await page.getByLabel('Guardar el envío de la reserva ' + ANA).click();
  await page.waitForFunction(() => /nvío.*guardado/.test(document.querySelector('#board-message').textContent));
  // "Actualizar" termina con la página oculta (pasó a otra aplicación): la copia de lo escrito sigue ahí.
  await note(ANA).fill('Sin guardar');
  await closeDetail();
  const hide = (hidden) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  const copy = () => page.evaluate(() => sessionStorage.getItem('amiguito-panel-sin-guardar'));
  await hide(true);
  await page.evaluate(() => document.querySelector('#admin-refresh').click());
  await page.waitForFunction(() => document.querySelector('#board-message').textContent.includes('Cargando'));
  await page.waitForFunction(() => !document.querySelector('#board-message').textContent);
  assert.match(await copy(), /Sin guardar/);
  await hide(false);
  assert.equal(await copy(), null, 'de vuelta, la copia sobra');
  await openDetail(ANA);
  await note(ANA).fill('Llamar el lunes.');
  await closeDetail();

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
  // La lista se dibujó de nuevo: el foco sigue en el mismo mensaje, no al inicio de la página.
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Marcar como nuevo');
  assert.match(await dora.locator('.contact-tag').textContent(), /Respondido/);
  // "Mostrar: Nuevos" lo oculta; la búsqueda encuentra por el texto del mensaje.
  await page.locator('#contact-filter').selectOption('nuevos');
  assert.equal(await dora.count(), 0);
  // Al marcar uno con ese filtro, el foco pasa al mensaje que queda, no al filtro (la página saltaba al inicio).
  await page.locator('#admin-contacts .contact-card').last().getByRole('button').click();
  await page.waitForFunction(() => document.querySelectorAll('#admin-contacts .contact-card').length === 1);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Marcar como respondido');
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

  // Otra cuenta cambió la nota y anotó el número de envío mientras aquí se escribía: ni "Actualizar" ni guardar los
  // pisan. El aviso muestra lo guardado, y guardar otra vez reemplaza la nota a sabiendas.
  const elsewhere = (kind, body) =>
    page.evaluate(
      ([url, data]) =>
        fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(data)
        }).then((response) => response.status),
      ['/api/admin/orders/' + ANA + '/' + kind, body]
    );
  const saidOnBoard = (part) =>
    page.waitForFunction((text) => document.querySelector('#board-message').textContent.includes(text), part);
  await openDetail(ANA);
  await note(ANA).fill('Llamar el martes');
  await page.locator('#carrier-' + ANA).fill('Starken');
  assert.equal(await elsewhere('notes', { notes: 'NO imprimir' }), 200);
  assert.equal(await elsewhere('shipping', { carrier: '', number: 'ST-1' }), 200);
  await closeDetail();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/admin/orders')),
    page.locator('#admin-refresh').click()
  ]);
  await page.waitForFunction(() => !document.querySelector('#board-message').textContent);
  await openDetail(ANA);
  await page.getByLabel('Guardar la nota de la reserva ' + ANA).click();
  await saidOnBoard('«NO imprimir»');
  assert.equal(await note(ANA).inputValue(), 'Llamar el martes');
  // Lo de la otra cuenta queda junto al campo, también al actualizar, hasta que se guarde.
  const other = detail.getByText('Guardado por otra cuenta o pestaña: «NO imprimir»');
  await other.waitFor();
  await closeDetail();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/admin/orders')),
    page.locator('#admin-refresh').click()
  ]);
  await page.waitForFunction(() => !document.querySelector('#board-message').textContent);
  await openDetail(ANA);
  await other.waitFor();
  await page.getByLabel('Guardar el envío de la reserva ' + ANA).click();
  await saidOnBoard('«ST-1»');
  assert.equal(await page.locator('#shipping-number-' + ANA).inputValue(), 'ST-1', 'el número que no se tocó aquí');
  const ana = async () => (await savedOrders()).find((order) => order.code === ANA);
  assert.equal((await ana()).internalNotes, 'NO imprimir');
  await page.getByLabel('Guardar la nota de la reserva ' + ANA).click();
  await saidOnBoard('guardada');
  assert.equal(await other.count(), 0);
  await page.getByLabel('Guardar el envío de la reserva ' + ANA).click();
  await saidOnBoard('guardado');
  assert.equal((await ana()).internalNotes, 'Llamar el martes');
  assert.deepEqual((await ana()).shipping, { carrier: 'Starken', number: 'ST-1' });
  // "Enviada" sin número: la pregunta no promete un correo que todavía no sale.
  await page.locator('#shipping-number-' + ANA).fill('');
  let asked = '';
  page.once('dialog', (dialog) => {
    asked = dialog.message();
    dialog.dismiss();
  });
  await status(ANA).selectOption('enviada');
  assert.match(asked, /Sin número de seguimiento todavía no se avisa/);
  // Otra cuenta la pasó a fabricación y cambió el número: aquí no se cancela ni se envía sin haberlo visto. Lo escrito
  // sin guardar en el envío sigue en su campo.
  assert.equal(await elsewhere('status', { status: 'fabricacion' }), 200);
  answerConfirm(true);
  await status(ANA).selectOption('cancelada');
  await saidOnBoard('Ahora está en fabricación. Tu cambio no se guardó.');
  assert.equal(await status(ANA).inputValue(), 'fabricacion');
  assert.equal(await page.locator('#shipping-number-' + ANA).inputValue(), '');
  await page.locator('#shipping-number-' + ANA).fill('ST-1');
  assert.equal(await elsewhere('shipping', { carrier: 'Starken', number: 'ST-2' }), 200);
  answerConfirm(true);
  await status(ANA).selectOption('enviada');
  await saidOnBoard('Ahora está en fabricación, con el envío «Starken · ST-2». Tu cambio no se guardó.');
  assert.equal(await page.locator('#shipping-number-' + ANA).inputValue(), 'ST-2');
  assert.equal((await ana()).status, 'fabricacion');
  // El correo de "enviada" no salió: la tarjeta lo dice, y al guardar el envío se quita solo cuando el correo sale.
  const failed = 'El correo no salió: guarda el envío otra vez';
  const reply = (kind, data, status = 200) =>
    page.route(
      '**/' + ANA + '/' + kind,
      (route) =>
        route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ code: ANA, ...data }) }),
      { times: 1 }
    );
  const refresh = async () => {
    await closeDetail();
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/admin/orders')),
      page.locator('#admin-refresh').click()
    ]);
    await page.waitForFunction(() => !document.querySelector('#board-message').textContent);
    await openDetail(ANA);
  };
  const shipped = { status: 'enviada', shipping: { carrier: 'Starken', number: 'ST-2' } };
  const saveShipping = page.getByLabel('Guardar el envío de la reserva ' + ANA);
  // Aquí todavía se ve "En fabricación", pero otra cuenta ya la envió: al guardar el número también se sabe.
  await reply('shipping', { ...shipped, overdue: failed });
  await saveShipping.click();
  await saidOnBoard('guardado. ' + failed);
  assert.equal(await status(ANA).inputValue(), 'enviada');
  // Y si después otra cuenta la canceló, guardar el envío lo muestra, sin seguir pidiendo que se reenvíe.
  await reply('shipping', { ...shipped, status: 'cancelada', overdue: '' });
  await saveShipping.click();
  await detail.locator('.order-overdue').waitFor({ state: 'hidden' });
  assert.equal(await status(ANA).inputValue(), 'cancelada');
  await refresh();
  // Un cambio rechazado porque otra cuenta ya la envió también trae el aviso.
  await reply('status', { code: 'cambio', error: 'x', current: { ...shipped, overdue: failed } }, 409);
  answerConfirm(true);
  await status(ANA).selectOption('cancelada');
  await saidOnBoard('Ahora está enviada. Tu cambio no se guardó.');
  await detail.locator('.order-overdue').getByText(failed).waitFor();
  await refresh();
  await reply('status', { status: 'enviada', changed: true, overdue: failed });
  answerConfirm(true);
  await status(ANA).selectOption('enviada');
  await saidOnBoard('marcada como enviada. ' + failed);
  await detail.locator('.order-overdue').getByText(failed).waitFor();
  assert.match(await summary(ANA).textContent(), /El correo no salió/);
  await reply('shipping', { ...shipped, overdue: failed });
  await saveShipping.click();
  await saidOnBoard('guardado. ' + failed);
  await reply('shipping', { ...shipped, overdue: '' });
  await saveShipping.click();
  await page.waitForFunction(() => document.querySelector('#board-message').textContent.endsWith('guardado.'));
  assert.equal(await detail.locator('.order-overdue').isHidden(), true);
  assert.doesNotMatch(await summary(ANA).textContent(), /El correo no salió/);
  await closeDetail();
  // Si solo fallan los mensajes, las reservas se ven y el aviso queda a la vista.
  await page.route('**/api/admin/contact', (route) =>
    route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: '{"error":"No se pudieron leer los mensajes."}'
    })
  );
  await page.locator('#admin-refresh').click();
  await saidOnBoard('No se pudieron leer los mensajes.');

  // Salir vuelve al ingreso.
  await page.locator('#admin-logout').click();
  await page.locator('#admin-form').waitFor();
  assert.equal(await page.locator('#admin-board').isHidden(), true);
  assert.deepEqual(pageErrors, [], 'errores en la página');
});
