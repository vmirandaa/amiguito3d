// Utilidades para responder y leer solicitudes, y para frenar intentos repetidos.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { createHash } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { turnstileConfig } from './turnstile.mjs';
import { webpayFormOrigin } from './webpay.mjs';

// Cabeceras de seguridad de todas las respuestas. Se permite enmarcar solo desde el mismo sitio (para otros sitios
// equivale a DENY, contra el "clickjacking"); el sitio no usa cámara, micrófono, ubicación ni pagos del navegador.
export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'SAMEORIGIN',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
};
// Política de contenido de una página: sus scripts en línea (modo oscuro, base de 404.html) se autorizan por su hash,
// así que si alguien cambia uno, el hash se recalcula solo. Las fuentes son del propio sitio. model-viewer también es copia propia
// (assets/vendor/); arma texturas con blob:/data: y, si un modelo viene comprimido con Draco o Basis, descarga su
// decodificador de www.gstatic.com con fetch y lo corre en un worker blob:. Por eso gstatic va solo en connect-src y
// acotado a esas dos carpetas: en script-src habría permitido cargar cualquier script viejo publicado ahí.
export function contentSecurityPolicy(html) {
  const hashes = [...String(html).matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(
    // El navegador convierte los saltos de línea de Windows (CRLF) en LF antes de calcular el hash.
    ([, code]) => "'sha256-" + createHash('sha256').update(code.replace(/\r\n?/g, '\n')).digest('base64') + "'"
  );
  // Turnstile carga un script y un marco de Cloudflare; sin él, no se permite ninguno.
  const cloudflare = turnstileConfig() ? ' https://challenges.cloudflare.com' : '';
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval' " + hashes.join(' ') + cloudflare,
    "frame-src 'self'" + cloudflare,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    "connect-src 'self' data: blob: https://www.gstatic.com/draco/ https://www.gstatic.com/basis-universal/",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    // Para ir a pagar, el navegador envía un formulario a Webpay (ver webpayFormOrigin).
    ("form-action 'self' " + webpayFormOrigin()).trim(),
    "frame-ancestors 'self'"
  ].join('; ');
}

export function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...SECURITY_HEADERS
  });
  response.end(body);
}
// Envía un archivo del disco (modelo o foto). Devuelve false si el archivo no existe, para que quien llama responda.
export async function sendFile(response, filePath, type, extraHeaders = {}) {
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return false;
  }
  response.writeHead(200, {
    'content-type': type,
    'content-length': stat.size,
    'cache-control': 'private, no-store',
    ...extraHeaders,
    ...SECURITY_HEADERS
  });
  streamFile(filePath, response);
  return true;
}
// Envía un archivo ya anunciado con writeHead. Si se borra a mitad de camino (retención de fotos, limpieza de
// vistas previas), corta esa respuesta sin botar el servidor: con .pipe() el error quedaba sin atrapar.
export function streamFile(filePath, response) {
  pipeline(fs.createReadStream(filePath), response, () => {});
}

export async function readRequestBody(request, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > limit) throw Object.assign(new Error('La solicitud supera el tamaño permitido.'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
// JSON pequeño (ingreso, seguimiento, cambio de estado, notas del panel). Devuelve null si no se puede leer
// o si supera `limit` bytes.
export async function readSmallJson(request, limit = 2 * 1024) {
  try {
    return JSON.parse((await readRequestBody(request, limit)).toString('utf8'));
  } catch {
    return null;
  }
}
export async function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}
// Se escribe aparte y se reemplaza de una vez: un corte a mitad de camino no deja el archivo incompleto.
// En Windows, reemplazar un archivo que otra lectura tiene abierto falla con EPERM (en Linux no): se reintenta un
// momento. Sin esto, un guardado que coincidía con una lectura se perdía (por ejemplo, el 3D recién pedido de una
// reserva, que entonces se pedía de nuevo).
export async function writeFileAtomic(filePath, text) {
  await fs.promises.writeFile(filePath + '.tmp', text, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fs.promises.rename(filePath + '.tmp', filePath);
    } catch (error) {
      // Hasta 20 intentos, cada vez con más espera (alrededor de 1 s en total).
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 19) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5 * (attempt + 1)));
    }
  }
}
// Cambia un archivo JSON con `change(datos)`, que lo modifica en el lugar y devuelve lo que se quiera devolver.
// Los cambios de un mismo archivo van en fila: dos casi juntos no se pisan. Solo un archivo que no existe se toma
// como vacío; uno dañado se deja como está y el cambio falla (reemplazarlo borraría todo lo demás que guardaba).
const fileQueues = new Map();
export function updateJsonFile(filePath, change) {
  const run = (fileQueues.get(filePath) || Promise.resolve()).then(async () => {
    let data = {};
    try {
      data = JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('No se pudo leer ' + filePath + ': ' + error.message);
    }
    const result = change(data);
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await writeFileAtomic(filePath, JSON.stringify(data, null, 2));
    return result;
  });
  fileQueues.set(
    filePath,
    run.catch(() => {})
  );
  return run;
}

// Dirección del visitante. Detrás de un servicio de hosting (Render, Railway…) todas las visitas llegan desde
// el mismo intermediario: con TRUST_PROXY=true se usa la dirección real que ese intermediario informa.
// Es la última de X-Forwarded-For: la agrega el intermediario; las anteriores las puede inventar el visitante.
// Quién es el visitante, para los límites por visitante (nunca se guarda en disco).
export function clientIp(request) {
  if (process.env.TRUST_PROXY === 'true') {
    const forwarded = String(request.headers['x-forwarded-for'] || '')
      .split(',')
      .pop()
      .trim();
    if (forwarded) return visitorKey(forwarded);
  }
  return visitorKey(request.socket.remoteAddress || 'desconocida');
}
// Una conexión IPv6 recibe un bloque /64 entero y puede cambiar de dirección dentro de él sin costo: se cuenta
// el bloque, no la dirección. Las IPv4 (también escritas como ::ffff:1.2.3.4) quedan tal cual.
export function visitorKey(ip) {
  if (!isIPv6(ip) || /^::ffff:\d/i.test(ip)) return ip.replace(/^::ffff:/i, '');
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return (
    groups
      .slice(0, 4)
      .map((group) => group.replace(/^0+(?=.)/, ''))
      .join(':') + '::/64'
  );
}
export function readCookie(request, name) {
  for (const part of String(request.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

// Intentos fallidos por dirección en los últimos 15 minutos (ingreso al panel, seguimiento).
// Olvida los intentos viejos de todas las direcciones, para que la lista no crezca sin fin.
export function tooManyFailures(map, ip, limit) {
  forgetOlderThan(map, Date.now() - 15 * 60 * 1000);
  return (map.get(ip)?.length || 0) >= limit;
}
// Deja en cada lista solo los momentos posteriores a `since`; borra las listas que quedan vacías.
export function forgetOlderThan(map, since) {
  for (const [key, times] of map) {
    const recent = times.filter((time) => time > since);
    if (recent.length) map.set(key, recent);
    else map.delete(key);
  }
}
export function noteFailure(map, ip) {
  const list = map.get(ip) || [];
  list.push(Date.now());
  map.set(ip, list);
}
// Quita el último intento anotado: para límites que anotan antes de saber si fue un fallo.
export function forgiveFailure(map, ip) {
  const list = map.get(ip);
  list?.pop();
  if (list && !list.length) map.delete(ip);
}
