// Pruebas de los respaldos de las reservas. Se corren con: npm test
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { backup, restore } from '../tools/backup.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-respaldo-'));
const ordersDir = path.join(dir, 'pedidos');
const backupDir = path.join(dir, 'respaldos');
after(() => fs.rmSync(dir, { recursive: true, force: true }));
fs.mkdirSync(ordersDir);
fs.writeFileSync(path.join(ordersDir, 'pedidos.jsonl'), '{"code":"F-00000001"}\n');
fs.writeFileSync(path.join(ordersDir, 'estados.json'), '{}');
fs.writeFileSync(path.join(ordersDir, 'estados.json.tmp'), 'a medio escribir');
fs.writeFileSync(path.join(ordersDir, 'F-00000001.glb'), 'modelo');

test('sin carpeta de reservas avisa y no falla', async () => {
  const result = await backup({ ordersDir: path.join(dir, 'no-existe'), backupDir });
  assert.match(result.skipped, /no existe/);
  assert.equal(fs.existsSync(backupDir), false);
});

test('copia todo menos los .tmp, en una carpeta con fecha', async () => {
  const result = await backup({ ordersDir, backupDir, now: new Date(2026, 10, 26, 9, 5) });
  assert.equal(path.basename(result.folder), 'pedidos-20261126-0905');
  assert.equal(result.files, 3);
  assert.deepEqual(fs.readdirSync(result.folder).sort(), ['F-00000001.glb', 'estados.json', 'pedidos.jsonl']);
  // El mismo minuto no pisa el anterior.
  const again = await backup({ ordersDir, backupDir, now: new Date(2026, 10, 26, 9, 5) });
  assert.equal(path.basename(again.folder), 'pedidos-20261126-0905-2');
});

test('tras 16 respaldos quedan los 14 más nuevos', async () => {
  fs.rmSync(backupDir, { recursive: true, force: true });
  for (let day = 1; day <= 16; day += 1) await backup({ ordersDir, backupDir, now: new Date(2026, 10, day, 3, 0) });
  const left = fs.readdirSync(backupDir).sort();
  assert.equal(left.length, 14);
  assert.equal(left[0], 'pedidos-20261103-0300');
  assert.equal(left.at(-1), 'pedidos-20261116-0300');
});

test('restaurar sin confirmar no toca nada; con "si" restaura y deja un respaldo previo', async () => {
  const source = path.join(backupDir, 'pedidos-20261116-0300');
  fs.writeFileSync(path.join(ordersDir, 'pedidos.jsonl'), 'lo de hoy\n');
  const count = fs.readdirSync(backupDir).length;

  assert.deepEqual(await restore({ source, ordersDir, backupDir, confirm: async () => 'no' }), { cancelled: true });
  assert.equal(fs.readFileSync(path.join(ordersDir, 'pedidos.jsonl'), 'utf8'), 'lo de hoy\n');
  assert.equal(fs.readdirSync(backupDir).length, count);
  assert.match(
    (await restore({ source: path.join(dir, 'nada'), ordersDir, backupDir, confirm: async () => 'si' })).error,
    /No encontré/
  );

  const result = await restore({ source, ordersDir, backupDir, confirm: async () => 'si' });
  assert.equal(fs.readFileSync(path.join(ordersDir, 'pedidos.jsonl'), 'utf8'), '{"code":"F-00000001"}\n');
  assert.equal(fs.readFileSync(path.join(result.previous, 'pedidos.jsonl'), 'utf8'), 'lo de hoy\n');
  assert.ok(fs.existsSync(source), 'el respaldo restaurado sigue ahí');
});

// Simula un disco que se llena a mitad de una copia: copia un archivo y falla.
function diskFullOn(match) {
  const realCp = fs.promises.cp;
  return mock.method(fs.promises, 'cp', async (from, to, options) => {
    if (!match(to)) return realCp(from, to, options);
    await fs.promises.mkdir(to, { recursive: true });
    fs.writeFileSync(path.join(to, 'pedidos.jsonl'), 'a medio copiar');
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  });
}

test('un respaldo que falla a mitad (disco lleno) no deja una carpeta incompleta', async () => {
  const before = fs.readdirSync(backupDir).sort();
  const cp = diskFullOn(() => true);
  try {
    await assert.rejects(backup({ ordersDir, backupDir, now: new Date(2026, 11, 1, 3, 0) }), /ENOSPC/);
  } finally {
    cp.mock.restore();
  }
  assert.deepEqual(fs.readdirSync(backupDir).sort(), before);
});

