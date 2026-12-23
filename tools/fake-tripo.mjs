// Simulador de la API v3 de Tripo para probar la vista previa y la reserva sin gastar créditos.
// Imita lo que usa providers/tripo.mjs: POST /v3/files, POST /v3/generation/image-to-image (vista previa 2D),
// POST /v3/generation/image-to-model (el 3D desde la tarea de la imagen o desde una imagen subida), GET /v3/tasks/{id}
// y GET /v3/account/balance (el saldo). La imagen "lista" es
// assets/images/vista-previa-muestra.png y el modelo, assets/models/sample-figure.glb.
// Una instrucción (prompt) que contenga "FALLA" hace que esa tarea termine en error.
// Claves especiales: "clave-mala" → 401 (código 1002); "sin-creditos" → 403 al crear la tarea (código 2010).
// Una tarea de imagen borrada de `fake.tasks` simula una vencida (Tripo las guarda 7 días): el 3D responde 2006.
//
// Por línea de comandos:
//   node tools/fake-tripo.mjs [puerto]          solo el simulador (por defecto 4399)
//   node tools/fake-tripo.mjs --site [puerto]   el simulador y el sitio (npm run dev:fake), con clave simulada
// DEMORA_MS fija cuánto tarda cada tarea en quedar lista (por defecto 8000).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startFakeWebpay, webpayEnv } from './fake-webpay.mjs';
import { listen } from './ports.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE_GLB = path.join(ROOT, 'assets', 'models', 'sample-figure.glb');
const SAMPLE_PNG = path.join(ROOT, 'assets', 'images', 'vista-previa-muestra.png');

// Arranca el simulador. Devuelve { url, apiBase, server, close, forceKey }: `forceKey` permite a una prueba
// simular otra clave (por ejemplo "sin-creditos") sin reiniciar el sitio, que lee su clave al arrancar.
export function startFakeTripo({ port = 0, delayMs = Number(process.env.DEMORA_MS || 8000), log = () => {} } = {}) {
  const tasks = new Map();
  let files = 0;
  let made = 0; // ids de tarea: no se repiten aunque una prueba borre tareas (imagen vencida)
  const uploaded = new Set();
  const fake = { forceKey: '', tasks }; // tasks: para que las pruebas cuenten lo que se pidió
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const fail = (res, status, code, message) =>
    send(res, status, { code, status: 'error', message, request_id: 'req_simulado' });

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    if (req.method === 'GET' && req.url === '/modelo.glb') {
      res.writeHead(200, { 'content-type': 'model/gltf-binary' });
      return fs.createReadStream(SAMPLE_GLB).pipe(res);
    }
    if (req.method === 'GET' && req.url === '/vista.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return fs.createReadStream(SAMPLE_PNG).pipe(res);
    }
    const key = fake.forceKey || String(req.headers.authorization || '').replace(/^Bearer /, '');
    if (!key || key === 'clave-mala') return fail(res, 401, 1002, 'Authentication failed');

    if (req.method === 'GET' && req.url === '/v3/account/balance')
      return send(res, 200, { code: 0, data: { balance: key === 'sin-creditos' ? 0 : 1000, frozen: 0 } });
    if (req.method === 'POST' && req.url === '/v3/files') {
      const type = (raw.toString('latin1').match(/name="file"[^\r\n]*\r\nContent-Type: ([^\r\n]+)/i) || [])[1];
      if (!type) return fail(res, 400, 2003, 'Empty input file');
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(type))
        return fail(res, 400, 2004, 'Unsupported file type ' + type);
      files += 1;
      uploaded.add('file_' + files);
      log('subida file_' + files + ' ' + type + ' ' + raw.length + ' bytes');
      return send(res, 200, { code: 0, data: { file_token: 'file_' + files } });
    }
    const generation = req.url.match(/^\/v3\/generation\/(image-to-image|image-to-model)$/);
    if (req.method === 'POST' && generation) {
      let body;
      try {
        body = JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        return fail(res, 400, 1004, 'Invalid JSON');
      }
      log('tarea ' + req.url + ' ' + JSON.stringify(body));
      if (key === 'sin-creditos') return fail(res, 403, 2010, 'Insufficient credits');
      if (typeof body.input !== 'string') return fail(res, 400, 1004, 'input must be a string');
      const image = generation[1] === 'image-to-image';
      if (image && !body.prompt) return fail(res, 400, 1004, 'prompt is required');
      if (!image && !body.model) return fail(res, 400, 1004, 'model is required');
      // El 3D se pide con el id de una tarea de imagen ya lista o con el file_token de una imagen subida, como en la API real.
      if (!image && !uploaded.has(body.input) && tasks.get(body.input)?.type !== 'image_to_image')
        return fail(res, 400, 2006, 'Invalid input task');
      const id = 'tarea-' + (made += 1);
      tasks.set(id, {
        started: Date.now(),
        type: generation[1].replace(/-/g, '_'),
        fails: /FALLA/.test(body.prompt || '')
      });
      return send(res, 200, { code: 0, data: { task_id: id } });
    }
    const match = req.url.match(/^\/v3\/tasks\/(.+)$/);
    if (req.method === 'GET' && match) {
      const id = decodeURIComponent(match[1]);
      const task = tasks.get(id);
      if (!task) return fail(res, 404, 2001, 'Task not found');
      const elapsed = Date.now() - task.started;
      // El primer 20 % del tiempo en cola, luego "running" hasta cumplir la demora.
      const status =
        elapsed < delayMs * 0.2 ? 'queued' : elapsed < delayMs ? 'running' : task.fails ? 'failed' : 'success';
      const progress = status === 'success' ? 100 : Math.min(99, Math.round((elapsed / delayMs) * 100));
      const data = { task_id: id, type: task.type, status, progress };
      if (status === 'success')
        data.output =
          task.type === 'image_to_image'
            ? { generated_image_url: fake.url + '/vista.png' }
            : { model_url: fake.url + '/modelo.glb' };
      return send(res, 200, { code: 0, data });
    }
    fail(res, 404, 4001, 'Endpoint not found');
  });

  return listen(server, port).then((chosen) => {
    fake.url = 'http://127.0.0.1:' + chosen;
    fake.apiBase = fake.url + '/v3';
    fake.server = server;
    fake.close = () => new Promise((done) => server.close(() => done()));
    return fake;
  });
}

