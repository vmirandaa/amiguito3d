// Muestra de todos los correos del sitio, sin enviar nada: npm run correos
// Escribe .verify/correos.html (fuera de git y fuera de lo que publica el servidor) con datos de ejemplo.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/config.mjs';
import {
  buildOrderEmails,
  buildStatusEmail,
  buildReceiptEmail,
  buildProviderAlertEmail,
  buildContactEmail
} from '../mailer.mjs';

const config = { from: 'hola@amiguito3d.cl', notifyTo: 'taller@amiguito3d.cl' };
const order = {
  code: 'F-7K2M9QXA',
  name: 'Camila Rojas',
  email: 'camila@ejemplo.cl',
  petName: 'Toby',
  species: 'perro',
  measure: '12 cm',
  finish: 'pintada',
  extrasText: 'alcancía, estilo animado, base con nombre',
  baseName: 'Toby',
  quantity: 2,
  price: 139900,
  notes: 'Tiene una mancha café en la oreja izquierda.',
  gift: true,
  giftTo: 'mi mamá',
  giftMessage: '¡Feliz cumpleaños! Para que Toby te acompañe siempre.',
  previewFile: 'F-7K2M9QXA-vista.png',
  shipping: { carrier: 'Starken', number: '123456789' }
};
const [shop, customer] = buildOrderEmails(order, config);
const emails = [
  ['Nueva reserva (al taller)', shop],
  ['Reserva recibida (al cliente)', customer],
  ['Pago confirmado (al cliente)', buildStatusEmail(order, 'pagada', config)],
  ['En fabricación (al cliente)', buildStatusEmail(order, 'fabricacion', config)],
  ['Figura enviada (al cliente)', buildStatusEmail(order, 'enviada', config)],
  ['Reserva cancelada (al cliente)', buildStatusEmail(order, 'cancelada', config)],
  ['Boleta de una transferencia (al cliente, con el archivo adjunto)', buildReceiptEmail(order, null, config)],
  [
    'Mensaje de contacto (al taller)',
    buildContactEmail(
      { name: 'Javier Soto', email: 'javier@ejemplo.cl', message: '¿Hacen figuras de dos mascotas juntas?' },
      config
    )
  ],
  ['Alerta: Tripo sin créditos (al taller)', buildProviderAlertEmail('sin-creditos', 'code 2010', config)],
  ['Alerta: Tripo rechazó la clave (al taller)', buildProviderAlertEmail('clave-invalida', 'code 1002', config)],
  [
    'Alerta: Tripo no responde (al taller)',
    buildProviderAlertEmail('caido', 'Falla desde las 14:05. fetch failed', config)
  ]
];

const escape = (value) =>
  String(value).replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
const who = (value) => (typeof value === 'string' ? value : value.name + ' <' + value.address + '>');
const cards = emails
  .map(
    ([label, mail]) => `
<section>
  <h2>${escape(label)}</h2>
  <p class="meta"><b>Asunto:</b> ${escape(mail.subject)}<br><b>De:</b> ${escape(who(mail.from))} · <b>Para:</b> ${escape(who(mail.to))}${mail.replyTo ? ' · <b>Responder a:</b> ' + escape(who(mail.replyTo)) : ''}</p>
  <div class="mail">${mail.html}</div>
  <details><summary>Versión solo texto</summary><pre>${escape(mail.text)}</pre></details>
</section>`
  )
  .join('\n');
const page = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Correos de AMIGUITO 3D (muestra)</title>
<meta name="claude:search" content="Muestra de los correos que envía el sitio AMIGUITO 3D: confirmación de reserva, cambios de estado, mensajes de contacto y avisos al taller. Cada correo aparece con su asunto, remitente y destinatario, con datos de ejemplo.">
<style>
  body { margin: 0; padding: 24px 16px; background: #e9ecf1; font: 15px/1.5 system-ui, sans-serif; color: #1d2433; }
  h1 { font-size: 22px; margin: 0 0 4px; } .intro { margin: 0 0 24px; color: #555; }
  section { background: #fff; border-radius: 8px; padding: 16px 20px; margin: 0 auto 20px; max-width: 640px; box-shadow: 0 1px 3px #0002; }
  h2 { font-size: 16px; margin: 0 0 6px; } .meta { font-size: 13px; color: #555; margin: 0 0 12px; }
  .mail { border: 1px solid #dde; border-radius: 6px; padding: 16px; background: #fff; color: #242922; overflow-x: auto; }
  pre { white-space: pre-wrap; font-size: 13px; background: #f5f6f8; padding: 12px; border-radius: 6px; }
</style></head><body>
<h1>Correos del sitio (muestra)</h1>
<p class="intro">Así se ven los correos que manda el sitio. Los nombres, códigos y direcciones son de ejemplo: no se envió nada.</p>
${cards}
</body></html>
`;
const out = path.join(ROOT, '.verify', 'correos.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, page);
console.log('Listo: ' + out);
