// Avisos por correo de cada reserva: uno al taller y una confirmación al cliente.
// Se activa definiendo SMTP_HOST, SMTP_USER y SMTP_PASS en .env; sin ellos no se envía nada.
import { formatPrice, SPECIES_LABELS, transferRows, addressLine, TRANSFER_DAYS } from './js/rules.js';

function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );
}

export function mailConfig(env = process.env) {
  const host = env.SMTP_HOST?.trim();
  const user = env.SMTP_USER?.trim();
  const pass = env.SMTP_PASS?.trim();
  if (!host || !user || !pass) return null;
  const port = Number(env.SMTP_PORT) || 465;
  return {
    host,
    port,
    secure: port === 465,
    user,
    pass,
    from: env.MAIL_FROM?.trim() || user,
    notifyTo: env.NOTIFY_TO?.trim() || user,
    siteUrl: env.SITE_URL?.trim().replace(/\/+$/, '') || ''
  };
}
// Con SITE_URL, el cierre termina con la dirección de la página (Mi pedido o el panel); sin ella, queda igual.
function withLink(closing, config, label, page) {
  return config.siteUrl ? closing + ' ' + label + ': ' + config.siteUrl + page : closing;
}

function layout(title, rows, closing) {
  const cells = rows
    .map(
      ([label, value]) =>
        '<tr><td style="padding:6px 16px 6px 0;color:#695a54;font-size:13px;vertical-align:top">' +
        escapeHtml(label) +
        '</td><td style="padding:6px 0;font-size:14px">' +
        escapeHtml(value) +
        '</td></tr>'
    )
    .join('');
  return (
    // Colores del modo claro de la paleta naranja (_paleta-naranja.scss), en hexadecimal: los correos no entienden sus
    // variables. La línea es el naranja del logo; el nombre y el título, el naranja para letras (5.9:1 sobre blanco).
    '<div style="font-family:Arial,Helvetica,sans-serif;color:#2a1b16;max-width:520px;border-top:4px solid #fb660f;padding-top:14px">' +
    '<p style="margin:0 0 12px;font-size:13px;font-weight:bold;letter-spacing:0.08em;color:#b43a00">AMIGUITO 3D</p>' +
    '<h2 style="font-size:20px;margin:0 0 14px;color:#b43a00">' +
    escapeHtml(title) +
    '</h2>' +
    '<table style="border-collapse:collapse">' +
    cells +
    '</table>' +
    '<p style="font-size:14px;line-height:1.6;margin:18px 0 0">' +
    escapeHtml(closing) +
    '</p></div>'
  );
}
function plain(title, rows, closing) {
  return title + '\n\n' + rows.map(([label, value]) => label + ': ' + value).join('\n') + '\n\n' + closing + '\n';
}

// Un aviso al taller: de AMIGUITO 3D, a NOTIFY_TO y con el asunto terminado en "· AMIGUITO 3D".
function shopMessage(config, { subject, title, rows, closing, ...extra }) {
  return {
    from: { name: 'AMIGUITO 3D', address: config.from },
    to: config.notifyTo,
    ...extra,
    subject: subject + ' · AMIGUITO 3D',
    text: plain(title, rows, closing),
    html: layout(title, rows, closing)
  };
}

function giftLine(order) {
  return order.giftTo ? 'Regalo para ' + order.giftTo : 'Es un regalo';
}