// Variables para que el sitio use el simulador: clave simulada (pisa la de .env, que nunca se lee) y sin correos.
// Un espacio en SMTP_PASS evita que .env lo llene (lib/config.mjs no pisa variables ya definidas) y queda vacío al recortarlo.
// Lo mismo con Webpay: con las claves del equipo, una reserva de prueba llamaría a Transbank.
export function siteEnv(fake, extra = {}) {
  return {
    ...process.env,
    TRIPO_API_KEY: 'simulada',
    TRIPO_API_BASE: fake.apiBase,
    SMTP_PASS: ' ',
    WEBPAY_COMMERCE_CODE: ' ',
    TURNSTILE_SITE_KEY: ' ',
    ...extra
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const withSite = args.includes('--site');
  const port = Number(args.find((arg) => /^\d+$/.test(arg)) ?? (withSite ? 0 : 4399));
  const fake = await startFakeTripo({ port, log: (line) => console.log('[tripo simulado] ' + line) });
  console.log('Tripo simulado en ' + fake.apiBase);
  if (withSite) {
    // Con el sitio va también un Webpay simulado: reservar lleva a su página de pago (sin cobros).
    const webpay = await startFakeWebpay({
      host: process.env.HOST || '127.0.0.1',
      log: (line) => console.log('[webpay simulado] ' + line)
    });
    // Puerto 4174 y reservas en una carpeta temporal: no choca con npm start (4173) ni con las reservas reales.
    const env = siteEnv(fake, {
      PORT: process.env.PORT || '4174',
      ORDERS_DIR: process.env.ORDERS_DIR || path.join(os.tmpdir(), 'amiguito-fake-pedidos'),
      ...webpayEnv(webpay)
    });
    console.log('Reservas de prueba en ' + env.ORDERS_DIR);
    const site = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env, stdio: 'inherit' });
    const stop = () => {
      site.kill();
      fake.close().then(() => process.exit(0));
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    site.on('exit', (code) => fake.close().then(() => process.exit(code ?? 0)));
  }
}
