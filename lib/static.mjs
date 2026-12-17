// Archivos del sitio (páginas, estilos, scripts, imágenes). Nunca entrega los del servidor ni las reservas.
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { ROOT, ORDERS_DIR } from './config.mjs';
import { sendJson, SECURITY_HEADERS, contentSecurityPolicy, streamFile } from './http.mjs';

function contentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return (
    {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.webp': 'image/webp',
      '.glb': 'model/gltf-binary',
      '.woff2': 'font/woff2',
      '.txt': 'text/plain; charset=utf-8'
    }[extension] || 'application/octet-stream'
  );
}
// Comprimidos una vez por archivo y versión: el sitio es chico (menos de 1 MB de texto y la figura de muestra).
// Las fotos (jpg, webp, png) ya vienen comprimidas y no se tocan.
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg', '.glb', '.txt']);
const ENCODERS = {
  br: promisify((data, done) =>
    zlib.brotliCompress(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }, done)
  ),
  gzip: promisify(zlib.gzip)
};
const compressedCache = new Map();
// "br, gzip;q=0.8" → br. Un formato con q=0 es que el navegador no lo quiere.
function pickEncoding(acceptEncoding) {
  const accepted = String(acceptEncoding || '')
    .toLowerCase()
    .split(',')
    .map((part) => part.split(';').map((piece) => piece.trim()))
    .filter(([, weight]) => !/^q=0(\.0*)?$/.test(weight ?? ''))
    .map(([name]) => name);
  return ['br', 'gzip'].find((name) => accepted.includes(name));
}
async function compressed(filePath, mtimeMs, encoding, data) {
  const key = encoding + ' ' + filePath;
  const cached = compressedCache.get(key);
  if (cached && cached.mtimeMs === mtimeMs) return cached.body;
  const body = await ENCODERS[encoding](data ?? (await fs.promises.readFile(filePath)));
  compressedCache.set(key, { mtimeMs, body });
  return body;
}
// Página no encontrada: a un navegador se le muestra 404.html (la misma que usa GitHub Pages); al resto, JSON.
async function notFound(response, wantsHtml) {
  if (wantsHtml) {
    try {
      // Con la base escrita en el HTML, el navegador pide el logo y la foto en la raíz desde el principio. La que agrega
      // el script de 404.html (para GitHub Pages) llega tarde: antes se pedían en la subcarpeta y daban 404.
      const page = Buffer.from(
        (await fs.promises.readFile(path.join(ROOT, '404.html'), 'utf8')).replace('<head>', '<head>\n  <base href="/">')
      );
      response.writeHead(404, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': page.length,
        ...SECURITY_HEADERS,
        'content-security-policy': contentSecurityPolicy(page)
      });
      return response.end(page);
    } catch {
      /* sin 404.html: se responde en JSON */
    }
  }
  return sendJson(response, 404, { error: 'No encontrado.' });
}
// Solo se publica lo que usa el sitio: las páginas y el favicon de la raíz, y estas carpetas. Todo lo demás
// (servidor, .env, pedidos, scss, node_modules…) queda fuera sin tener que nombrarlo.
// En minúsculas porque Windows y macOS abren "Pedidos" aunque se pida "pedidos".
const PUBLIC_FOLDERS = ['assets', 'css', 'data', 'js'];
const ORDERS_PATH = path.relative(ROOT, ORDERS_DIR).toLowerCase();
function isPublic(relativePath) {
  // Las reservas nunca se entregan, aunque ORDERS_DIR apunte dentro de una carpeta pública.
  if (relativePath === ORDERS_PATH || relativePath.startsWith(ORDERS_PATH + path.sep)) return false;
  const [top, ...rest] = relativePath.split(path.sep);
  return rest.length
    ? PUBLIC_FOLDERS.includes(top)
    : top.endsWith('.html') || top === 'favicon.svg' || top === 'robots.txt';
}
export async function serveStatic(urlPath, response, wantsHtml = false, ifModifiedSince = '', acceptEncoding = '') {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    return sendJson(response, 400, { error: 'Ruta no válida.' });
  }
  if (decoded === '/') decoded = '/index.html';
  // En Windows, "archivo::$DATA" abre el archivo y se saltaría la lista de abajo; ninguna dirección del sitio lleva ":".
  if (decoded.includes(':')) return notFound(response, wantsHtml);
  const filePath = path.resolve(ROOT, '.' + decoded);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep))
    return sendJson(response, 403, { error: 'Ruta no permitida.' });
  if (!isPublic(path.relative(ROOT, filePath).toLowerCase())) return notFound(response, wantsHtml);
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) return notFound(response, wantsHtml);
    // no-cache: el navegador guarda el archivo pero pregunta antes de usarlo. Sin esto, tras publicar un cambio
    // podía seguir con el JS viejo junto a páginas nuevas. Si no cambió, la respuesta es un 304 sin contenido.
    // Se compara por igualdad: un archivo publicado puede conservar una fecha anterior a la copia del navegador.
    const lastModified = new Date(Math.floor(stat.mtimeMs / 1000) * 1000);
    // Las letras casi nunca cambian: se guardan una semana sin preguntar, así no se ve otra letra al recargar.
    // shortcut: si cambias una letra, ponle otro nombre al archivo (o espera una semana a que lo pidan de nuevo).
    const caching = {
      'cache-control': filePath.endsWith('.woff2') ? 'public, max-age=604800' : 'no-cache',
      'last-modified': lastModified.toUTCString(),
      vary: 'accept-encoding'
    };
    if (!filePath.endsWith('.html') && Date.parse(ifModifiedSince) === lastModified.getTime()) {
      response.writeHead(304, { ...caching, ...SECURITY_HEADERS });
      return response.end();
    }
    const headers = {
      'content-type': contentType(filePath),
      'content-length': stat.size,
      ...caching,
      ...SECURITY_HEADERS
    };
    // Las páginas se leen enteras para calcular la política con los hashes de sus scripts en línea.
    const page = filePath.endsWith('.html') ? await fs.promises.readFile(filePath) : null;
    if (page) headers['content-security-policy'] = contentSecurityPolicy(page);
    const encoding =
      stat.size > 1024 && COMPRESSIBLE.has(path.extname(filePath).toLowerCase()) && pickEncoding(acceptEncoding);
    if (encoding) {
      const body = await compressed(filePath, stat.mtimeMs, encoding, page);
      response.writeHead(200, { ...headers, 'content-length': body.length, 'content-encoding': encoding });
      return response.end(body);
    }
    if (page) {
      response.writeHead(200, headers);
      return response.end(page);
    }
    response.writeHead(200, headers);
    streamFile(filePath, response);
  } catch {
    notFound(response, wantsHtml);
  }
}
