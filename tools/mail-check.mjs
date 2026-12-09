// Prueba del correo: npm run mail:test -- tu@correo.cl
// Manda UN correo de prueba con la configuración de .env (SMTP_*) y dice qué falló, si algo falla.
// Solo se corre a mano (nunca en npm test): con SMTP configurado, el correo es real.
import '../lib/config.mjs'; // lee .env
import nodemailer from 'nodemailer';
import { mailConfig } from '../mailer.mjs';

const to = process.argv[2];
const config = mailConfig();
if (!config) {
  const missing = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'].filter((name) => !process.env[name]?.trim());
  console.error('El correo está desactivado: falta ' + missing.join(', ') + ' en el archivo .env.');
  console.error('Mira la sección "Avisos por correo" del README para configurarlo con Gmail, Resend o Brevo.');
  process.exit(1);
}
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to || '')) {
  console.error('Indica a qué correo mandar la prueba: npm run mail:test -- tu@correo.cl');
  process.exit(1);
}

// Qué revisar según el error de nodemailer. Nunca se muestra la contraseña.
function explain(error) {
  const code = error.code || '';
  if (code === 'EAUTH' || [534, 535].includes(error.responseCode))
    return 'Autenticación: el servidor rechazó SMTP_USER o SMTP_PASS. Con Gmail, SMTP_PASS es una contraseña de aplicación (no la de tu cuenta); con Resend, la clave de la API y usuario "resend"; con Brevo, la clave SMTP.';
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED', 'EDNS', 'ENOTFOUND'].includes(code))
    return (
      'Conexión: no se pudo hablar con ' +
      config.host +
      ':' +
      config.port +
      '. Revisa SMTP_HOST y SMTP_PORT (465 usa SSL; 587 usa STARTTLS) y que la red no bloquee ese puerto.'
    );
  if (code === 'EENVELOPE' || [550, 551, 553, 554].includes(error.responseCode))
    return (
      'Remitente o destinatario: el servidor no aceptó enviar desde ' +
      config.from +
      '. Revisa MAIL_FROM: con Resend o Brevo debe ser de un dominio verificado (por ejemplo hola@amiguito3d.cl).'
    );
  return 'Error no reconocido. Revisa los datos de SMTP_* en .env.';
}

console.log(
  'Probando ' +
    config.host +
    ':' +
    config.port +
    (config.secure ? ' (SSL)' : ' (STARTTLS)') +
    ' como ' +
    config.user +
    '…'
);
const transport = nodemailer.createTransport({
  host: config.host,
  port: config.port,
  secure: config.secure,
  auth: { user: config.user, pass: config.pass },
  connectionTimeout: 15_000
});
try {
  await transport.verify();
  await transport.sendMail({
    from: { name: 'AMIGUITO 3D', address: config.from },
    to,
    subject: 'Prueba de correo · AMIGUITO 3D',
    text: 'Si lees esto, los avisos por correo de AMIGUITO 3D funcionan. Remitente: ' + config.from + '.'
  });
  console.log(
    'Listo: se mandó un correo de prueba a ' + to + ' desde ' + config.from + '. Revisa también la carpeta de spam.'
  );
} catch (error) {
  console.error('No se pudo mandar el correo.');
  console.error(explain(error));
  // El mensaje del servidor ayuda a diagnosticar; se quita la contraseña por si apareciera.
  console.error('Detalle: ' + String(error.message).replaceAll(config.pass, '••••'));
  process.exitCode = 1;
} finally {
  transport.close();
}
