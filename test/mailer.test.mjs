// Pruebas de los correos de cada reserva (sin enviar nada). Se corren con: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mailConfig,
  buildOrderEmails,
  buildStatusEmail,
  sendStatusEmail,
  mailsDone,
  buildOverdueEmail,
  buildReceiptEmail,
  sendReceiptEmail,
  buildModelFailedEmail,
  sendModelFailedAlert
} from '../mailer.mjs';

const config = mailConfig({ SMTP_HOST: 'smtp.prueba.test', SMTP_USER: 'taller@prueba.test', SMTP_PASS: 'x' });
const order = {
  code: 'F-ABCDEF12',
  measure: '10 cm',
  finish: 'blanco',
  price: 22990,
  quantity: 1,
  name: 'Ana',
  email: 'ana@prueba.test',
  petName: 'Luna',
  species: 'perro',
  previewFile: 'F-ABCDEF12-vista.png'
};

test('sin SMTP_HOST, SMTP_USER o SMTP_PASS los correos quedan desactivados', () => {
  assert.equal(mailConfig({}), null);
  assert.equal(mailConfig({ SMTP_HOST: 'h', SMTP_USER: 'u' }), null);
});

test('la configuración usa el puerto 465 seguro y el usuario como remitente por defecto', () => {
  assert.equal(config.port, 465);
  assert.equal(config.secure, true);
  assert.equal(config.from, 'taller@prueba.test');
  assert.equal(config.notifyTo, 'taller@prueba.test');
  assert.equal(mailConfig({ SMTP_HOST: 'h', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_PORT: '587' }).secure, false);
});

test('el aviso va al taller y responde al cliente; la confirmación va al cliente', () => {
  const [shop, customer] = buildOrderEmails(order, config);
  assert.equal(shop.to, 'taller@prueba.test');
  assert.deepEqual(shop.replyTo, { name: 'Ana', address: 'ana@prueba.test' });
  assert.equal(shop.subject, 'Nueva reserva F-ABCDEF12 · 10 cm · Luna');
  assert.deepEqual(customer.to, { name: 'Ana', address: 'ana@prueba.test' });
  assert.equal(customer.subject, 'Recibimos tu reserva F-ABCDEF12 · AMIGUITO 3D');
  assert.match(customer.text, /\$22\.990/);
});

test('la figura pintada, los extras y la cantidad aparecen en el aviso al taller', () => {
  const [shop] = buildOrderEmails(
    { ...order, finish: 'pintada', extrasText: 'alcancía', quantity: 3, baseName: 'Luna' },
    config
  );
  assert.match(shop.subject, /10 cm pintada/);
  assert.match(shop.text, /pintada por el taller, alcancía/);
  assert.match(shop.text, /Cantidad: 3 figuras iguales/);
  assert.match(shop.text, /Nombre en la base: Luna/);
});

test('los datos del cliente se escapan en la versión HTML', () => {
  const [shop] = buildOrderEmails({ ...order, name: '<script>x</script>' }, config);
  assert.doesNotMatch(shop.html, /<script>/);
  assert.match(shop.html, /&lt;script&gt;/);
});

test('un regalo aparece en el aviso al taller con su dedicatoria, escapada en HTML', () => {
  const gift = { ...order, gift: true, giftTo: '<b>Javiera</b>', giftMessage: '¡Feliz cumpleaños!' };
  const [shop] = buildOrderEmails(gift, config);
  assert.match(shop.text, /Regalo: Regalo para <b>Javiera<\/b>/);
  assert.match(shop.text, /Dedicatoria: ¡Feliz cumpleaños!/);
  assert.doesNotMatch(shop.html, /<b>Javiera/);
  assert.match(shop.html, /&lt;b&gt;Javiera&lt;\/b&gt;/);
  const [plainShop] = buildOrderEmails({ ...order, gift: true }, config);
  assert.match(plainShop.text, /Regalo: Es un regalo/);
  assert.doesNotMatch(buildOrderEmails(order, config)[0].text, /Regalo/);
});

