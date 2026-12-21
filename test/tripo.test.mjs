import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tripo } from '../providers/tripo.mjs';

test('el 3D se pide liviano: 300 mil triángulos y sin UV', async (t) => {
  let sent;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent = { url: String(url), body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ code: 0, data: { task_id: 'tarea-1' } }), {
      headers: { 'content-type': 'application/json' }
    });
  });
  assert.deepEqual(await tripo.startModel('tarea-imagen'), { taskId: 'tarea-1' });
  assert.match(sent.url, /\/generation\/image-to-model$/);
  assert.equal(sent.body.input, 'tarea-imagen');
  assert.equal(sent.body.texture, false);
  assert.equal(sent.body.face_limit, 300_000);
  assert.equal(sent.body.export_uv, false);
});
