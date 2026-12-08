// Ruta de salud (/api/health) para el monitoreo (UptimeRobot u otro): dice si el servidor responde, si el servicio 3D
// está configurado y si se pueden guardar reservas. No incluye rutas, claves ni datos.
import fs from 'node:fs';
import path from 'node:path';
import { ORDERS_DIR, provider } from './config.mjs';
import { sendJson } from './http.mjs';

// Se prueba escribiendo y borrando un archivo: en Windows los permisos de carpeta no siempre lo anticipan.
export async function canWrite(dir) {
  const probe = path.join(dir, '.salud-' + process.pid + '.tmp');
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(probe, 'ok');
    await fs.promises.rm(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

export async function handleHealth(request, response) {
  sendJson(response, 200, { ok: true, ready: provider.configured(), writable: await canWrite(ORDERS_DIR) });
}
