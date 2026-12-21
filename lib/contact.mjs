// Formulario de contacto (preguntas frecuentes de la portada): guarda cada mensaje en pedidos/contacto.jsonl
// y avisa al taller por correo, con "responder a" el cliente. Usa la misma protección que el creador:
// el pase firmado de la página, el campo trampa y un límite por conexión.
import fs from 'node:fs';
import { ORDERS_DIR, CONTACT_FILE, CONTACT_STATES_FILE, HOUR, envNumber } from './config.mjs';
import { sendJson, readSmallJson, clientIp, forgetOlderThan, readJsonFile, updateJsonFile } from './http.mjs';
import { checkPass } from './pass.mjs';
import { cleanText, cleanNote, asText, EMAIL_FORMAT } from './order-rules.mjs';
import { sendContactEmail } from '../mailer.mjs';
import { CONTACT_EMAIL } from '../js/rules.js';

const CONTACT_MESSAGE_MAX = 1000;
const CONTACTS_SHOWN = 200;
const CONTACT_PER_HOUR = 5;
const sentByIp = new Map();
// Avisos por correo al taller en 24 h, entre todos los visitantes (CONTACT_DAILY_BUDGET): pasado el tope, los mensajes
// se siguen guardando (se ven en el panel) pero no se mandan, para que un bot no agote la cuota diaria del correo.
let mailedAt = [];
let quietUntil = 0; // hasta cuándo no se repite el aviso de tope lleno en la consola

export async function handleContact(request, response) {
  const ip = clientIp(request);
  // El límite por visitante va antes del pase: así un bot que ya llegó al tope no sigue llenando la lista de pases.
  forgetOlderThan(sentByIp, Date.now() - HOUR);
  if ((sentByIp.get(ip)?.length || 0) >= CONTACT_PER_HOUR) {
    request.resume();
    return sendJson(response, 429, {
      error:
        'Ya nos escribiste varias veces en la última hora. Inténtalo más tarde o escríbenos a ' + CONTACT_EMAIL + '.'
    });
  }
  const passProblem = checkPass(request.headers['x-amiguito-pass']);
  if (passProblem) {
    request.resume();
    return sendJson(response, 403, {
      error: 'No pudimos validar la página. Recárgala e inténtalo de nuevo.',
      code: 'pass'
    });
  }
  // Se cuenta apenas pasa el límite y se descuenta si no se guarda: contado al final, muchos envíos
  // simultáneos pasarían todos la revisión antes de que se cuente el primero.
  const now = Date.now();
  sentByIp.set(ip, [...(sentByIp.get(ip) || []), now]);
  let saved = false;
  try {
    saved = await saveContact(request, response, ip);
  } finally {
    if (!saved) {
      const times = sentByIp.get(ip) || [];
      if (times.includes(now)) times.splice(times.lastIndexOf(now), 1);
    }
  }
}
// Valida y guarda el mensaje. Devuelve true solo si quedó guardado.
async function saveContact(request, response, ip) {
  // 1000 letras con tildes pueden ocupar unos 2 KB; el margen cubre nombre, correo y comillas.
  const body = await readSmallJson(request, 8 * 1024);
  if (!body) return sendJson(response, 400, { error: 'No pudimos leer tu mensaje. Inténtalo de nuevo.' });
  // Campo trampa: está oculto para las personas, así que solo un programa lo llena.
  if (asText(body.website).trim()) {
    console.warn('Mensaje de contacto rechazado (campo trampa) desde ' + ip);
    return sendJson(response, 400, { error: 'No se pudo enviar el mensaje.' });
  }
  const name = cleanText(body.name, 80);
  const email = cleanText(body.email, 120);
  const message = cleanNote(body.message, CONTACT_MESSAGE_MAX + 1);
  if (!name) return sendJson(response, 400, { error: 'Escribe tu nombre.' });
  if (!EMAIL_FORMAT.test(email))
    return sendJson(response, 400, { error: 'Revisa tu correo: lo usaremos para responderte.' });
  if (!message) return sendJson(response, 400, { error: 'Escribe tu mensaje.' });
  if (message.length > CONTACT_MESSAGE_MAX)
    return sendJson(response, 400, { error: 'El mensaje puede tener hasta ' + CONTACT_MESSAGE_MAX + ' letras.' });

  const contact = { at: new Date().toISOString(), name, email, message };
  await fs.promises.mkdir(ORDERS_DIR, { recursive: true });
  await fs.promises.appendFile(CONTACT_FILE, JSON.stringify(contact) + '\n', 'utf8');
  sendJson(response, 201, { ok: true });
  // Como en las vistas previas, 0 = sin límite.
  const perDay = envNumber('CONTACT_DAILY_BUDGET', 50);
  mailedAt = mailedAt.filter((time) => time > Date.now() - 24 * HOUR);
  if (perDay > 0 && mailedAt.length >= perDay) {
    // Una sola línea por día lleno, no una por mensaje.
    if (!quietUntil || quietUntil < Date.now()) {
      console.warn(
        'Contacto: se llegó al tope de ' + perDay + ' avisos por correo en 24 h; los mensajes se guardan igual.'
      );
      quietUntil = mailedAt[0] + 24 * HOUR;
    }
    return true;
  }
  mailedAt.push(Date.now());
  // El correo va después de responder: sin SMTP o si falla, el mensaje ya quedó guardado y se ve en el panel.
  sendContactEmail(contact).then((mail) => {
    if (mail.configured && !mail.sent)
      console.error('Mensaje de contacto: FALLÓ el aviso por correo. ' + (mail.error || ''));
  });
  return true;
}

// Los últimos mensajes guardados (hasta CONTACTS_SHOWN), del más nuevo al más antiguo (solo para el panel).
// El archivo completo sigue en el disco. Cada uno lleva como id su número de línea (el archivo solo crece)
// y si ya fue respondido.
export async function readContacts() {
  let text = '';
  try {
    text = await fs.promises.readFile(CONTACT_FILE, 'utf8');
  } catch {
    return [];
  }
  const replied = await readJsonFile(CONTACT_STATES_FILE, {});
  const contacts = [];
  text.split('\n').forEach((line, index) => {
    try {
      const item = JSON.parse(line);
      const id = String(index);
      contacts.push({
        id,
        at: item.at,
        name: item.name,
        email: item.email,
        message: item.message,
        replied: id in replied
      });
    } catch {
      /* línea vacía o dañada */
    }
  });
  return contacts.slice(-CONTACTS_SHOWN).reverse();
}

// Marca un mensaje como respondido (o lo devuelve a nuevo). En fila, como los estados de las reservas:
// dos marcas casi juntas no se pisan. Un archivo dañado no se reemplaza (borraría las demás marcas).
export function markContact(id, replied) {
  return updateJsonFile(CONTACT_STATES_FILE, (states) => {
    if (replied) states[id] = { repliedAt: new Date().toISOString() };
    else delete states[id];
  });
}
