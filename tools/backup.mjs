// Respaldos de las reservas:
//   npm run backup                      copia ORDERS_DIR (pedidos/) a BACKUP_DIR/pedidos-AAAAMMDD-HHMM
//   npm run restore -- <carpeta>        vuelve a dejar un respaldo como ORDERS_DIR (antes respalda lo actual)
// Conserva los últimos BACKUP_KEEP respaldos (14 por defecto). No copia los .tmp (archivos a medio escribir).
// Detén el servidor antes de restaurar: si sigue corriendo, podría escribir encima.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { ROOT, ORDERS_DIR, envNumber } from '../lib/config.mjs';

const NAME = /^pedidos-\d{8}-\d{4}(-\d+)?$/;
const pad = (value) => String(value).padStart(2, '0');
function stamp(date) {
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes())
  );
}
// Los respaldos de la carpeta, del más antiguo al más nuevo (el nombre lleva la fecha, así que se ordenan por nombre).
function listBackups(backupDir) {
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

// Copia ordersDir a una carpeta nueva con fecha y borra los respaldos que sobran. Devuelve { folder, files, removed },
// { skipped } si no hay nada que respaldar o { error } si la carpeta de respaldos está dentro de la de reservas.
export async function backup({ ordersDir, backupDir, keep = 14, now = new Date() }) {
  // Dentro de ordersDir la copia se copiaría a sí misma (falla siempre) y restaurar borraría los respaldos.
  const inside = path.relative(path.resolve(ordersDir), path.resolve(backupDir));
  if (!inside || (inside.split(path.sep)[0] !== '..' && !path.isAbsolute(inside)))
    return {
      error:
        'La carpeta de respaldos (' + backupDir + ') no puede estar dentro de ' + ordersDir + '. Cambia BACKUP_DIR.'
    };
  if (!fs.existsSync(ordersDir))
    return { skipped: 'No hay reservas que respaldar: la carpeta ' + ordersDir + ' no existe todavía.' };
  await fs.promises.mkdir(backupDir, { recursive: true });
  let name = 'pedidos-' + stamp(now);
  for (let n = 2; fs.existsSync(path.join(backupDir, name)); n += 1) name = 'pedidos-' + stamp(now) + '-' + n;
  const folder = path.join(backupDir, name);
  let files = 0;
  // Si un archivo desaparece mientras se copia (el servidor borró una foto vieja o una reserva sin pagar justo en
  // ese momento), se vuelve a copiar todo una vez: la segunda pasada ya no lo ve.
  for (let attempt = 1; ; attempt += 1) {
    files = 0;
    try {
      await fs.promises.cp(ordersDir, folder, {
        recursive: true,
        filter: (source) => {
          if (source.endsWith('.tmp')) return false;
          if (fs.statSync(source).isFile()) files += 1;
          return true;
        }
      });
      break;
    } catch (error) {
      // Una copia a medias (disco lleno) parecería un respaldo bueno y desplazaría a los completos.
      await fs.promises.rm(folder, { recursive: true, force: true });
      if (error.code !== 'ENOENT' || attempt >= 2) throw error;
    }
  }
  const removed = listBackups(backupDir).slice(0, -Math.max(1, keep));
  for (const old of removed) await fs.promises.rm(path.join(backupDir, old), { recursive: true, force: true });
  return { folder, files, removed };
}

// Una transferencia pagada después del respaldo vuelve a aparecer como "nueva". Si el respaldo ya traía su aviso de
// vencimiento, el servidor la cancelaría al arrancar, con correo al cliente: sin él, parten de nuevo las 24 horas de
// aviso (expireTransfers en lib/orders.mjs) y el taller alcanza a revisarla.
async function forgetExpiryWarnings(statesFile) {
  let states;
  try {
    states = JSON.parse(await fs.promises.readFile(statesFile, 'utf8'));
  } catch {
    return; // sin estados, o dañado: el respaldo se restaura igual
  }
  for (const state of Object.values(states)) delete state?.expiryWarnedAt;
  await fs.promises.writeFile(statesFile, JSON.stringify(states, null, 2), 'utf8');
}

// Deja `source` (un respaldo) como ordersDir. confirm() debe devolver "si" para seguir; antes respalda lo actual.
export async function restore({ source, ordersDir, backupDir, confirm }) {
  if (!source || !fs.existsSync(source) || !fs.statSync(source).isDirectory())
    return { error: 'No encontré el respaldo ' + (source || '(sin nombre)') + '.' };
  const answer = String(await confirm())
    .trim()
    .toLowerCase();
  if (answer !== 'si' && answer !== 'sí') return { cancelled: true };
  // Este respaldo previo no borra antiguos: uno de ellos podría ser el que se está restaurando.
  const before = await backup({ ordersDir, backupDir, keep: Infinity });
  if (before.error) return before;
  // Se copia primero al lado y recién entonces se reemplaza: si la copia falla, las reservas quedan como estaban.
  const incoming = ordersDir + '.restaurando';
  await fs.promises.rm(incoming, { recursive: true, force: true });
  try {
    await fs.promises.cp(source, incoming, { recursive: true });
    await forgetExpiryWarnings(path.join(incoming, 'estados.json'));
  } catch (error) {
    await fs.promises.rm(incoming, { recursive: true, force: true });
    throw error;
  }
  // Lo actual se aparta (no se borra) hasta que el respaldo quede en su lugar: en Windows un rename falla si hay
  // un archivo abierto, y borrar primero dejaba el sitio sin carpeta de reservas.
  const outgoing = ordersDir + '.anterior';
  await fs.promises.rm(outgoing, { recursive: true, force: true });
  if (fs.existsSync(ordersDir)) await fs.promises.rename(ordersDir, outgoing);
  try {
    await fs.promises.rename(incoming, ordersDir);
  } catch (error) {
    if (fs.existsSync(outgoing)) await fs.promises.rename(outgoing, ordersDir);
    throw error;
  }
  await fs.promises.rm(outgoing, { recursive: true, force: true });
  return { restored: source, previous: before.folder || null };
}

// --- Uso desde la terminal ---
// Al importarlo desde otro archivo o con node -e, process.argv[1] no es este archivo (o no existe).
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const backupDir = process.env.BACKUP_DIR?.trim()
    ? path.resolve(process.env.BACKUP_DIR)
    : path.join(ROOT, 'respaldos');
  const keep = envNumber('BACKUP_KEEP', 14) || 14;
  const [command, target] = process.argv.slice(2);
  if (command === 'restore') {
    const source = target && (fs.existsSync(target) ? path.resolve(target) : path.join(backupDir, target));
    const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
    const result = await restore({
      source,
      ordersDir: ORDERS_DIR,
      backupDir,
      confirm: () =>
        prompt.question(
          'Esto reemplaza ' + ORDERS_DIR + ' por ' + source + '. Detén el servidor antes. Escribe "si" para seguir: '
        )
    });
    prompt.close();
    if (result.error) {
      console.error(result.error + ' Respaldos disponibles en ' + backupDir + ':');
      for (const name of listBackups(backupDir)) console.error('  ' + name);
      process.exitCode = 1;
    } else if (result.cancelled) console.log('Cancelado: no se tocó nada.');
    else
      console.log(
        'Restaurado ' +
          result.restored +
          '.' +
          (result.previous ? ' Lo que había quedó en ' + result.previous + '.' : '')
      );
  } else {
    const result = await backup({ ordersDir: ORDERS_DIR, backupDir, keep });
    if (result.error) {
      console.error(result.error);
      process.exitCode = 1;
    } else if (result.skipped) console.log(result.skipped);
    else
      console.log(
        new Date().toLocaleString('es-CL') +
          ': respaldo ' +
          result.folder +
          ' (' +
          result.files +
          ' archivos).' +
          (result.removed.length ? ' Se borraron los antiguos: ' + result.removed.join(', ') + '.' : '')
      );
  }
}
