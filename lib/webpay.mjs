// Pago con Webpay Plus de Transbank (https://www.transbankdevelopers.cl/referencia/webpay): crear la transacción,
// llevar al cliente a pagar y confirmarla cuando vuelve. A diferencia de otras pasarelas, Transbank no avisa al
// servidor: el pago solo queda firme si el sitio lo confirma ("commit") cuando el cliente regresa.
// Sin WEBPAY_COMMERCE_CODE y WEBPAY_API_KEY el sitio reserva sin cobrar en línea. WEBPAY_API_BASE elige el ambiente:
// https://webpay3gint.transbank.cl para probar con tarjetas de prueba, https://webpay3g.transbank.cl para cobrar.

const PRODUCTION = 'https://webpay3g.transbank.cl';
const API = '/rswebpaytransaction/api/webpay/v1.2/transactions';

// { commerceCode, apiKey, apiBase, siteUrl } o, si el pago no se puede activar, { off: motivo } (null si no hay claves).
// Cobrando de verdad exige SITE_URL con https: Transbank no acepta sitios sin HTTPS, y sin ella el cliente volvería
// a una dirección armada con el encabezado Host (interna detrás de un proxy, o falsificable) y siempre con http://.
export function webpaySetup(env = process.env) {
  const commerceCode = env.WEBPAY_COMMERCE_CODE?.trim();
  const apiKey = env.WEBPAY_API_KEY?.trim();
  if (!commerceCode || !apiKey) return null;
  const apiBase = (env.WEBPAY_API_BASE?.trim() || PRODUCTION).replace(/\/$/, '');
  const siteUrl = env.SITE_URL?.trim().replace(/\/$/, '') || '';
  if (apiBase === PRODUCTION && !siteUrl.startsWith('https://'))
    return { off: 'para cobrar con Webpay falta SITE_URL con https:// (la dirección pública del sitio).' };
  // El ambiente de prueba de Transbank acepta tarjetas de prueba: olvidado en el sitio publicado, daría por pagadas
  // reservas que nadie pagó. Por eso se pide decirlo con WEBPAY_PRUEBA=true. (El simulador local va por http.)
  if (apiBase !== PRODUCTION && apiBase.startsWith('https://') && env.WEBPAY_PRUEBA?.trim() !== 'true')
    return {
      off: 'WEBPAY_API_BASE es el ambiente de prueba de Transbank: define WEBPAY_PRUEBA=true si es a propósito.'
    };
  return { commerceCode, apiKey, apiBase, siteUrl };
}
export function webpayConfig(env = process.env) {
  const setup = webpaySetup(env);
  return setup && !setup.off ? setup : null;
}
// A dónde puede enviar un formulario el navegador para ir a pagar (va en la política de contenido de las páginas).
// Con el simulador local la página de pago se abre con el nombre de red del computador, que cambia: cualquier http.
export function webpayFormOrigin(env = process.env) {
  const config = webpayConfig(env);
  if (!config) return '';
  return config.apiBase.startsWith('https://') ? new URL(config.apiBase).origin : 'http:';
}

// En qué quedó un pago, para el resto del sitio.
export const PAY_STATUS = { PENDING: 1, PAID: 2, REJECTED: 3 };

// Llama a la API. Un error lleva `httpStatus` si Transbank respondió (4xx, 5xx); sin él, no hubo respuesta (red).
async function call(config, method, endpoint, body) {
  const response = await fetch(config.apiBase + endpoint, {
    method,
    headers: {
      'Tbk-Api-Key-Id': config.commerceCode,
      'Tbk-Api-Key-Secret': config.apiKey,
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000)
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error('Webpay respondió ' + response.status + ' en ' + method + ': ' + text.slice(0, 200));
    error.status = 502;
    error.httpStatus = response.status;
    error.body = text;
    throw error;
  }
  return JSON.parse(text);
}
// Lo que devuelven confirmar y consultar, reducido a lo que el sitio usa. Pagada solo con las dos condiciones que
// exige Transbank: response_code exactamente 0 y status exactamente AUTHORIZED.
function payment(result) {
  const paid = result?.response_code === 0 && result?.status === 'AUTHORIZED';
  return {
    status: paid ? PAY_STATUS.PAID : result?.status === 'INITIALIZED' ? PAY_STATUS.PENDING : PAY_STATUS.REJECTED,
    commerceOrder: String(result?.buy_order || ''),
    amount: Number(result?.amount)
  };
}

// Crea la transacción de una reserva. El cliente va a pagar enviando un formulario POST a `payUrl` con el campo
// token_ws = `token` (así lo pide Transbank); tiene 5 minutos para empezar.
export async function createWebpayPayment(config, { code, amount, baseUrl }) {
  const result = await call(config, 'POST', API, {
    buy_order: code,
    session_id: code,
    amount,
    return_url: baseUrl + '/api/webpay/return'
  });
  if (!result?.url || !result?.token) throw new Error('Webpay no entregó la dirección de pago.');
  return { payUrl: String(result.url), token: String(result.token) };
}
// Confirma la transacción y devuelve en qué quedó. Si Transbank no la deja confirmar (ya se confirmó antes, el
// cliente la abandonó o venció), se consulta su estado: así recargar la página de regreso no la da por perdida.
// Una transacción que Transbank ya no conoce cuenta como no pagada. Sin respuesta (red caída), lanza.
export async function settleWebpayPayment(config, token) {
  const endpoint = API + '/' + encodeURIComponent(token);
  try {
    return payment(await call(config, 'PUT', endpoint));
  } catch (error) {
    if (!rejectedByApi(error)) throw error;
  }
  try {
    return payment(await call(config, 'GET', endpoint));
  } catch (error) {
    if (!rejectedByApi(error)) throw error;
    return { status: PAY_STATUS.REJECTED, commerceOrder: '', amount: NaN };
  }
}
// Prueba la conexión y las claves consultando una transacción que no existe: no crea nada. Que Transbank la rechace por
// desconocida (en JSON) es la respuesta buena; lanza si no responde, si falla, si no acepta las claves o si llega otra
// página (una dirección equivocada también da 404).
export async function pingWebpay(config) {
  try {
    await call(config, 'GET', API + '/' + '0'.repeat(64));
  } catch (error) {
    if (!rejectedByApi(error) || !error.body.trim().startsWith('{')) throw error;
  }
}
// Transbank respondió que no: 404 (no la conoce) o 422 (no se puede confirmar). Cualquier otro error (claves malas,
// 403 o 429 de un intermediario, 5xx) no dice nada del pago: se lanza y se reintenta más tarde.
const rejectedByApi = (error) => [404, 422].includes(error.httpStatus);

// Con qué volvió el cliente a return_url (por GET o por POST, según el caso y el ambiente):
//   solo token_ws                      → pagó o el banco lo rechazó: hay que confirmar con ese token
//   TBK_TOKEN (con o sin token_ws)     → anuló la compra o falló el formulario: no se confirma
//   solo TBK_ORDEN_COMPRA              → se le acabó el tiempo en el formulario
// Devuelve { token } para confirmar, o { code } (el código de la reserva, si vino) cuando no hay nada que confirmar.
export function readWebpayReturn(params) {
  const token = params.get('token_ws');
  if (token && !params.get('TBK_TOKEN')) return { token };
  return { code: params.get('TBK_ORDEN_COMPRA') || '' };
}
