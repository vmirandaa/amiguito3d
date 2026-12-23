// Pruebas del formulario de contacto, del aviso al taller cuando Tripo falla y de la ruta de salud.
// Sin correos reales: SMTP vacío y transportes simulados. Se corren con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-contacto-'));
process.env.ORDERS_DIR = path.join(dir, 'pedidos');
process.env.PORT = '0';
process.env.TURNSTILE_SITE_KEY = ' '; // con las claves en .env, no se llama a Cloudflare
process.env.SMTP_HOST = ' ';
const { handleContact, readContacts, markContact, purgeOldContacts } = await import('../lib/contact.mjs');
const { issuePass } = await import('../lib/pass.mjs');
const { alertShop, providerWorked } = await import('../lib/previews.mjs');
const { ProviderError } = await import('../providers/shared.mjs');
const { canWrite } = await import('../lib/health.mjs');
const { tripo } = await import('../providers/tripo.mjs');
const { mailConfig, buildContactEmail, buildProviderAlertEmail } = await import('../mailer.mjs');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Llama a handleContact como lo haría el servidor y devuelve { status, body }.
function send(body, { pass = issuePass(Date.now() - 10_000), ip = '203.0.113.1' } = {}) {
  const request = Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
  request.headers = pass ? { 'x-amiguito-pass': pass } : {};
  request.socket = { remoteAddress: ip };
  return new Promise((resolve) => {
    const response = {
      writeHead: (status) => (response.status = status),
      end: (text) => resolve({ status: response.status, body: JSON.parse(text) })
    };
    handleContact(request, response);
  });
}
const valid = { name: 'Ana', email: 'ana@prueba.test', message: 'Tengo dos perros, ¿se puede?\nGracias.' };
const saved = async () => (await readContacts()).length;

test('un mensaje válido se guarda con sus saltos de línea', async () => {
  const result = await send(valid);
  assert.equal(result.status, 201);
  const [{ id, replied, ...first }] = await readContacts();
  assert.deepEqual({ ...first, at: undefined }, { ...valid, at: undefined });
  assert.equal(replied, false);

  // Se marca como respondido y vuelve a nuevo; la marca queda aparte, el mensaje no cambia.
  await markContact(id, true);
  assert.equal((await readContacts())[0].replied, true);
  await markContact(id, false);
  assert.equal((await readContacts())[0].replied, false);
  assert.ok(first.at);
});

test('sin pase, con el pase usado, con el campo trampa o con datos malos no se guarda nada', async () => {
  const before = await saved();
  const used = issuePass(Date.now() - 10_000);
  assert.equal((await send(valid, { pass: used, ip: '203.0.113.2' })).status, 201);
  const after = before + 1;
  const cases = [
    [{ pass: '' }, valid, 403],
    [{ pass: used }, valid, 403],
    [{ pass: issuePass() }, valid, 403], // recién emitido: demasiado rápido
    [{}, { ...valid, website: 'http://spam.test' }, 400],
    [{}, { ...valid, email: 'sin-arroba' }, 400],
    [{}, { ...valid, email: 'a@b.cl?subject=x' }, 400],
    [{}, { ...valid, name: '   ' }, 400],
    [{}, { ...valid, message: '  ' }, 400],
    [{}, { ...valid, message: 'x'.repeat(1001) }, 400],
    [{}, 'no es json', 400]
  ];
  for (const [options, body, status] of cases) {
    const result = await send(body, { ip: '203.0.113.3', ...options });
    assert.equal(result.status, status, JSON.stringify(body).slice(0, 60));
    assert.ok(result.body.error);
  }
  assert.equal(await saved(), after);
  // Justo 1000 letras sí pasa.
  assert.equal((await send({ ...valid, message: 'á'.repeat(1000) }, { ip: '203.0.113.4' })).status, 201);
});

test('el sexto mensaje de la hora desde la misma conexión se rechaza', async () => {
  for (let i = 0; i < 5; i += 1) assert.equal((await send(valid, { ip: '198.51.100.7' })).status, 201);
  const before = await saved();
  const sixth = await send(valid, { ip: '198.51.100.7' });
  assert.equal(sixth.status, 429);
  assert.match(sixth.body.error, /más tarde/);
  assert.equal(await saved(), before);
  assert.equal((await send(valid, { ip: '198.51.100.8' })).status, 201, 'otra conexión sigue pudiendo');
});

test('muchos mensajes simultáneos desde la misma conexión no pasan el límite de la hora', async () => {
  const before = await saved();
  const results = await Promise.all(Array.from({ length: 12 }, () => send(valid, { ip: '198.51.100.9' })));
  assert.equal(results.filter((result) => result.status === 201).length, 5);
  assert.equal(await saved(), before + 5);
});

const config = mailConfig({ SMTP_HOST: 'smtp.prueba.test', SMTP_USER: 'taller@prueba.test', SMTP_PASS: 'x' });