// Devuelve los dos mensajes listos para enviar: [aviso al taller, confirmación al cliente].
export function buildOrderEmails(order, config) {
  const from = { name: 'AMIGUITO 3D', address: config.from };
  const pet = order.petName || 'Sin nombre';
  const finish = order.finish === 'pintada' ? 'pintada por el taller' : 'en blanco';
  const quantity = Number(order.quantity) > 1 ? Number(order.quantity) : 1;
  const extras = order.extrasText ? ', ' + order.extrasText : '';
  const figure = order.measure + ', ' + finish + extras + ' · ' + formatPrice(order.price);
  const species = SPECIES_LABELS[order.species] || order.species || '';

  const shopRows = [
    ['Reserva', order.code],
    ['Figura', figure],
    ['Mascota', pet + (species ? ' (' + species + ')' : '')],
    ['Cliente', order.name],
    ['Correo', order.email],
    ...(order.phone ? [['Teléfono', order.phone]] : []),
    ...(addressLine(order) ? [['Envío a', addressLine(order)]] : [])
  ];
  if (quantity > 1) shopRows.push(['Cantidad', quantity + ' figuras iguales']);
  if (order.baseName) shopRows.push(['Nombre en la base', order.baseName]);
  if (order.notes) shopRows.push(['Comentarios', order.notes]);
  if (order.gift) shopRows.push(['Regalo', giftLine(order)]);
  if (order.gift && order.giftMessage) shopRows.push(['Dedicatoria', order.giftMessage]);
  shopRows.push([
    'Vista previa',
    order.previewFile
      ? 'Guardada como ' + order.previewFile + '. El 3D se genera solo y aparece en el panel.'
      : 'No se pudo guardar una copia'
  ]);
  // Pagada con Webpay: los correos salen recién con el pago confirmado y lo dicen.
  const paid = order.payment === 'webpay';
  if (paid) shopRows.push(['Pago', 'Pagada con Webpay']);
  if (order.bank) shopRows.push(['Pago', 'Por transferencia: márcala pagada al ver el depósito']);
  const shopTitle = (paid ? 'Nueva reserva pagada ' : 'Nueva reserva ') + order.code;
  const shopClosing = withLink(
    'Responde este correo para escribirle directamente al cliente. El detalle y el modelo están en el panel de reservas.',
    config,
    'Panel',
    '/admin.html'
  );

  const customerRows = [
    ['Código de reserva', order.code],
    [
      'Amiguito',
      (order.petName ? 'El amiguito de ' + order.petName : 'Tu amiguito') +
        ', ' +
        order.measure +
        ', ' +
        finish +
        extras
    ],
    ...(quantity > 1 ? [['Cantidad', quantity + ' amiguitos iguales']] : []),
    [paid ? 'Pagado' : 'Precio', formatPrice(order.price) + ' (envío por pagar)'],
    ...(addressLine(order) ? [['Envío a', addressLine(order)]] : []),
    ...(order.bank ? transferRows(order.bank) : [])
  ];
  const customerTitle = 'Hola ' + order.name + (paid ? ', recibimos tu pago' : ', recibimos tu reserva');
  const customerClosing = withLink(
    (paid
      ? 'Te avisaremos cuando empecemos a fabricar tu amiguito.'
      : order.bank
        ? 'Para confirmarla, transfiere ' +
          formatPrice(order.price) +
          ' a la cuenta de arriba dentro de ' +
          TRANSFER_DAYS +
          ' días y escribe el código ' +
          order.code +
          ' en el comentario de la transferencia. Te avisaremos apenas la recibamos.'
        : 'Pronto te escribiremos para confirmar el pago y el envío.') +
      ' Puedes ver en qué etapa va tu amiguito en la sección "Mi pedido" del sitio, con este código y tu correo. Si tienes alguna duda, responde este correo.',
    config,
    'Mi pedido',
    '/seguimiento.html'
  );

  return [
    {
      from,
      to: config.notifyTo,
      replyTo: { name: order.name, address: order.email },
      subject: shopTitle + ' · ' + order.measure + (order.finish === 'pintada' ? ' pintada' : '') + ' · ' + pet,
      text: plain(shopTitle, shopRows, shopClosing),
      html: layout(shopTitle, shopRows, shopClosing)
    },
    {
      from,
      to: { name: order.name, address: order.email },
      replyTo: config.notifyTo,
      subject: (paid ? 'Recibimos tu pago · reserva ' : 'Recibimos tu reserva ') + order.code + ' · AMIGUITO 3D',
      text: plain(customerTitle, customerRows, customerClosing),
      html: layout(customerTitle, customerRows, customerClosing)
    }
  ];
}

