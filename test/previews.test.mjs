// Prueba del tope diario de vistas previas, que protege los créditos del servicio 3D. Se corre con: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';

// Un servicio 3D "configurado" que apunta a una dirección donde no hay nada: nunca gasta créditos reales.
process.env.TRIPO_API_KEY = 'prueba';
process.env.TRIPO_API_BASE = 'http://127.0.0.1:9';
process.env.PREVIEW_DAILY_BUDGET = '1';
process.env.PORT = '0';
const { handleGenerate } = await import('../lib/previews.mjs');
const { issuePass } = await import('../lib/pass.mjs');
const { photoType } = await import('../lib/previews.mjs');
// El comienzo de un JPG: el servidor revisa los primeros bytes, no el tipo que dice el navegador.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const jpeg = (size = 0) => Buffer.concat([JPEG, Buffer.alloc(size)]);

// Una solicitud de vista previa con una foto, como la que envía el creador.
async function generate(type = 'image/jpeg', photo = jpeg()) {
  const form = new FormData();
  form.append('images', new Blob([photo], { type }), 'foto.jpg');
  form.append('image_label', 'Front');
  form.append('tail', 'visible');
  const encoded = new Request('http://prueba/', { method: 'POST', body: form });
  const request = Readable.from([Buffer.from(await encoded.arrayBuffer())]);
  request.headers = {
    'content-type': encoded.headers.get('content-type'),
    'x-amiguito-pass': issuePass(Date.now() - 10_000)
  };
  request.socket = { remoteAddress: '203.0.113.' + Math.floor(Math.random() * 200) };
  const response = { writeHead: (status) => (response.status = status), end() {} };
  // Sin servicio 3D real, la que pasa los límites termina en error: lo que importa es cuántas pasan.
  await handleGenerate(request, response).catch(() => {});
  return response.status;
}

test('con el tope en 1, de dos solicitudes simultáneas solo una pasa', async () => {
  const statuses = await Promise.all([generate(), generate()]);
  assert.equal(statuses.filter((status) => status === 429).length, 1);
});

test('un envío rechazado (formato malo, servicio caído) devuelve el cupo', async () => {
  // Con el tope en 1: si el rechazo gastara cupo, la siguiente sería 429.
  assert.equal(await generate('text/plain', 'no soy una foto'), 400);
  assert.notEqual(await generate(), 429);
  assert.notEqual(await generate(), 429, 'el servicio no respondió: tampoco gasta cupo');
});

test('una foto se reconoce por sus primeros bytes, no por el tipo que declara el navegador', async () => {
  const blob = (bytes) => new Blob([Buffer.from(bytes)]);
  assert.equal(await photoType(blob(JPEG)), 'image/jpeg');
  assert.equal(await photoType(blob([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png');
  assert.equal(await photoType(new Blob(['RIFF', Buffer.alloc(4), 'WEBPVP8 '])), 'image/webp');
  assert.equal(await photoType(new Blob(['<html>hola</html>'])), '');
  assert.equal(await photoType(new Blob(['RIFF', Buffer.alloc(4), 'WAVE'])), '', 'un audio no es WEBP');
  assert.equal(await photoType(new Blob([])), '');
  // Un archivo de texto que dice ser JPG se rechaza.
  assert.equal(await generate('image/jpeg', 'no soy una foto'), 400);
});

test('con el servicio 3D caído (sin respuesta) se responde 502 con un mensaje para el cliente, no 500', async () => {
  // TRIPO_API_BASE apunta a un puerto donde no hay nada: fetch falla antes de recibir respuesta.
  assert.equal(await generate(), 502);
});

test('una foto de más de 5 MB se rechaza con 413; una de 4 MB pasa el límite de peso', async () => {
  assert.equal(await generate('image/jpeg', jpeg(6 * 1024 * 1024)), 413);
  // Llega hasta el servicio 3D (caído en esta prueba): 502, no 413.
  assert.equal(await generate('image/jpeg', jpeg(4 * 1024 * 1024)), 502);
});

test('se procesan como máximo 3 subidas a la vez; las demás esperan su turno y también empiezan', async () => {
  // Un servicio 3D de prueba que cuenta cuántas fotos recibe al mismo tiempo y tarda un poco en cada una.
  let now = 0;
  let most = 0;
  const service = http.createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    now += 1;
    most = Math.max(most, now);
    await new Promise((resolve) => setTimeout(resolve, 80));
    now -= 1;
    const data = request.url.endsWith('/files') ? { file_token: 'f' } : { task_id: 't' };
    response.end(JSON.stringify({ code: 0, data }));
  });
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  Object.assign(process.env, {
    TRIPO_API_BASE: 'http://127.0.0.1:' + service.address().port,
    PREVIEW_DAILY_BUDGET: '0'
  });
  try {
    const statuses = await Promise.all(Array.from({ length: 7 }, () => generate()));
    assert.deepEqual(statuses, Array(7).fill(202));
    assert.ok(most <= 3, 'llegaron ' + most + ' a la vez');
  } finally {
    Object.assign(process.env, { TRIPO_API_BASE: 'http://127.0.0.1:9', PREVIEW_DAILY_BUDGET: '1' });
    service.close();
  }
});
