// Genera las imágenes de la marca desde sus páginas en tools/marca/ con Chrome o Edge sin ventana:
//   node tools/marca/render.mjs
// Salidas: assets/images/og-image.png (1200×630) y assets/images/apple-touch-icon.png (180×180).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const browsers = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome'
];
const browser = browsers.find((file) => fs.existsSync(file));
if (!browser) throw new Error('No encontré Chrome ni Edge para generar las imágenes.');

for (const [page, out, size] of [
  ['og-image.html', 'assets/images/og-image.png', '1200,630'],
  ['apple-touch-icon.html', 'assets/images/apple-touch-icon.png', '180,180']
]) {
  execFileSync(browser, [
    '--headless',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--allow-file-access-from-files',
    '--virtual-time-budget=3000',
    '--window-size=' + size,
    '--screenshot=' + path.join(root, out),
    pathToFileURL(path.join(here, page)).href
  ]);
  console.log('Lista: ' + out);
}

// Marca de agua del 3D: la misma baldosa que se graba en la vista previa 2D, para una imagen de 1000 px de ancho.
// Si cambia su ancho, ajustar el tamaño en @mixin watermark-layer (scss/_mixins.scss): ancho / 10 = %.
const { tileFor } = await import('../../lib/watermark.mjs');
const tile = await tileFor(1000);
fs.writeFileSync(path.join(root, 'assets/images/marca-agua.png'), tile);
console.log('Lista: assets/images/marca-agua.png');
