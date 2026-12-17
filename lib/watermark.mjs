// Marca de agua de las vistas previas que ve el cliente (creador y Mi pedido): el logo semitransparente, inclinado y
// repetido sobre toda la imagen, grabado en el archivo que se envía. Así una copia o una captura lleva la marca.
// El archivo guardado queda limpio: el taller lo ve sin marca en el panel y el 3D se pide a Tripo desde su tarea.
// Se usa el logo (una imagen) y no un texto: en el hosting pueden faltar las fuentes y la marca saldría vacía.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { ROOT } from './config.mjs';
import { SECURITY_HEADERS } from './http.mjs';

const LOGO = path.join(ROOT, 'assets', 'images', 'logo-temporal.webp');
// Una baldosa por ancho de imagen (las vistas previas suelen medir siempre lo mismo).
const tiles = new Map();

// También la usa tools/marca/render.mjs para la capa del 3D (assets/images/marca-agua.png), que no se puede grabar.
export async function tileFor(width) {
  if (tiles.has(width)) return tiles.get(width);
  const logoWidth = Math.max(60, Math.round(width * 0.26));
  const gap = Math.round(logoWidth * 0.35);
  const transparent = { r: 0, g: 0, b: 0, alpha: 0 };
  const logo = await sharp(LOGO)
    .resize({ width: logoWidth })
    .ensureAlpha()
    // Solo el canal de transparencia: el logo queda al 32 %.
    .linear([1, 1, 1, 0.32], [0, 0, 0, 0])
    .png()
    .toBuffer();
  const tile = await sharp(logo)
    .rotate(-24, { background: transparent })
    .extend({ top: gap, bottom: gap, left: gap, right: gap, background: transparent })
    .png()
    .toBuffer();
  tiles.set(width, tile);
  return tile;
}

// La imagen con la marca grabada, en WebP (en PNG pesaba el doble que la original).
export async function watermark(filePath) {
  const image = sharp(filePath);
  const { width } = await image.metadata();
  return image
    .composite([{ input: await tileFor(width), tile: true }])
    .webp({ quality: 85 })
    .toBuffer();
}

// Envía la imagen con marca. false si el archivo no existe (quien llama responde 404).
export async function sendWatermarked(response, filePath) {
  if (!fs.existsSync(filePath)) return false;
  const body = await watermark(filePath);
  response.writeHead(200, {
    'content-type': 'image/webp',
    'content-length': body.length,
    'cache-control': 'private, no-store',
    ...SECURITY_HEADERS
  });
  response.end(body);
  return true;
}
