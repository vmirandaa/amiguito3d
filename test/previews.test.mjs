// Prueba del tope diario de vistas previas, que protege los créditos del servicio 3D. Se corre con: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';
import { listen } from '../tools/ports.mjs';

// El registro de vistas previas va a una carpeta temporal: en pedidos/ inflaría el contador del panel.
process.env.ORDERS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-previas-'));
// El registro se escribe sin esperar: si la carpeta reaparece o está ocupada, no es un fallo de la prueba.
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
  fs.rmSync(process.env.ORDERS_DIR, { recursive: true, force: true, maxRetries: 3 });
});
// Un servicio 3D "configurado" que apunta a una dirección donde no hay nada: nunca gasta créditos reales.
process.env.TRIPO_API_KEY = 'prueba';
process.env.TRIPO_API_BASE = 'http://127.0.0.1:9';
process.env.PREVIEW_DAILY_BUDGET = '1';
process.env.PORT = '0';
const { handleGenerate, handleAgain, tasks } = await import('../lib/previews.mjs');
const { issuePass } = await import('../lib/pass.mjs');
const { photoType } = await import('../lib/previews.mjs');
// El comienzo de un JPG: el servidor revisa los primeros bytes, no el tipo que dice el navegador.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const jpeg = (size = 0) => Buffer.concat([JPEG, Buffer.alloc(size)]);

// Una solicitud de vista previa con una foto, como la que envía el creador.
async function generate(type = 'image/jpeg', photo = jpeg(), ip = '203.0.113.' + Math.floor(Math.random() * 200)) {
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
  request.socket = { remoteAddress: ip };
  const response = { writeHead: (status) => (response.status = status), end() {} };
  // Sin servicio 3D real, la que pasa los límites termina en error: lo que importa es cuántas pasan.
  await handleGenerate(request, response).catch(() => {});
  return response.status;
}

test('con el tope en 1, de dos solicitudes simultáneas solo una pasa', async () => {
  const statuses = await Promise.all([generate(), generate()]);
  assert.equal(statuses.filter((status) => status === 429).length, 1);
});

test('si falla el servicio 3D se devuelve el cupo; una foto que no sirve lo gasta', async () => {
  // Con una por hora para esta conexión: si el fallo gastara cupo, la siguiente sería 429.
  Object.assign(process.env, { PREVIEW_LIMIT_PER_HOUR: '1', PREVIEW_DAILY_BUDGET: '0' });
  const ip = '198.51.100.7';
  try {
    assert.equal(await generate(undefined, undefined, ip), 502);
    assert.equal(await generate(undefined, undefined, ip), 502, 'el servicio no respondió: no gasta cupo');
    // Si una foto inválida devolviera el cupo, subirla lenta a propósito ocuparía los turnos de subida gratis.
    assert.equal(await generate('text/plain', 'no soy una foto', ip), 400);
    assert.equal(await generate(undefined, undefined, ip), 429);
    // El cupo del sitio sí se devuelve: si no, envíos inválidos gratis lo agotarían para todos.
    process.env.PREVIEW_DAILY_BUDGET = '1';
    assert.equal(await generate('text/plain', 'no soy una foto'), 400);
    assert.equal(await generate(), 502);
  } finally {
    delete process.env.PREVIEW_LIMIT_PER_HOUR;
  }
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
  await listen(service);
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

// Pide otra vista previa de una tarea ya creada, como lo hace el creador.
async function again(id) {
  const request = Readable.from([Buffer.from('{}')]);
  request.headers = {};
  request.socket = { remoteAddress: '203.0.113.250' };
  const response = { writeHead: (status) => (response.status = status), end() {} };
  await handleAgain(id, request, response);
  return response.status;
}

test('dos "otra vista previa" simultáneas: solo una llega al servicio 3D y la otra espera', async () => {
  let calls = 0;
  const service = http.createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    calls += 1;
    response.end(JSON.stringify({ code: 0, data: { task_id: 't' } }));
  });
  await listen(service);
  Object.assign(process.env, {
    TRIPO_API_BASE: 'http://127.0.0.1:' + service.address().port,
    PREVIEW_DAILY_BUDGET: '0'
  });
  tasks.set('doble', { state: 'done', ref: { fileToken: 'f' }, attempts: 2, options: {}, createdAt: Date.now() });
  try {
    const statuses = await Promise.all([again('doble'), again('doble')]);
    assert.deepEqual(statuses.sort(), [202, 409]);
    assert.equal(calls, 1);
    assert.equal(tasks.get('doble').attempts, 3);
  } finally {
    Object.assign(process.env, { TRIPO_API_BASE: 'http://127.0.0.1:9', PREVIEW_DAILY_BUDGET: '1' });
    tasks.delete('doble');
    service.close();
  }
});

test('si "otra vista previa" falla partiendo de una fallida, la tarea sigue fallida (no "lista" sin imagen)', async () => {
  process.env.PREVIEW_DAILY_BUDGET = '0';
  tasks.set('fallida', { state: 'failed', ref: { fileToken: 'f' }, attempts: 1, options: {}, createdAt: Date.now() });
  try {
    // El servicio 3D no responde (puerto sin nada).
    assert.equal(await again('fallida'), 502);
    assert.equal(tasks.get('fallida').state, 'failed');
  } finally {
    process.env.PREVIEW_DAILY_BUDGET = '1';
    tasks.delete('fallida');
  }
});
