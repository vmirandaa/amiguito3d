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
process.env.TURNSTILE_SITE_KEY = ' '; // con las claves en .env, no se llama a Cloudflare
const { handleGenerate, handleAgain, handleChoose, handleStatus, tasks } = await import('../lib/previews.mjs');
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
    // También si entra otra visita mientras el servicio falla.
    const [mine] = await Promise.all([
      generate(undefined, undefined, ip),
      generate(undefined, undefined, '198.51.100.8')
    ]);
    assert.equal(mine, 502);
    assert.equal(await generate(undefined, undefined, ip), 502);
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

test('una subida que no termina se corta a los 2 minutos: libera su turno y le cuenta a esa conexión', async (t) => {
  const { PREVIEW_DAILY_BUDGET: budget } = process.env;
  Object.assign(process.env, { PREVIEW_LIMIT_PER_HOUR: '1', PREVIEW_DAILY_BUDGET: '0' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  try {
    // Tres envíos a goteo ocupan los tres turnos: mandan un pedazo y no siguen.
    const slow = [1, 2, 3].map((n) => {
      const request = new Readable({ read() {} });
      request.push('--x\r\n');
      request.headers = {
        'content-type': 'multipart/form-data; boundary=x',
        'x-amiguito-pass': issuePass(Date.now() - 10_000)
      };
      request.socket = { remoteAddress: '192.0.2.' + n };
      const result = handleGenerate(request, { writeHead() {}, end() {} }).then(
        () => 'terminó',
        (error) => error.message
      );
      return { request, result };
    });
    let waiting = null;
    const next = generate(undefined, undefined, '192.0.2.9').then((status) => (waiting = status));
    await settle();
    t.mock.timers.tick(119_000);
    await settle();
    assert.ok(slow.every(({ request }) => !request.destroyed));
    assert.equal(waiting, null, 'la cuarta espera su turno');
    t.mock.timers.tick(1000);
    for (const { request, result } of slow) {
      assert.match(await result, /demasiado lenta/);
      assert.ok(request.destroyed);
    }
    t.mock.timers.reset();
    assert.equal(await next, 502, 'con el turno libre, la que esperaba llega al servicio 3D');
    // Goteando gastó su intento: si no, podría ocupar los turnos toda la noche sin costo.
    assert.equal(await generate(undefined, undefined, '192.0.2.1'), 429);
  } finally {
    delete process.env.PREVIEW_LIMIT_PER_HOUR;
    process.env.PREVIEW_DAILY_BUDGET = budget;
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

// Llama a un manejador de una vista previa y devuelve { status, body }.
async function call(handler, id, body = {}, ip = '203.0.113.251') {
  const request = body instanceof Readable ? body : Readable.from([Buffer.from(JSON.stringify(body))]);
  request.headers = {};
  request.socket = { remoteAddress: ip };
  const response = { writeHead: (status) => (response.status = status), end: (text) => (response.text = text) };
  if (handler === handleStatus) await handler(id, response);
  else await handler(id, request, response);
  return { status: response.status, body: JSON.parse(response.text) };
}
// Un Tripo que responde con `answer(ruta)`; con el tope diario apagado mientras dura `work`.
async function withService(answer, work) {
  const service = http.createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    await answer(request.url, response, 'http://127.0.0.1:' + service.address().port);
  });
  await listen(service);
  Object.assign(process.env, {
    TRIPO_API_BASE: 'http://127.0.0.1:' + service.address().port,
    PREVIEW_DAILY_BUDGET: '0'
  });
  try {
    await work();
  } finally {
    Object.assign(process.env, { TRIPO_API_BASE: 'http://127.0.0.1:9', PREVIEW_DAILY_BUDGET: '1' });
    service.close();
  }
}
const readyTask = (id) => {
  const image = { imagePath: 'a.png', imageTaskId: 'vieja', options: {} };
  tasks.set(id, {
    ...image,
    state: 'done',
    ref: { fileToken: 'f', taskId: 'vieja' },
    attempts: 1,
    options: {},
    imageOptions: {},
    images: [image],
    chosen: 0,
    photoDir: process.env.ORDERS_DIR,
    createdAt: Date.now()
  });
  return tasks.get(id);
};

test('consultar el avance mientras se pide "otra" no la confunde con la anterior; si la nueva falla, la buena sigue lista', async () => {
  let accept;
  let result = { status: 'success' };
  await withService(
    async (url, response, base) => {
      if (url.endsWith('.png')) return response.end('imagen nueva');
      if (url.includes('image-to-image')) await new Promise((resolve) => (accept = resolve));
      const data = url.includes('image-to-image')
        ? { task_id: 'nueva' }
        : { ...result, output: { generated_image: base + '/i.png', image_url: base + '/i.png' } };
      response.end(JSON.stringify({ code: 0, data }));
    },
    async () => {
      const task = readyTask('consulta');
      const asking = call(handleAgain, 'consulta');
      while (!accept) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal((await call(handleStatus, 'consulta')).body.status, 'waiting');
      accept();
      assert.equal((await asking).status, 202);
      assert.equal(task.state, 'waiting');
      result = { status: 'failed' };
      assert.equal((await call(handleStatus, 'consulta')).body.status, 'failed', 'quien la pidió se entera');
      const later = (await call(handleStatus, 'consulta')).body;
      assert.deepEqual([later.status, later.images.length, later.attempts], ['done', 1, 2], 'al recargar, la buena');
      tasks.delete('consulta');
    }
  );
});

test('"otra vista previa": máximo 3, respeta el tope del sitio, y si el servicio falla no le cuenta a la conexión', async () => {
  await withService(
    (url, response) => {
      response.statusCode = 500;
      response.end(JSON.stringify({ code: 1000, message: 'falla interna' }));
    },
    async () => {
      const task = readyTask('topes');
      for (let i = 0; i < 8; i += 1) assert.equal((await call(handleAgain, 'topes')).status, 502, 'intento ' + i);
      task.attempts = 3;
      assert.match((await call(handleAgain, 'topes')).body.error, /Ya generaste 3/);
      task.attempts = 1;
      process.env.PREVIEW_DAILY_BUDGET = '1'; // ya usado por las pruebas de arriba
      assert.equal((await call(handleAgain, 'topes', {}, '203.0.113.252')).status, 429);
      tasks.delete('topes');
    }
  );
});

test('una respuesta de Tripo cortada a la mitad es una falla del servicio, no un error 500', async () => {
  await withService(
    (url, response) => {
      response.writeHead(200, { 'content-length': '500' });
      response.write('{"code":');
      setTimeout(() => response.destroy(), 50);
    },
    async () => {
      readyTask('cortada');
      assert.equal((await call(handleAgain, 'cortada')).status, 502);
      tasks.delete('cortada');
    }
  );
});

test('elegir otra imagen: no se puede si la reserva partió mientras llegaba el envío; con un pago abierto se dice', async () => {
  const task = readyTask('elegir');
  const body = new Readable({ read() {} });
  const choosing = call(handleChoose, 'elegir', body);
  task.ordering = Promise.resolve();
  body.push('{"index":0}');
  body.push(null);
  assert.equal((await choosing).status, 409);
  delete task.ordering;
  task.pending = { code: 'F-00000000' };
  assert.match((await call(handleChoose, 'elegir', { index: 0 })).body.error, /pago abierto en Webpay/);
  task.pending = null;
  assert.equal((await call(handleChoose, 'elegir', { index: 0 })).status, 200);
  tasks.delete('elegir');
});
