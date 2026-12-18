// Pruebas del panel: sesión, códigos de respuesta y el aviso de "enviada". Se corren con: npm test
// Los correos van a un servidor SMTP falso en esta misma máquina: nunca sale un correo real.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

// SMTP mínimo: acepta todo y guarda cada mensaje recibido (texto completo) en `mails`.
const mails = [];
const smtp = net.createServer((socket) => {
  let data = null;
  socket.write('220 falso\r\n');
  socket.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\r\n')) {
      if (data !== null) {
        if (line === '.') {
          mails.push(data);
          data = null;
          socket.write('250 ok\r\n');
        } else data += line + '\n';
      } else if (/^EHLO/i.test(line)) socket.write('250-falso\r\n250 AUTH PLAIN LOGIN\r\n');
      else if (/^AUTH/i.test(line)) socket.write('235 ok\r\n');
      else if (/^DATA/i.test(line)) {
        data = '';
        socket.write('354 sigue\r\n');
      } else if (/^QUIT/i.test(line)) socket.end('221 chao\r\n');
      else if (line) socket.write('250 ok\r\n');
    }
  });
});
await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amiguito-panel-'));
Object.assign(process.env, {
  ORDERS_DIR: path.join(dir, 'pedidos'),
  PORT: '0',
  ADMIN_USER: 'taller',
  ADMIN_PASSWORD: 'clave-de-prueba',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: String(smtp.address().port),
  SMTP_USER: 'taller@prueba.test',
  SMTP_PASS: 'falsa'
});
const { handleAdminLogin, handleAdmin, adminAccounts } = await import('../lib/admin.mjs');
after(() => {
  smtp.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const CODE = 'F-0000AAAA';
const CODE_2 = 'F-0000CCCC';
const CODE_3 = 'F-0000DDDD';
fs.mkdirSync(process.env.ORDERS_DIR);
fs.writeFileSync(
  path.join(process.env.ORDERS_DIR, 'pedidos.jsonl'),
  [CODE, CODE_2, CODE_3]
    .map((code) => JSON.stringify({ code, name: 'Ana', email: 'ana@prueba.test', measure: '8 cm', petName: 'Luna' }))
    .join('\n') + '\n'
);

// Llama a una ruta como lo haría el servidor y devuelve { status, body, cookie }.
function call(handler, { method = 'POST', body = '', cookie = '' } = {}, ...args) {
  const request = Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
  Object.assign(request, { method, headers: { cookie }, socket: { remoteAddress: '127.0.0.1' } });
  return new Promise((resolve) => {
    const response = {
      setHeader(name, value) {
        if (name === 'set-cookie') this.cookie = value.split(';')[0];
      },
      writeHead(status) {
        this.status = status;
      },
      end(text) {
        resolve({ status: this.status, body: JSON.parse(text), cookie: this.cookie });
      }
    };
    handler(request, response, ...args);
  });
}
const login = await call(handleAdminLogin, { body: { user: 'taller', password: 'clave-de-prueba' } });
const session = login.cookie;
const admin = (pathname, options = {}) => call(handleAdmin, { cookie: session, ...options }, pathname);
const orderPath = (kind) => '/api/admin/orders/' + CODE + '/' + kind;
// Espera a que lleguen los correos pendientes (o a que pase un rato sin que llegue ninguno).
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

test('ADMIN_ACCOUNTS suma cuentas a la de ADMIN_USER, y cada una entra solo con su clave', async () => {
  assert.deepEqual(
    adminAccounts({
      ADMIN_USER: 'taller',
      ADMIN_PASSWORD: 'a',
      ADMIN_ACCOUNTS: ' juan:clave:con:dos , sin-clave:, :x,maria:b'
    }),
    [
      { user: 'taller', password: 'a' },
      { user: 'juan', password: 'clave:con:dos' },
      { user: 'maria', password: 'b' }
    ]
  );
  assert.deepEqual(adminAccounts({ ADMIN_ACCOUNTS: 'maria:b' }), [{ user: 'maria', password: 'b' }]);
  process.env.ADMIN_ACCOUNTS = 'maria:otra-clave';
  try {
    assert.equal((await call(handleAdminLogin, { body: { user: 'maria', password: 'otra-clave' } })).status, 200);
    assert.equal((await call(handleAdminLogin, { body: { user: 'maria', password: 'clave-de-prueba' } })).status, 401);
    assert.equal((await call(handleAdminLogin, { body: { user: 'taller', password: 'clave-de-prueba' } })).status, 200);
  } finally {
    delete process.env.ADMIN_ACCOUNTS;
  }
});

test('sin sesión responde 401; código inexistente, 404; cuerpo dañado o vacío, 400', async () => {
  assert.equal(login.status, 200);
  assert.equal((await call(handleAdmin, { method: 'GET' }, '/api/admin/orders')).status, 401);
  assert.equal((await admin('/api/admin/orders/F-0000BBBB/status', { body: { status: 'pagada' } })).status, 404);
  assert.equal((await admin('/api/admin/orders/F-0000BBBB/notes', { body: { notes: 'x' } })).status, 404);
  for (const body of ['{dañado', '', '"pagada"'])
    assert.equal((await admin(orderPath('status'), { body })).status, 400, 'estado: ' + body);
  assert.equal((await admin(orderPath('shipping'), { body: '{dañado' })).status, 400);
  assert.equal((await admin('/api/admin/no-existe', { method: 'GET' })).status, 404);
});

test('una nota con un cuerpo que no la trae se rechaza y no borra la guardada', async () => {
  assert.equal((await admin(orderPath('notes'), { body: { notes: 'Llamar el lunes' } })).status, 200);
  for (const body of ['"hola"', '[]', '{}', '{"notes":5}'])
    assert.equal((await admin(orderPath('notes'), { body })).status, 400, body);
  const { body } = await admin('/api/admin/orders', { method: 'GET' });
  assert.equal(body.orders.find((order) => order.code === CODE).internalNotes, 'Llamar el lunes');
});

test('"enviada" sin número no avisa; el primer número avisa con él; editar la empresa después no avisa otra vez', async () => {
  await admin(orderPath('status'), { body: { status: 'pagada' } });
  await settle();
  mails.length = 0; // el aviso de "pagada" no es lo que se prueba aquí

  assert.equal((await admin(orderPath('status'), { body: { status: 'enviada' } })).body.changed, true);
  await settle();
  assert.equal(mails.length, 0, 'sin número de seguimiento no sale el correo de "va en camino"');

  await admin(orderPath('shipping'), { body: { carrier: 'Starken', number: 'ST-123' } });
  await settle();
  assert.equal(mails.length, 1);
  assert.match(mails[0], /ST-123/);
  assert.match(mails[0], /Starken/);
  assert.match(mails[0], /ana@prueba\.test/);

  await admin(orderPath('shipping'), { body: { carrier: 'Chilexpress', number: 'ST-123' } });
  await admin(orderPath('shipping'), { body: { carrier: 'Chilexpress', number: 'ST-999' } });
  await admin(orderPath('status'), { body: { status: 'enviada' } });
  await settle();
  assert.equal(mails.length, 1, 'ni editar el envío ni repetir el estado vuelven a avisar');

  // Borrar el número por error y volver a escribirlo no manda un segundo "va en camino".
  await admin(orderPath('shipping'), { body: { carrier: 'Chilexpress', number: '' } });
  await admin(orderPath('shipping'), { body: { carrier: 'Chilexpress', number: 'ST-999' } });
  await settle();
  assert.equal(mails.length, 1, 'el aviso de "va en camino" sale una sola vez');
});

test('una reserva no vuelve a un estado anterior; avanzar (y cancelar) sí se puede', async () => {
  // CODE quedó "enviada" en la prueba anterior.
  for (const status of ['nueva', 'pagada', 'fabricacion']) {
    const { status: code, body } = await admin(orderPath('status'), { body: { status } });
    assert.equal(code, 409, status);
    assert.match(body.error, /estado anterior/);
  }
  assert.equal((await admin(orderPath('status'), { body: { status: 'cancelada' } })).status, 200);
  assert.equal((await admin(orderPath('status'), { body: { status: 'enviada' } })).status, 409);
  const { body } = await admin('/api/admin/orders', { method: 'GET' });
  assert.equal(body.orders.find((order) => order.code === CODE).status, 'cancelada');
  await settle();
});

test('dos guardados del primer número casi juntos mandan un solo aviso', async () => {
  mails.length = 0;
  const shipPath = '/api/admin/orders/' + CODE_2 + '/shipping';
  await admin('/api/admin/orders/' + CODE_2 + '/status', { body: { status: 'enviada' } });
  await Promise.all([
    admin(shipPath, { body: { carrier: 'Starken', number: 'ST-1' } }),
    admin(shipPath, { body: { carrier: 'Starken', number: 'ST-1' } })
  ]);
  await settle();
  assert.equal(mails.length, 1);
});

test('"enviada" con el número ya guardado avisa una vez, al cambiar el estado', async () => {
  const statusPath = '/api/admin/orders/' + CODE_3 + '/status';
  await admin('/api/admin/orders/' + CODE_3 + '/shipping', { body: { carrier: 'Starken', number: 'ST-777' } });
  await admin(statusPath, { body: { status: 'pagada' } });
  await settle();
  mails.length = 0;
  await admin(statusPath, { body: { status: 'enviada' } });
  await settle();
  assert.equal(mails.length, 1);
  assert.match(mails[0], /ST-777/);
});
