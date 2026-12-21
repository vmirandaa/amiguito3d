// Ayudas de las pruebas que levantan el sitio real (test/e2e, webpay, admin-ui y creator-ui). Va en tools/ y no en
// test/: node --test correría como prueba cualquier archivo de esa carpeta.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const READY = 'AMIGUITO 3D disponible';

// Arranca node server.mjs con `env` y espera hasta 5 s a que diga que está disponible. Devuelve { log, stop }:
// log junta todo lo que imprime (algunas pruebas lo revisan) y stop lo apaga y borra sus fotos temporales (PHOTO_TMP
// de lib/config.mjs: cortado en seco, el servidor no alcanza a limpiarlas). Si no arranca, lo apaga y lanza.
export async function startSite(env) {
  const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const site = {
    log: '',
    stop: async () => {
      await stopProcess(child);
      fs.rmSync(path.join(os.tmpdir(), 'amiguito-photos-' + env.PORT), { recursive: true, force: true });
    }
  };
  child.stdout.on('data', (chunk) => (site.log += chunk));
  child.stderr.on('data', (chunk) => (site.log += chunk));
  for (let i = 0; i < 50 && !site.log.includes(READY); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  if (!site.log.includes(READY)) {
    await site.stop();
    throw new Error('el servidor no arrancó:\n' + site.log);
  }
  return site;
}
// Lo termina y espera a que salga. Terminado por señal, exitCode queda en null: se mira también signalCode.
async function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await exited;
}

// Edge viene con Windows; si no está, Chrome. Sin ninguno devuelve null y la prueba se salta.
export async function launchBrowser() {
  const { chromium } = await import('playwright-core');
  for (const channel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel });
    } catch {
      /* se prueba el siguiente */
    }
  }
  return null;
}
