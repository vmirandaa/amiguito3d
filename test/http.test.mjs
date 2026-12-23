// Pruebas de la dirección del visitante y de los intentos fallidos. Se corren con: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clientIp,
  tooManyFailures,
  noteFailure,
  contentSecurityPolicy,
  visitorKey,
  writeFileAtomic,
  updateJsonFile
} from '../lib/http.mjs';

test('con TRUST_PROXY se usa la última dirección de X-Forwarded-For, que no puede inventar el visitante', () => {
  const request = { headers: { 'x-forwarded-for': '6.6.6.6, 1.2.3.4' }, socket: { remoteAddress: '10.0.0.1' } };
  process.env.TRUST_PROXY = 'true';
  assert.equal(clientIp(request), '1.2.3.4');
  delete process.env.TRUST_PROXY;
  assert.equal(clientIp(request), '10.0.0.1');
});

test('los intentos fallidos cuentan por dirección y los viejos se olvidan', () => {
  const failures = new Map([['vieja', [Date.now() - 20 * 60 * 1000]]]);
  noteFailure(failures, 'nueva');
  assert.equal(tooManyFailures(failures, 'nueva', 1), true);
  assert.equal(tooManyFailures(failures, 'otra', 1), false);
  assert.equal(failures.has('vieja'), false);
});

test('una dirección IPv6 cuenta por su red /64: rotar el final no da intentos nuevos', () => {
  assert.equal(visitorKey('2001:db8:1:2::9'), '2001:db8:1:2::/64');
  assert.equal(visitorKey('2001:db8:1:2:ffff:1:2:3'), '2001:db8:1:2::/64');
  assert.equal(visitorKey('::ffff:10.0.0.5'), '10.0.0.5');
  assert.equal(visitorKey('10.0.0.5'), '10.0.0.5');
});

test('gstatic solo puede entregar los decodificadores del 3D: no scripts', () => {
  const policy = contentSecurityPolicy('');
  assert.doesNotMatch(policy.match(/script-src[^;]*/)[0], /gstatic/);
  assert.match(policy, /connect-src[^;]*https:\/\/www\.gstatic\.com\/draco\//);
});

test('la política autoriza los scripts en línea por su hash (con saltos de Windows) y no los que tienen src', () => {
  const html = '<script>\r\n  uno();\r\n</script><script type="module" src="js/main.js"></script>';
  const expected = createHash('sha256').update('\n  uno();\n').digest('base64');
  const policy = contentSecurityPolicy(html);
  assert.ok(policy.includes("'sha256-" + expected + "'"));
  assert.equal(policy.match(/sha256-/g).length, 1);
  assert.doesNotMatch(policy, /script-src[^;]*unsafe-inline/);
});

test('un guardado no se pierde aunque otra lectura tenga el archivo abierto (en Windows el reemplazo falla un momento)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-guardado-'));
  const file = path.join(dir, 'estados.json');
  let reading = true;
  try {
    await writeFileAtomic(file, '{"a":1}');
    // Dos lecturas a la vez, una y otra vez, mientras se guarda 40 veces: ningún cambio se pierde ni lanza.
    // (Con respiro entre lecturas: sin él, en Windows el archivo no queda libre nunca y la prueba no termina.)
    const reader = async () => {
      while (reading) {
        await fs.promises.readFile(file, 'utf8').catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const readers = [reader(), reader()];
    for (let i = 0; i < 40; i += 1) await updateJsonFile(file, (data) => (data.count = (data.count || 0) + 1));
    reading = false;
    await Promise.all(readers);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 1, count: 40 });
    assert.equal(fs.existsSync(file + '.tmp'), false);
  } finally {
    reading = false; // si un guardado falla, las lecturas paran: si no, la prueba quedaba colgada
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