const STATUS_TEXT = {
  pagada: {
    subject: 'Confirmamos el pago de tu reserva',
    title: 'Recibimos tu pago',
    text: 'Te avisaremos cuando empecemos a fabricar tu amiguito.'
  },
  fabricacion: {
    subject: 'Tu amiguito está en fabricación',
    title: 'Tu amiguito está en fabricación',
    text: 'Ya estamos imprimiendo y terminando tu amiguito en el taller. Te avisaremos cuando salga.'
  },
  enviada: {
    subject: 'Tu amiguito va en camino',
    title: 'Tu amiguito va en camino',
    text: 'Tu amiguito ya salió del taller.'
  },
  cancelada: {
    subject: 'Tu reserva fue cancelada',
    title: 'Tu reserva fue cancelada',
    text: 'Si no esperabas este cambio o quieres retomarla, responde este correo y lo vemos contigo.'
  }
};
// Cancelada sola porque la transferencia no llegó (expireTransfers en lib/orders.mjs).
const EXPIRED_TEXT = {
  ...STATUS_TEXT.cancelada,
  text:
    'No recibimos tu transferencia en ' +
    TRANSFER_DAYS +
    ' días, así que la reserva se canceló. Si ya transferiste o quieres retomarla, responde este correo y lo vemos contigo.'
};

// Aviso al cliente de un cambio de estado. Devuelve null para los estados que no se avisan.
// Lleva solo datos que el cliente ya conoce (nunca las notas internas del panel).
export function buildStatusEmail(order, status, config) {
  const copy = status === 'cancelada' && order.expiredAt ? EXPIRED_TEXT : STATUS_TEXT[status];
  if (!copy) return null;
  const rows = [
    ['Código de reserva', order.code],
    ['Amiguito', (order.petName ? 'El amiguito de ' + order.petName : 'Tu amiguito') + ', ' + order.measure]
  ];
  if (status === 'enviada' && order.shipping?.carrier) rows.push(['Empresa de envío', order.shipping.carrier]);
  if (status === 'enviada' && order.shipping?.number) rows.push(['Número de seguimiento', order.shipping.number]);
  const title = 'Hola ' + order.name + ', ' + copy.title.charAt(0).toLowerCase() + copy.title.slice(1);
  const closing = withLink(
    copy.text +
      ' Puedes revisar en qué etapa va en la sección "Mi pedido" del sitio, con tu código y tu correo. Si tienes alguna duda, responde este correo.',
    config,
    'Mi pedido',
    '/seguimiento.html'
  );
  return {
    from: { name: 'AMIGUITO 3D', address: config.from },
    to: { name: order.name, address: order.email },
    replyTo: config.notifyTo,
    subject: copy.subject + ' ' + order.code + ' · AMIGUITO 3D',
    text: plain(title, rows, closing),
    html: layout(title, rows, closing)
  };
}

// Boleta de una reserva pagada por transferencia: al cliente, con el archivo adjunto.
// `file` es { filename, content (Buffer), contentType }.
export function buildReceiptEmail(order, file, config) {
  const rows = [
    ['Código de reserva', order.code],
    ['Amiguito', (order.petName ? 'El amiguito de ' + order.petName : 'Tu amiguito') + ', ' + order.measure]
  ];
  if (order.price) rows.push(['Total pagado', formatPrice(order.price)]);
  const title = 'Hola ' + order.name + ', aquí está tu boleta';
  const closing =
    'Adjuntamos la boleta de tu compra, pagada por transferencia. Guárdala como comprobante. Si tienes alguna duda, responde este correo.';
  return {
    from: { name: 'AMIGUITO 3D', address: config.from },
    to: { name: order.name, address: order.email },
    replyTo: config.notifyTo,
    subject: 'Tu boleta de la reserva ' + order.code + ' · AMIGUITO 3D',
    text: plain(title, rows, closing),
    html: layout(title, rows, closing),
    attachments: [file]
  };
}