test('el aviso de estado sale para pagada, en fabricación, enviada y cancelada, al cliente y sin notas internas', () => {
  const withSecrets = { ...order, internalNotes: 'NOTA-SECRETA', notes: 'comentario' };
  assert.equal(buildStatusEmail(withSecrets, 'nueva', config), null);
  const making = buildStatusEmail(withSecrets, 'fabricacion', config);
  assert.equal(making.subject, 'Tu amiguito está en fabricación F-ABCDEF12 · AMIGUITO 3D');
  assert.doesNotMatch(making.text + making.html, /NOTA-SECRETA/);
  const paid = buildStatusEmail(withSecrets, 'pagada', config);
  assert.deepEqual(paid.to, { name: 'Ana', address: 'ana@prueba.test' });
  assert.equal(paid.subject, 'Confirmamos el pago de tu reserva F-ABCDEF12 · AMIGUITO 3D');
  assert.match(paid.text, /recibimos tu pago/);
  assert.match(paid.text, /Mi pedido/);
  const cancelled = buildStatusEmail(withSecrets, 'cancelada', config);
  const expired = buildStatusEmail({ ...withSecrets, expiredAt: '2026-12-21' }, 'cancelada', config);
  assert.match(expired.text, /No recibimos tu transferencia en 7 días/);
  assert.doesNotMatch(cancelled.text, /transferencia/);
  assert.equal(cancelled.subject, 'Tu reserva fue cancelada F-ABCDEF12 · AMIGUITO 3D');
  assert.match(cancelled.text, /Mi pedido/);
  for (const message of [paid, cancelled]) assert.doesNotMatch(message.text + message.html, /NOTA-SECRETA/);
});

test('el aviso de envío incluye la empresa y el número de seguimiento cuando existen', () => {
  const shipping = { carrier: 'Starken', number: 'ST-123<b>' };
  const shipped = buildStatusEmail({ ...order, shipping }, 'enviada', config);
  assert.equal(shipped.subject, 'Tu amiguito va en camino F-ABCDEF12 · AMIGUITO 3D');
  assert.match(shipped.text, /Empresa de envío: Starken/);
  assert.match(shipped.text, /Número de seguimiento: ST-123<b>/);
  assert.match(shipped.html, /ST-123&lt;b&gt;/);
  assert.match(shipped.text, /Mi pedido/);
  assert.doesNotMatch(buildStatusEmail(order, 'enviada', config).text, /seguimiento:/);
});

test('sendStatusEmail usa el transporte que se le pase y nunca lanza', async () => {
  const sent = [];
  const transport = { sendMail: async (message) => sent.push(message) };
  assert.deepEqual(await sendStatusEmail(order, 'pagada', { config, transport }), { configured: true, sent: true });
  assert.equal(sent.length, 1);
  const failing = { sendMail: async () => Promise.reject(new Error('sin red')) };
  assert.deepEqual(await sendStatusEmail(order, 'pagada', { config, transport: failing }), {
    configured: true,
    sent: false,
    error: 'sin red'
  });
  assert.deepEqual(await sendStatusEmail(order, 'pagada', { config: null }), { configured: false, sent: false });
  // Si armar el mensaje falla (reserva dañada), tampoco lanza: se llama sin esperar y botaría el servidor.
  const broken = await sendStatusEmail(null, 'pagada', { config, transport });
  assert.equal(broken.sent, false);
  assert.ok(broken.error);
});

test('aviso de reservas atrasadas: al taller, con cada código y motivo; sin atrasadas no hay correo', () => {
  const message = buildOverdueEmail(
    [
      { code: 'F-AAAA0001', name: 'Ana', reason: 'Sin atender hace más de 1 día' },
      { code: 'F-BBBB0002', name: '', reason: 'Pagada y sin enviar hace más de 7 días' }
    ],
    config
  );
  assert.equal(message.to, config.notifyTo);
  assert.match(message.subject, /2 reservas atrasadas/);
  assert.match(message.text, /F-AAAA0001[\s\S]*Sin atender hace más de 1 día · Ana/);
  assert.match(message.html, /F-BBBB0002/);
  assert.equal(buildOverdueEmail([], config), null);
});

test('reserva pagada con Webpay: los correos dicen que se recibió el pago', () => {
  const [shop, customer] = buildOrderEmails({ ...order, payment: 'webpay' }, config);
  assert.match(shop.subject, /^Nueva reserva pagada/);
  assert.match(shop.text, /Pagada con Webpay/);
  assert.match(customer.subject, /^Recibimos tu pago/);
  assert.match(customer.text, /empecemos a fabricar/);
  assert.doesNotMatch(customer.text, /confirmar el pago/);
});