test('si un archivo desaparece durante la copia (el servidor borró una foto), el respaldo se repite y queda completo', async () => {
  const realCp = fs.promises.cp;
  let calls = 0;
  const cp = mock.method(fs.promises, 'cp', async (from, to, options) => {
    calls += 1;
    if (calls > 1) return realCp(from, to, options);
    await fs.promises.mkdir(to, { recursive: true });
    throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
  });
  let result;
  try {
    result = await backup({ ordersDir, backupDir, now: new Date(2026, 11, 2, 3, 0) });
  } finally {
    cp.mock.restore();
  }
  assert.equal(calls, 2);
  assert.ok(fs.existsSync(path.join(result.folder, 'pedidos.jsonl')));
  assert.ok(result.files > 0);
});

test('si no se puede poner el respaldo en su lugar (archivo abierto en Windows), las reservas quedan como estaban', async () => {
  const source = path.join(backupDir, fs.readdirSync(backupDir).sort()[0]);
  fs.writeFileSync(path.join(ordersDir, 'pedidos.jsonl'), 'lo de ahora\n');
  const realRename = fs.promises.rename;
  const rename = mock.method(fs.promises, 'rename', async (from, to) => {
    if (String(from).endsWith('.restaurando'))
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    return realRename(from, to);
  });
  try {
    await assert.rejects(restore({ source, ordersDir, backupDir, confirm: async () => 'si' }), /EPERM/);
  } finally {
    rename.mock.restore();
  }
  assert.equal(fs.readFileSync(path.join(ordersDir, 'pedidos.jsonl'), 'utf8'), 'lo de ahora\n');
  fs.rmSync(ordersDir + '.restaurando', { recursive: true, force: true });
});

test('una restauración que falla a mitad deja las reservas como estaban', async () => {
  const source = path.join(backupDir, fs.readdirSync(backupDir).sort()[0]);
  fs.writeFileSync(path.join(ordersDir, 'pedidos.jsonl'), 'lo de ahora\n');
  // El respaldo previo se copia bien; falla la copia del respaldo que se restaura.
  const cp = diskFullOn((to) => !String(to).startsWith(backupDir));
  try {
    await assert.rejects(restore({ source, ordersDir, backupDir, confirm: async () => 'si' }), /ENOSPC/);
  } finally {
    cp.mock.restore();
  }
  assert.equal(fs.readFileSync(path.join(ordersDir, 'pedidos.jsonl'), 'utf8'), 'lo de ahora\n');
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name !== 'pedidos' && name !== 'respaldos'),
    [],
    'sin carpetas temporales'
  );
});

test('una carpeta de respaldos dentro de la de reservas se rechaza sin copiar ni restaurar nada', async () => {
  const inside = path.join(ordersDir, 'respaldos');
  const result = await backup({ ordersDir, backupDir: inside });
  assert.match(result.error, /no puede estar dentro/);
  assert.ok(!fs.existsSync(inside));
  const listed = fs.readdirSync(ordersDir).sort();
  const restored = await restore({ source: backupDir, ordersDir, backupDir: inside, confirm: () => 'si' });
  assert.match(restored.error, /no puede estar dentro/);
  assert.deepEqual(fs.readdirSync(ordersDir).sort(), listed, 'las reservas quedan como estaban');
});

test('importar el script sin argumentos (node -e) no lanza ni hace un respaldo', () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./tools/backup.mjs')"], {
    cwd: path.resolve(import.meta.dirname, '..'),
    encoding: 'utf8'
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, '');
});

test('al restaurar, una transferencia ya avisada vuelve a tener 24 horas; un estados.json dañado se restaura igual', async () => {
  const source = path.join(dir, 'pedidos-avisada');
  const statesOf = (folder) => path.join(folder, 'estados.json');
  const run = () => restore({ source, ordersDir, backupDir, confirm: async () => 'si' });
  fs.mkdirSync(source);
  fs.writeFileSync(statesOf(source), '{"F-00000001":{"notes":"hola","expiryWarnedAt":"2026-11-20T00:00:00.000Z"}}');
  await run();
  assert.deepEqual(JSON.parse(fs.readFileSync(statesOf(ordersDir), 'utf8')), { 'F-00000001': { notes: 'hola' } });
  assert.match(fs.readFileSync(statesOf(source), 'utf8'), /expiryWarnedAt/, 'el respaldo no se toca');
  fs.writeFileSync(statesOf(source), '{dañado');
  await run();
  assert.equal(fs.readFileSync(statesOf(ordersDir), 'utf8'), '{dañado');
  fs.rmSync(source, { recursive: true });
});