function createTransport(nodemailer, config) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
    // Sin estos topes nodemailer espera 2 min para conectar y 10 de inactividad: subir una boleta quedaría colgado.
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000
  });
}

// Se conecta e ingresa al servidor de correo sin enviar nada (estado de los servicios del panel). Nunca lanza.
// `ok` decide, no el texto: si el servidor tiene varias direcciones y todas fallan, Node entrega un error sin mensaje.
export async function verifyMail({ config = mailConfig(), transport } = {}) {
  try {
    await (transport || createTransport((await import('nodemailer')).default, config)).verify();
    return { ok: true };
  } catch (error) {
    return { ok: false, code: error.code, error: error.message || String(error.code) };
  }
}
// Los envíos se llaman sin esperar (después de responder): si armar un mensaje lanzara, la promesa rechazada sin
// manejar botaría el servidor. Así nunca lanzan: devuelven `fallback` con el error.
function neverThrows(send, fallback) {
  return async (...args) => {
    try {
      return await send(...args);
    } catch (error) {
      return { ...fallback, error: error.message };
    }
  };
}
// Envía los mensajes a la vez (sin "pool", cada uno abre su conexión). `transport` permite probarlo sin enviar nada.
// Nunca lanza: devuelve cuáles salieron y el primer error.
function sendMessages(messages, config, transport) {
  const sending = sendNow(messages, config, transport);
  inFlight.add(sending);
  return sending.finally(() => inFlight.delete(sending));
}
// Los correos que están saliendo: al apagarse, el servidor los espera (nadie los reintenta).
const inFlight = new Set();
export const mailsDone = () => Promise.all(inFlight);
async function sendNow(messages, config, transport) {
  try {
    const sender = transport || createTransport((await import('nodemailer')).default, config);
    const results = await Promise.allSettled(messages.map((message) => sender.sendMail(message)));
    const error = results.find((result) => result.status === 'rejected')?.reason?.message;
    return { sent: results.map((result) => result.status === 'fulfilled'), error };
  } catch (error) {
    return { sent: messages.map(() => false), error: error.message };
  }
}
// Envía un solo mensaje, que arma `build(config)` (null si no corresponde). Nunca lanza, ni siquiera si armarlo
// falla. `options` ({ config, transport }) permite probarlo sin enviar nada.
const sendOne = neverThrows(
  async (build, { config = mailConfig(), transport } = {}) => {
    if (!config) return { configured: false, sent: false };
    const message = build(config);
    if (!message) return { configured: true, sent: false };
    const { sent, error } = await sendMessages([message], config, transport);
    return { configured: true, sent: sent[0], ...(error && { error }) };
  },
  { configured: true, sent: false }
);
export const sendStatusEmail = (order, status, options) =>
  sendOne((config) => buildStatusEmail(order, status, config), options);
export const sendReceiptEmail = (order, file, options) =>
  sendOne((config) => buildReceiptEmail(order, file, config), options);