test('los mensajes de más de un año se borran sin correr el número de los demás ni perder los que llegan', async () => {
  const file = path.join(process.env.ORDERS_DIR, 'contacto.jsonl');
  const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const line = (name, at) => JSON.stringify({ at, name, email: name + '@prueba.test', message: 'Hola ' + name }) + '\n';
  fs.writeFileSync(
    file,
    line('vieja', daysAgo(366)) + line('reciente', daysAgo(364)) + '{dañada\n' + line('rara', null)
  );
  await markContact('1', true);
  const [purged, arrived] = await Promise.all([purgeOldContacts(), send(valid, { ip: '198.51.100.77' })]);
  assert.equal(purged, 1);
  assert.equal(arrived.status, 201);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /vieja/);
  assert.match(fs.readFileSync(file, 'utf8'), /\{dañada/);
  assert.deepEqual(
    (await readContacts()).map((contact) => [contact.id, contact.name, contact.replied]),
    [
      ['4', valid.name, false],
      ['3', 'rara', false],
      ['1', 'reciente', true]
    ]
  );
  assert.equal(await purgeOldContacts(), 0, 'una segunda pasada no toca nada');
  // Una escritura cortada, sin salto final: el mensaje siguiente no se pega a ella.
  fs.appendFileSync(file, '{"at":"2026');
  assert.equal((await send({ ...valid, name: 'Dora' }, { ip: '198.51.100.78' })).status, 201);
  assert.equal((await readContacts())[0].name, 'Dora');
});

test('el correo de contacto va al taller, responde al cliente y escapa el HTML', () => {
  const message = buildContactEmail({ ...valid, name: '<script>alert(1)</script>' }, config);
  assert.equal(message.to, 'taller@prueba.test');
  assert.deepEqual(message.replyTo, { name: '<script>alert(1)</script>', address: 'ana@prueba.test' });
  assert.match(message.text, /Tengo dos perros/);
  assert.doesNotMatch(message.html, /<script>/);
  assert.match(message.html, /&lt;script&gt;/);
});

test('la alerta al taller nombra el problema y escapa el detalle', () => {
  const noCredits = buildProviderAlertEmail('sin-creditos', 'código 2010 <b>', config);
  assert.equal(noCredits.to, 'taller@prueba.test');
  assert.equal(noCredits.subject, 'Tripo se quedó sin créditos · AMIGUITO 3D');
  assert.match(noCredits.text, /Recarga créditos/);
  assert.match(noCredits.html, /código 2010 &lt;b&gt;/);
  assert.match(buildProviderAlertEmail('clave-invalida', '', config).text, /TRIPO_API_KEY/);
  assert.match(buildProviderAlertEmail('caido', '', config).subject, /no responde/);
  assert.equal(buildProviderAlertEmail('otro', '', config), null);
});

test('el aviso por Tripo sale una vez cada 6 horas por tipo y solo por créditos o clave', () => {
  const kinds = [];
  const fakeSend = async (kind) => {
    kinds.push(kind);
    return { configured: false };
  };
  const hour = 60 * 60 * 1000;
  const start = Date.now() + 100 * hour; // lejos de cualquier aviso anterior de este proceso
  assert.equal(alertShop({ code: 2010, message: 'x' }, start, fakeSend), true);
  assert.equal(alertShop({ code: 2010, message: 'x' }, start + hour, fakeSend), false);
  assert.equal(alertShop({ code: 1002, message: 'x' }, start + hour, fakeSend), true);
  assert.equal(alertShop({ code: 2, message: 'x' }, start + 2 * hour, fakeSend), false);
  assert.equal(alertShop({ code: 2008, message: 'fotos' }, start, fakeSend), false);
  assert.equal(alertShop(new Error('otro'), start, fakeSend), false);
  assert.equal(alertShop({ code: 2010, message: 'x' }, start + 6 * hour, fakeSend), true);
  assert.deepEqual(kinds, ['sin-creditos', 'clave-invalida', 'sin-creditos']);
});

test('el aviso por Tripo caído sale solo si falla sin respuesta por más de una hora seguida', () => {
  const kinds = [];
  const fakeSend = async (kind, detail) => {
    kinds.push(kind);
    assert.match(detail, /^Falla desde /);
    return { configured: false };
  };
  const hour = 60 * 60 * 1000;
  const start = Date.now() + 200 * hour;
  const down = () => new ProviderError('Tripo POST /task: sin respuesta');
  assert.equal(alertShop(down(), start, fakeSend), false, 'la primera falla no avisa');
  assert.equal(alertShop(down(), start + 0.5 * hour, fakeSend), false);
  providerWorked();
  assert.equal(alertShop(down(), start + 1.2 * hour, fakeSend), false, 'volvió entre medio: la cuenta parte de nuevo');
  assert.equal(alertShop(down(), start + 2.3 * hour, fakeSend), true);
  assert.equal(alertShop(down(), start + 3 * hour, fakeSend), false, 'no repite antes de 6 horas');
  // Un error con código de Tripo (por ejemplo fotos malas) no cuenta como caído.
  assert.equal(alertShop(new ProviderError('x', { code: 2008 }), start + 9 * hour, fakeSend), false);
  assert.deepEqual(kinds, ['caido']);
  providerWorked();
});

test('la ruta de salud detecta una carpeta donde no se puede escribir', async () => {
  assert.equal(await canWrite(path.join(dir, 'escribible')), true);
  const file = path.join(dir, 'soy-un-archivo');
  fs.writeFileSync(file, 'x');
  assert.equal(await canWrite(path.join(file, 'pedidos')), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'escribible')), [], 'no deja el archivo de prueba');
});

test('un 500 de Tripo con código en el cuerpo también cuenta como caído', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"code":1000,"message":"falla"}', { status: 500 }));
  const error = await tripo.startModel('i').catch((reason) => reason);
  const at = Date.now() + 300 * 60 * 60 * 1000; // lejos de los avisos de las otras pruebas
  const send = async () => ({ configured: true, sent: true });
  providerWorked();
  assert.equal(alertShop(error, at, send), false);
  assert.equal(alertShop(error, at + 61 * 60 * 1000, send), true);
  providerWorked();
});
