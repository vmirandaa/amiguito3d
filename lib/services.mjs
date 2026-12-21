// "Estado de los servicios" del panel: prueba de verdad cada conexión (Tripo, Webpay, correo y disco) sin gastar
// créditos, crear cobros ni enviar correos.
// Cada servicio queda en 'ok', 'error' u 'off' (sin configurar), con un motivo corto. El detalle técnico va a la consola.
import { ORDERS_DIR, provider } from './config.mjs';
import { canWrite } from './health.mjs';
import { pingWebpay, webpaySetup } from './webpay.mjs';
import { mailConfig, verifyMail } from '../mailer.mjs';
import { readOrders } from './orders.mjs';

const CHECK_LIMIT = 15_000;
const FRESH_FOR = 60_000; // varias pestañas o "Actualizar" seguidos no repiten las pruebas

const ok = (detail = '') => ({ state: 'ok', detail });
const off = (detail) => ({ state: 'off', detail });
const failed = (detail, cause) => ({ state: 'error', detail, cause });

async function checkTripo() {
  if (!provider.configured()) return off('Falta ' + provider.keyName + '. Las vistas previas están desactivadas.');
  try {
    const balance = await provider.balance();
    const left = 'Quedan ' + Math.floor(balance).toLocaleString('es-CL') + ' créditos.';
    // Sin saldo para un 3D, un cliente podría pagar y su figura quedar sin modelo.
    return balance < provider.creditsPerModel() ? failed(left + ' No alcanza para un 3D.') : ok(left);
  } catch (error) {
    return failed(
      [2, 1002].includes(error.code) ? 'Tripo rechazó la clave.' : 'Error de comunicación con Tripo.',
      error
    );
  }
}
async function checkWebpay() {
  const setup = webpaySetup();
  if (!setup) return off('Faltan las claves de Webpay. No se cobra en línea.');
  if (setup.off) return failed('Desactivado: ' + setup.off);
  // El último pago confirmado: dice si además de responder se está cobrando.
  const paid = (await readOrders())
    .filter((order) => order.payment === 'webpay')
    .flatMap((order) => order.history.filter((step) => step.status === 'pagada').map((step) => step.at));
  const lastPaymentAt = paid.sort().at(-1);
  try {
    await pingWebpay(setup);
    return { ...ok(), lastPaymentAt };
  } catch (error) {
    const rejected = [401, 403].includes(error.httpStatus);
    return {
      ...failed(rejected ? 'Webpay rechazó las claves.' : 'Error de comunicación con Webpay.', error),
      lastPaymentAt
    };
  }
}
async function checkMail() {
  if (!mailConfig()) return off('Faltan los datos SMTP. No se envían correos.');
  const { ok: connected, error, code } = await verifyMail();
  if (connected) return ok();
  return failed(
    code === 'EAUTH' ? 'El correo rechazó el usuario o la clave.' : 'Error de comunicación con el servidor de correo.',
    new Error(error)
  );
}
async function checkDisk() {
  return (await canWrite(ORDERS_DIR))
    ? ok()
    : failed('No se pueden guardar reservas: el disco está lleno o sin permiso de escritura.');
}
const CHECKS = { tripo: checkTripo, webpay: checkWebpay, mail: checkMail, disk: checkDisk };

// Desde cuándo falla cada uno. shortcut: en memoria y solo se revisa con el panel abierto, así que es la hora en que
// se detectó, no la de la caída; para saber la hora exacta habría que revisar siempre desde el servidor.
const failing = new Map(); // servicio → { since, logged }
async function runCheck(id) {
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => resolve(failed('No respondió en ' + CHECK_LIMIT / 1000 + ' segundos.')), CHECK_LIMIT);
  });
  const check = CHECKS[id]().catch((error) => failed('No se pudo revisar.', error));
  const { cause, ...result } = await Promise.race([check, limit]);
  clearTimeout(timer);
  if (result.state !== 'error') {
    failing.delete(id);
    return { id, ...result };
  }
  // A la consola solo cuando empieza a fallar o cambia el motivo, no en cada revisión.
  const logged = result.detail + (cause ? ' ' + cause.message : '');
  const before = failing.get(id);
  if (before?.logged !== logged) console.error('Estado de los servicios (' + id + '): ' + logged);
  const since = before?.since || new Date().toISOString();
  failing.set(id, { since, logged });
  return { id, ...result, since };
}

let last = null; // { at, result }: result es la promesa, así dos pedidos a la vez comparten la misma prueba
export function servicesStatus(now = Date.now()) {
  if (!last || now - last.at >= FRESH_FOR) last = { at: now, result: Promise.all(Object.keys(CHECKS).map(runCheck)) };
  return last.result;
}