// --- Alerta al taller cuando el servicio 3D deja de responder por la cuenta (sin créditos o clave inválida) ---
const ALERT_TEXT = {
  'sin-creditos': {
    subject: 'Tripo se quedó sin créditos',
    text: 'Las vistas previas están detenidas: la cuenta de Tripo no tiene créditos. Recarga créditos en el panel de Tripo; mientras tanto, los clientes ven el mensaje "La vista previa no está disponible".'
  },
  'clave-invalida': {
    subject: 'Tripo rechazó la clave',
    text: 'Las vistas previas están detenidas: Tripo no aceptó la clave. Revisa TRIPO_API_KEY en el archivo .env del servidor y reinícialo; mientras tanto, los clientes ven el mensaje "La vista previa no está disponible".'
  },
  'pago-revisar': {
    subject: 'Revisa un pago de Webpay',
    text: 'Webpay cobró un pago que el sitio no pudo confirmar solo (un monto distinto al de la reserva, o un segundo pago por la misma figura). La reserva no se borra: revisa el pago en el portal de Transbank y, si corresponde, devuelve el cobro o márcala a mano. El detalle va arriba.'
  },
  caido: {
    subject: 'Tripo no responde hace más de una hora',
    text: 'Los clientes que intentan crear una vista previa reciben un error: Tripo no responde (servicio caído o sin conexión desde el servidor). Revisa el estado de Tripo y la conexión del servidor. Si se arregla solo no hace falta nada: el sitio vuelve a funcionar en cuanto Tripo responda.'
  }
};
export function buildProviderAlertEmail(kind, detail, config) {
  const copy = ALERT_TEXT[kind];
  if (!copy) return null;
  return shopMessage(config, {
    subject: copy.subject,
    title: 'Aviso del sitio: ' + copy.subject.charAt(0).toLowerCase() + copy.subject.slice(1),
    rows: [
      ['Fecha', new Date().toLocaleString('es-CL')],
      ['Detalle técnico', detail || '']
    ],
    closing: copy.text
  });
}
export const sendProviderAlert = (kind, detail, options) =>
  sendOne((config) => buildProviderAlertEmail(kind, detail, config), options);

// --- Aviso al taller cuando una reserva pagada queda sin 3D. tries: los pedidos que fallaron (0 = falló en el servicio) ---
export function buildModelFailedEmail(code, tries, detail, config) {
  const subject = 'La figura ' + code + ' quedó sin 3D';
  const reason = tries ? ' después de ' + tries + (tries === 1 ? ' intento' : ' intentos') : '';
  return shopMessage(config, {
    subject,
    title: 'Aviso del sitio: ' + subject.charAt(0).toLowerCase() + subject.slice(1),
    rows: [
      ['Fecha', new Date().toLocaleString('es-CL')],
      ['Detalle técnico', detail || '']
    ],
    closing:
      'No se pudo generar el 3D de la reserva ' + code + reason + '. Reinténtalo desde el panel con «Reintentar 3D».'
  });
}
export const sendModelFailedAlert = (code, tries, detail, options) =>
  sendOne((config) => buildModelFailedEmail(code, tries, detail, config), options);

// --- Aviso diario al taller con las reservas atrasadas (ver overdueReason en lib/order-rules.mjs) ---
export function buildOverdueEmail(items, config) {
  if (!items.length) return null;
  const title = items.length === 1 ? 'Hay 1 reserva atrasada' : 'Hay ' + items.length + ' reservas atrasadas';
  return shopMessage(config, {
    subject: title,
    title,
    rows: items.map((item) => [item.code, item.reason + (item.name ? ' · ' + item.name : '')]),
    closing: 'Revísalas en el panel. Este aviso llega una vez al día mientras sigan atrasadas.'
  });
}
export const sendOverdueAlert = (items, options) => sendOne((config) => buildOverdueEmail(items, config), options);

// --- Mensaje del formulario de contacto: llega al taller y se responde directo al cliente ---
export function buildContactEmail(contact, config) {
  return shopMessage(config, {
    replyTo: { name: contact.name, address: contact.email },
    subject: 'Mensaje de contacto de ' + contact.name,
    title: 'Mensaje de ' + contact.name,
    rows: [
      ['Nombre', contact.name],
      ['Correo', contact.email],
      ['Mensaje', contact.message]
    ],
    closing: 'Responde este correo para escribirle directamente. También quedó en el panel.'
  });
}
export const sendContactEmail = (contact, options) => sendOne((config) => buildContactEmail(contact, config), options);

export const sendOrderEmails = neverThrows(
  async (order) => {
    const config = mailConfig();
    if (!config) return { configured: false, shop: false, customer: false };
    const { sent, error } = await sendMessages(buildOrderEmails(order, config), config);
    return { configured: true, shop: sent[0], customer: sent[1], error };
  },
  { configured: true, shop: false, customer: false }
);
