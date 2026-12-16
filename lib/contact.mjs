// Formulario de contacto (preguntas frecuentes de la portada): guarda cada mensaje en pedidos/contacto.jsonl
// y avisa al taller por correo, con "responder a" el cliente. Usa la misma protección que el creador:
// el pase firmado de la página, el campo trampa y un límite por conexión.
import fs from 'node:fs';
import { ORDERS_DIR, CONTACT_FILE, HOUR } from './config.mjs';
import { sendJson, readSmallJson, clientIp, forgetOlderThan } from './http.mjs';
import { checkPass } from './pass.mjs';
import { cleanText, cleanNote, asText, EMAIL_FORMAT } from './order-rules.mjs';
import { sendContactEmail } from '../mailer.mjs';

const CONTACT_MESSAGE_MAX = 1000;
const CONTACTS_SHOWN = 200;
const CONTACT_PER_HOUR = 5;
const sentByIp = new Map();

export async function handleContact(request, response) {
  const ip = clientIp(request);
  const passProblem = checkPass(request.headers['x-amiguito-pass']);
  if (passProblem) {
    request.resume();
    return sendJson(response, 403, {
      error: 'No pudimos validar la página. Recárgala e inténtalo de nuevo.',
      code: 'pass'
    });
  }
  forgetOlderThan(sentByIp, Date.now() - HOUR);
  if ((sentByIp.get(ip)?.length || 0) >= CONTACT_PER_HOUR) {
    request.resume();
    return sendJson(response, 429, {
      error:
        'Ya nos escribiste varias veces en la última hora. Inténtalo más tarde o escríbenos a contacto.amiguito3D@gmail.com.'
    });
  }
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
  sentByIp.set(ip, [...(sentByIp.get(ip) || []), Date.now()]);
  sendJson(response, 201, { ok: true });
  // El correo va después de responder: sin SMTP o si falla, el mensaje ya quedó guardado y se ve en el panel.
  sendContactEmail(contact).then((mail) => {
    if (mail.configured && !mail.sent)
      console.error('Mensaje de contacto: FALLÓ el aviso por correo. ' + (mail.error || ''));
  });
}

// Los últimos mensajes guardados (hasta CONTACTS_SHOWN), del más nuevo al más antiguo (solo para el panel).
// El archivo completo sigue en el disco.
export async function readContacts() {
  let text = '';
  try {
    text = await fs.promises.readFile(CONTACT_FILE, 'utf8');
  } catch {
    return [];
  }
  const contacts = [];
  for (const line of text.split('\n')) {
    try {
      const item = JSON.parse(line);
      contacts.push({ at: item.at, name: item.name, email: item.email, message: item.message });
    } catch {
      /* línea vacía o dañada */
    }
  }
  return contacts.slice(-CONTACTS_SHOWN).reverse();
}
