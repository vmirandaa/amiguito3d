// Pruebas del panel: sesión, códigos de respuesta y el aviso de "enviada". Se corren con: npm test
// Los correos van a un servidor SMTP falso en esta misma máquina: nunca sale un correo real.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

// SMTP mínimo: acepta todo y guarda cada mensaje recibido (texto completo) en `mails`.
const mails = [];
let smtpDown = false; // rechaza la conexión, como un servidor de correo con el límite de envíos copado
let smtpBusy = null; // promesa que lo deja callado, sin saludar, hasta que se cumple
const smtp = net.createServer(async (socket) => {
  if (smtpBusy) await smtpBusy;
  if (smtpDown) return socket.end('421 intenta más tarde\r\n');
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
  SMTP_PASS: 'falsa',
  // En blanco para que el .env local (que no pisa lo ya definido) no cambie la cookie ni la IP de cada llamada.
  COOKIE_SECURE: '',
  TRUST_PROXY: ''
});
const { handleAdminLogin, handleAdmin, adminAccounts } = await import('../lib/admin.mjs');
after(() => {
  smtp.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const CODE = 'F-0000AAAA';
const CODE_2 = 'F-0000CCCC';
const CODE_3 = 'F-0000DDDD';
const CODE_4 = 'F-0000FFFF';
const CODE_5 = 'F-0000ABCD';
const CODE_6 = 'F-0000BCDE';
const CODE_T = 'F-0000EEEE'; // la única por transferencia: las demás no admiten boleta
fs.mkdirSync(process.env.ORDERS_DIR);
fs.writeFileSync(
  path.join(process.env.ORDERS_DIR, 'pedidos.jsonl'),
  [CODE, CODE_2, CODE_3, CODE_4, CODE_5, CODE_6, CODE_T]
    .map((code) =>
      JSON.stringify({
        code,
        name: 'Ana',
        email: 'ana@prueba.test',
        measure: '8 cm',
        petName: 'Luna',
        ...(code === CODE_T && { payment: 'transfer', price: 17990 })
      })
    )
    .join('\n') + '\n'
);

// Llama a una ruta como lo haría el servidor y devuelve { status, body, cookie, setCookie } (setCookie: la cabecera
// completa, con sus atributos).
function call(handler, { method = 'POST', body = '', cookie = '', headers = {}, ip = '127.0.0.1' } = {}, ...args) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const request = Readable.from([bytes]);
  Object.assign(request, { method, headers: { cookie, ...headers }, socket: { remoteAddress: ip } });
  return new Promise((resolve) => {
    const response = {
      setHeader(name, value) {
        if (name === 'set-cookie') [this.setCookie, this.cookie] = [value, value.split(';')[0]];
      },
      writeHead(status) {
        this.status = status;
      },
      end(text) {
        resolve({ status: this.status, body: JSON.parse(text), cookie: this.cookie, setCookie: this.setCookie });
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
// Espera a que lleguen los correos esperados (con el computador ocupado tardan) y un poco más, por si sale alguno de sobra.
const settle = async (expected = 0) => {
  for (let i = 0; i < 100 && mails.length < expected; i++) await new Promise((resolve) => setTimeout(resolve, 100));
  await new Promise((resolve) => setTimeout(resolve, 400));
};

test('ADMIN_ACCOUNTS suma cuentas a la de ADMIN_USER, y cada una entra solo con su clave', async () => {
  assert.deepEqual(
    adminAccounts({
      ADMIN_USER: 'taller',
      ADMIN_PASSWORD: 'a',
      ADMIN_ACCOUNTS: ' juan:clave:con:dos , sin-clave:,maria:b'
    }),
    [
      { user: 'taller', password: 'a' },
      { user: 'juan', password: 'clave:con:dos' },
      { user: 'maria', password: 'b' }
    ]
  );
  // Una clave con coma ("Perro,2024") dejaría a ana con media clave: se ignora toda la lista.
  assert.deepEqual(
    adminAccounts({ ADMIN_USER: 'taller', ADMIN_PASSWORD: 'a', ADMIN_ACCOUNTS: 'ana:Perro,2024,maria:b' }),
    [{ user: 'taller', password: 'a' }]
  );
  assert.deepEqual(adminAccounts({ ADMIN_ACCOUNTS: ':x' }), []);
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

test('10 claves malas desde una IP bloquean el ingreso desde ella (429), incluso con la clave buena', async () => {
  const ip = '10.0.0.8';
  for (let attempt = 1; attempt <= 10; attempt++)
    assert.equal((await call(handleAdminLogin, { ip, body: { user: 'taller', password: 'mala' } })).status, 401);
  assert.equal((await call(handleAdminLogin, { ip, body: { user: 'taller', password: 'mala' } })).status, 429);
  assert.equal(
    (await call(handleAdminLogin, { ip, body: { user: 'taller', password: 'clave-de-prueba' } })).status,
    429
  );
  assert.equal(
    (await call(handleAdminLogin, { ip: '10.0.0.9', body: { user: 'taller', password: 'clave-de-prueba' } })).status,
    200,
    'otra IP no queda bloqueada'
  );
});

test('muchas claves malas al mismo tiempo no pasan el límite: a lo más 10 se revisan', async () => {
  const ip = '10.0.0.20';
  const results = await Promise.all(
    Array.from({ length: 30 }, () => call(handleAdminLogin, { ip, body: { user: 'taller', password: 'mala' } }))
  );
  assert.equal(results.filter((result) => result.status === 401).length, 10);
  assert.equal(results.filter((result) => result.status === 429).length, 20);
});

test('la cookie de sesión es HttpOnly y SameSite=Strict, y con COOKIE_SECURE=true además Secure', async () => {
  assert.match(login.setCookie, /; HttpOnly(;|$)/);
  assert.match(login.setCookie, /; SameSite=Strict(;|$)/);
  assert.doesNotMatch(login.setCookie, /Secure(;|$)/);
  const before = process.env.COOKIE_SECURE;
  process.env.COOKIE_SECURE = 'true';
  try {
    const { status, setCookie } = await call(handleAdminLogin, {
      body: { user: 'taller', password: 'clave-de-prueba' }
    });
    assert.equal(status, 200);
    assert.match(setCookie, /^amiguito_admin=[0-9a-f]{64}; /);
    for (const part of ['HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=43200', 'Secure'])
      assert.ok(setCookie.split('; ').includes(part), part + ' en ' + setCookie);
  } finally {
    if (before === undefined) delete process.env.COOKIE_SECURE;
    else process.env.COOKIE_SECURE = before;
  }
});

test('una sesión vence a las 12 horas: después responde 401', async () => {
  const { cookie } = await call(handleAdminLogin, { body: { user: 'taller', password: 'clave-de-prueba' } });
  const orders = () => call(handleAdmin, { method: 'GET', cookie }, '/api/admin/orders');
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    mock.timers.tick(12 * 60 * 60 * 1000 - 60_000);
    assert.equal((await orders()).status, 200, 'un minuto antes sigue válida');
    mock.timers.tick(2 * 60_000);
    assert.equal((await orders()).status, 401);
  } finally {
    mock.timers.reset();
  }
  assert.equal((await orders()).status, 401, 'vencida se borra: no revive al volver la hora');
});

test('una nota con un cuerpo que no la trae se rechaza y no borra la guardada', async () => {
  assert.equal((await admin(orderPath('notes'), { body: { notes: 'Llamar el lunes' } })).status, 200);
  for (const body of ['"hola"', '[]', '{}', '{"notes":5}'])
    assert.equal((await admin(orderPath('notes'), { body })).status, 400, body);
  const { body } = await admin('/api/admin/orders', { method: 'GET' });
  assert.equal(body.orders.find((order) => order.code === CODE).internalNotes, 'Llamar el lunes');
});

test('"enviada" sin número no avisa; el primer número avisa con él; editar la empresa después no avisa otra vez', async () => {
  mails.length = 0;
  await admin(orderPath('status'), { body: { status: 'pagada' } });
  await settle(1);
  mails.length = 0; // el aviso de "pagada" no es lo que se prueba aquí

  assert.equal((await admin(orderPath('status'), { body: { status: 'enviada' } })).body.changed, true);
  await settle();
  assert.equal(mails.length, 0, 'sin número de seguimiento no sale el correo de "va en camino"');

  await admin(orderPath('shipping'), { body: { carrier: 'Starken', number: 'ST-123' } });
  await settle(1);
  assert.equal(mails.length, 1);
  assert.match(mails[0], /ST-123/);
  assert.match(mails[0], /Starken/);
  assert.match(mails[0], /ana@prueba\.test/);

  await admin(orderPath('shipping'), { body: { carrier: 'Chilexpress', number: 'ST-123' } });
  await admin(orderPath('shipping'), { body: { carrier: 'Chilexpress', number: 'ST-999' } });
  await admin(orderPath('status'), { body: { status: 'enviada' } });
  await settle(1);
  assert.equal(mails.length, 1, 'ni editar el envío ni repetir el estado vuelven a avisar');

  // Borrar el número por error y volver a escribirlo no manda un segundo "va en camino".
  await admin(orderPath('shipping'), { body: { carrier: 'Chilexpress', number: '' } });
  await admin(orderPath('shipping'), { body: { carrier: 'Chilexpress', number: 'ST-999' } });
  await settle(1);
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
  await settle(1);
  assert.equal(mails.length, 1);
});

test('"enviada" con el número ya guardado avisa una vez, al cambiar el estado', async () => {
  const statusPath = '/api/admin/orders/' + CODE_3 + '/status';
  await admin('/api/admin/orders/' + CODE_3 + '/shipping', { body: { carrier: 'Starken', number: 'ST-777' } });
  mails.length = 0;
  await admin(statusPath, { body: { status: 'pagada' } });
  await settle(1);
  mails.length = 0;
  await admin(statusPath, { body: { status: 'enviada' } });
  await settle(1);
  assert.equal(mails.length, 1);
  assert.match(mails[0], /ST-777/);
});

test('si el correo de "enviada" falla, el panel lo dice y guardar el envío lo reintenta una sola vez', async () => {
  const at = '/api/admin/orders/' + CODE_5;
  const ship = async (number) => (await admin(at + '/shipping', { body: { carrier: 'Starken', number } })).body.overdue;
  const listed = async () =>
    (await admin('/api/admin/orders', { method: 'GET' })).body.orders.find((order) => order.code === CODE_5).overdue;
  await ship('ST-5');
  mails.length = 0;
  smtpDown = true;
  try {
    const { status, body } = await admin(at + '/status', { body: { status: 'enviada' } });
    assert.equal(status, 200, 'el estado queda guardado igual');
    assert.match(body.overdue, /no salió/);
    assert.match(await ship('ST-5'), /no salió/, 'sigue sin correo');
  } finally {
    smtpDown = false;
  }
  assert.match(await ship(''), /no salió/, 'sin número no hay qué enviar');
  const stale = { status: 'fabricacion', base: { status: 'pagada', shipping: null } };
  const { status: rejected, body: clash } = await admin(at + '/status', { body: stale });
  assert.equal(rejected, 409);
  assert.match(clash.current.overdue, /no salió/, 'una tarjeta desactualizada también se entera');
  // Reiniciado sin los datos del correo, guardar el envío no da por salido el que había fallado.
  const host = process.env.SMTP_HOST;
  process.env.SMTP_HOST = '';
  assert.match(await ship('ST-5'), /no salió/);
  process.env.SMTP_HOST = host;
  assert.match(await listed(), /no salió/);
  assert.equal(mails.length, 0);
  assert.equal(await ship('ST-6'), '');
  assert.equal(await listed(), '');
  await ship('ST-7');
  await settle(1);
  assert.equal(mails.length, 1);
  assert.match(mails[0], /ST-6/);

  // El servidor se apagó en pleno intento: el aviso sigue y se puede reintentar.
  const file = path.join(process.env.ORDERS_DIR, 'estados.json');
  const states = JSON.parse(fs.readFileSync(file, 'utf8'));
  states[CODE_5].shippedMailFailed = states[CODE_5].shippedMailAt;
  fs.writeFileSync(file, JSON.stringify(states));
  assert.match(await listed(), /no salió/);
  // Mientras el reintento espera al servidor de correo, dice que está saliendo y nadie más lo manda.
  let answer;
  smtpBusy = new Promise((resolve) => (answer = resolve));
  const retry = ship('ST-7');
  try {
    // Con el computador ocupado, el reintento puede tardar en partir.
    for (let i = 0; i < 100 && !/está saliendo/.test(await listed()); i++) await settle();
    assert.match(await listed(), /está saliendo/);
    assert.match(await ship('ST-7'), /está saliendo/);
  } finally {
    // Si algo falla, el servidor no queda callado: haría fallar también las pruebas que siguen.
    answer();
    smtpBusy = null;
  }
  assert.equal(await retry, '');
  await settle(2);
  assert.equal(mails.length, 2);
});

test('"enviada" y el primer número a la vez, desde dos cuentas: el correo sale igual, una sola vez', async () => {
  mails.length = 0;
  const at = '/api/admin/orders/' + CODE_6;
  const [marked] = await Promise.all([
    admin(at + '/status', { body: { status: 'enviada', base: { status: 'nueva', shipping: null } } }),
    admin(at + '/shipping', { body: { carrier: 'Starken', number: 'ST-8' } })
  ]);
  // Si el número quedó primero, el cambio de estado se rechaza y se marca de nuevo, ya con el número a la vista.
  if (marked.status === 409) await admin(at + '/status', { body: { status: 'enviada' } });
  await settle(1);
  assert.equal(mails.length, 1);
  assert.match(mails[0], /ST-8/);
});

test('boleta: solo en transferencias pagadas, solo PDF/JPG/PNG; se guarda, llega adjunta y otra la reemplaza', async () => {
  const receiptPath = '/api/admin/orders/' + CODE_T + '/receipt';
  const pdf = Buffer.from('%PDF-1.4 boleta de prueba');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('imagen')]);
  const saved = (ext) => path.join(process.env.ORDERS_DIR, CODE_T + '-boleta.' + ext);

  assert.equal(
    (await admin(orderPath('receipt'), { body: pdf })).status,
    409,
    'una reserva que no es por transferencia'
  );
  assert.equal((await admin(receiptPath, { body: pdf })).status, 409, 'por transferencia, pero sin pagar');
  assert.equal((await admin('/api/admin/orders/F-0000BBBB/receipt', { body: pdf })).status, 404);
  assert.equal((await admin('/api/admin/receipt/' + CODE_T, { method: 'GET' })).status, 404, 'todavía no hay boleta');

  mails.length = 0;
  await admin('/api/admin/orders/' + CODE_T + '/status', { body: { status: 'pagada' } });
  await settle(1);
  mails.length = 0;
  for (const body of [Buffer.from('<html>no es una boleta</html>'), Buffer.alloc(0), Buffer.from('%PD')])
    assert.equal((await admin(receiptPath, { body })).status, 400, 'archivo que no es PDF, JPG ni PNG');
  assert.equal(fs.existsSync(saved('pdf')), false);

  const first = await admin(receiptPath, { body: png });
  assert.equal(first.status, 200);
  assert.deepEqual(
    [first.body.mail, first.body.receipt.file, first.body.receipt.mailed],
    ['sent', CODE_T + '-boleta.png', true]
  );
  assert.equal('name' in first.body.receipt, false, 'sin cabecera con el nombre, no se inventa uno');
  // El nombre original llega codificado; las carpetas no pasan.
  const named = { 'x-file-name': encodeURIComponent('C:\\boletas\\Boleta N° 123 Ñuñoa.pdf') };
  const second = await admin(receiptPath, { body: pdf, headers: named });
  assert.equal(second.body.receipt.file, CODE_T + '-boleta.pdf');
  assert.equal(second.body.receipt.name, 'Boleta N° 123 Ñuñoa.pdf');
  // Un panel que todavía ve la primera (o ninguna) no la pisa ni manda otro correo.
  const sentMails = mails.length;
  for (const seen of ['', first.body.receipt.sentAt]) {
    const stale = await admin(receiptPath, { body: png, headers: { 'x-receipt-base': seen } });
    assert.deepEqual([stale.status, stale.body.code], [409, 'cambio']);
    assert.equal(stale.body.current.sentAt, second.body.receipt.sentAt);
  }
  assert.equal(mails.length, sentMails);
  assert.deepEqual(fs.readFileSync(saved('pdf')), pdf);
  assert.equal(fs.existsSync(saved('png')), false, 'la boleta anterior, de otro tipo, no queda huérfana');
  assert.equal(fs.existsSync(saved('pdf') + '.tmp'), false);

  assert.equal(mails.length, 2);
  assert.match(mails[1], /To: .*ana@prueba\.test/);
  assert.match(mails[1], /Subject: .*boleta.*F-0000EEEE/i);
  assert.match(mails[1], /filename="?boleta-F-0000EEEE\.pdf/);
  assert.match(mails[1], new RegExp(pdf.toString('base64').slice(0, 20)));

  const { body } = await admin('/api/admin/orders', { method: 'GET' });
  assert.equal(body.orders.find((order) => order.code === CODE_T).receipt.file, CODE_T + '-boleta.pdf');
  assert.equal(body.orders.find((order) => order.code === CODE).receipt, null);
});

test('una nota o un envío que otra cuenta cambió entre medio no se pisa: 409 con lo guardado', async () => {
  const note = (notes, base) => admin(orderPath('notes'), { body: { notes, base } });
  await note('primera');
  const clash = await note('segunda', '');
  assert.deepEqual([clash.status, clash.body.code, clash.body.current], [409, 'cambio', 'primera']);
  assert.equal((await note('primera', '')).status, 200, 'lo mismo que ya estaba no choca');
  assert.equal((await note('segunda', 'primera')).status, 200);
  const ship = (number, base) => admin(orderPath('shipping'), { body: { carrier: 'Starken', number, base } });
  const before = (await ship('ST-7')).body.shipping;
  assert.deepEqual((await ship('', null)).body.current, before);
  assert.equal((await ship('ST-8', before)).status, 200);
});

test('con el panel desactualizado no se cancela ni se envía lo que otra cuenta ya cambió: 409 con lo guardado', async () => {
  const path4 = '/api/admin/orders/' + CODE_4;
  const change = (status, base) => admin(path4 + '/status', { body: { status, base } });
  const shipping = { carrier: 'Starken', number: 'ST-4' };
  mails.length = 0;
  assert.equal((await change('pagada', { status: 'nueva', shipping: null })).status, 200);
  await settle(1);
  mails.length = 0;
  const clash = await change('cancelada', { status: 'nueva', shipping: null });
  assert.deepEqual([clash.status, clash.body.code, clash.body.current.status], [409, 'cambio', 'pagada']);
  assert.equal((await change('pagada', { status: 'nueva' })).status, 200, 'el mismo estado no choca');
  // El correo de "enviada" lleva el envío guardado: tiene que ser el que se ve en el panel.
  await admin(path4 + '/shipping', { body: shipping });
  assert.deepEqual((await change('enviada', { status: 'pagada', shipping: null })).body.current.shipping, shipping);
  await settle();
  assert.equal(mails.length, 0);
  assert.equal((await change('enviada', { status: 'pagada', shipping })).body.changed, true);
  await settle(1);
  assert.equal(mails.length, 1);
});