test('reserva por transferencia: el cliente recibe los datos de la cuenta y el monto; el taller sabe que está por confirmar', () => {
  const bank = { bank: 'Banco Prueba', accountType: '', number: '123', holder: 'Taller', rut: '1-9', email: '' };
  const [shop, customer] = buildOrderEmails({ ...order, payment: 'transfer', bank }, config);
  assert.match(shop.text, /Por transferencia/);
  assert.match(customer.text, /Banco Prueba[\s\S]*123[\s\S]*Taller/);
  assert.match(customer.text, /transfiere \$22\.990/);
  assert.match(customer.text, new RegExp(order.code));
  assert.doesNotMatch(customer.text, /Tipo de cuenta/, 'lo que falta no se muestra');
});

test('la boleta va al cliente con el archivo adjunto y sin notas internas; sin correo configurado no se envía', async () => {
  const file = {
    filename: 'boleta-' + order.code + '.pdf',
    content: Buffer.from('%PDF-1.4'),
    contentType: 'application/pdf'
  };
  const mail = buildReceiptEmail({ ...order, internalNotes: 'No mostrar' }, file, config);
  assert.equal(mail.to.address, order.email);
  assert.match(mail.subject, new RegExp('boleta.*' + order.code, 'i'));
  assert.deepEqual(mail.attachments, [file]);
  assert.doesNotMatch(mail.text + mail.html, /No mostrar/);

  const sent = [];
  const transport = { sendMail: async (message) => sent.push(message) };
  assert.deepEqual(await sendReceiptEmail(order, file, { config, transport }), { configured: true, sent: true });
  assert.equal(sent[0].attachments[0].filename, file.filename);
  assert.deepEqual(await sendReceiptEmail(order, file, { config: null }), { configured: false, sent: false });
});

test('con SITE_URL los correos enlazan a Mi pedido (cliente) y al panel (taller); sin ella el texto no cambia', () => {
  const site = mailConfig({
    SMTP_HOST: 'smtp.prueba.test',
    SMTP_USER: 'taller@prueba.test',
    SMTP_PASS: 'x',
    SITE_URL: ' https://amiguito.test/ '
  });
  const [shop, customer] = buildOrderEmails(order, site);
  assert.match(customer.text, /Mi pedido: https:\/\/amiguito\.test\/seguimiento\.html\n$/);
  assert.match(customer.html, /https:\/\/amiguito\.test\/seguimiento\.html/);
  assert.match(shop.text, /Panel: https:\/\/amiguito\.test\/admin\.html\n$/);
  assert.match(buildStatusEmail(order, 'pagada', site).text, /Mi pedido: https:\/\/amiguito\.test\/seguimiento\.html/);

  const [plainShop, plainCustomer] = buildOrderEmails(order, config);
  assert.doesNotMatch(plainCustomer.text + plainShop.text, /https?:|seguimiento\.html|admin\.html/);
  assert.doesNotMatch(buildStatusEmail(order, 'pagada', config).text, /https?:/);
  assert.equal(
    mailConfig({ ...process.env, SMTP_HOST: 'h', SMTP_USER: 'u', SMTP_PASS: 'p', SITE_URL: ' ' }).siteUrl,
    ''
  );
});

test('el aviso de una figura sin 3D va al taller con el código y cómo reintentarlo; sin SMTP no sale', async () => {
  const mail = buildModelFailedEmail('F-ABCDEF12', 3, 'Tripo: sin respuesta', config);
  assert.equal(mail.to, config.notifyTo);
  assert.equal(mail.subject, 'La figura F-ABCDEF12 quedó sin 3D · AMIGUITO 3D');
  assert.match(
    mail.text,
    /No se pudo generar el 3D de la reserva F-ABCDEF12 después de 3 intentos\. Reinténtalo desde el panel con «Reintentar 3D»\./
  );
  assert.match(mail.text, /Tripo: sin respuesta/);
  // Falló dentro del servicio: no se cuentan intentos.
  assert.match(buildModelFailedEmail('F-ABCDEF12', 0, '', config).text, /reserva F-ABCDEF12\. Reinténtalo/);
  assert.deepEqual(await sendModelFailedAlert('F-ABCDEF12', 3, '', { config: null }), {
    configured: false,
    sent: false
  });
});

test('mailsDone espera los correos que están saliendo (el servidor no se apaga antes)', async () => {
  let sent = false;
  const transport = { sendMail: () => new Promise((resolve) => setTimeout(() => resolve((sent = true)), 50)) };
  sendStatusEmail(order, 'pagada', { config, transport });
  await mailsDone();
  assert.equal(sent, true);
});
