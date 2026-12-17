import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { listen, freePort, BLOCKED_PORTS } from '../tools/ports.mjs';

// Un servidor de mentira que recibe del "sistema" los puertos de la lista, en orden.
function fakeServer(ports) {
  const server = new EventEmitter();
  let current;
  server.listen = (port, host, done) => {
    current = port || ports.shift();
    done();
  };
  server.address = () => ({ port: current });
  server.close = (done) => done();
  return server;
}

test('con puerto 0 descarta los que fetch rechaza (6000, 10080) y se queda con el siguiente', async () => {
  assert.equal(await listen(fakeServer([6000, 10080, 51234])), 51234);
});

test('un puerto pedido a mano se respeta tal cual', async () => {
  assert.equal(await listen(fakeServer([]), 4174), 4174);
});

test('freePort entrega un puerto real que fetch acepta', async () => {
  const port = await freePort();
  assert.ok(port > 0 && !BLOCKED_PORTS.has(port));
});
