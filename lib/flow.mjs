// Pago con Flow (https://developers.flow.cl): crear el pago, llevar al cliente a pagar y consultar el resultado.
// Sin FLOW_API_KEY y FLOW_SECRET_KEY el sitio reserva como antes, sin cobrar. FLOW_API_BASE elige el ambiente:
// https://sandbox.flow.cl/api para probar con tarjetas de prueba, https://www.flow.cl/api para cobrar de verdad.
import { createHmac } from 'node:crypto';

export function flowConfig(env = process.env) {
  const apiKey = env.FLOW_API_KEY?.trim();
  const secretKey = env.FLOW_SECRET_KEY?.trim();
  if (!apiKey || !secretKey) return null;
  return { apiKey, secretKey, apiBase: (env.FLOW_API_BASE?.trim() || 'https://www.flow.cl/api').replace(/\/$/, '') };
}

// Firma de Flow: los parámetros ordenados por nombre, "nombrevalor" pegados sin separador, HMAC-SHA256 en hex.
export function flowSignature(params, secretKey) {
  const text = Object.keys(params)
    .filter((key) => key !== 's')
    .sort()
    .map((key) => key + params[key])
    .join('');
  return createHmac('sha256', secretKey).update(text).digest('hex');
}

// Estados de payment/getStatus.
export const FLOW_STATUS = { PENDING: 1, PAID: 2, REJECTED: 3, CANCELLED: 4 };

async function call(config, method, endpoint, params) {
  const signed = { apiKey: config.apiKey, ...params };
  const body = new URLSearchParams({ ...signed, s: flowSignature(signed, config.secretKey) });
  const url = config.apiBase + endpoint + (method === 'GET' ? '?' + body : '');
  const response = await fetch(url, {
    method,
    headers: method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {},
    body: method === 'POST' ? body : undefined,
    signal: AbortSignal.timeout(15_000)
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error('Flow respondió ' + response.status + ' en ' + endpoint + ': ' + text.slice(0, 200));
    error.status = 502;
    throw error;
  }
  return JSON.parse(text);
}

// Crea el pago de una reserva y devuelve la dirección a la que va el cliente para pagar.
// timeout: pasado ese tiempo Flow anula el pago (la reserva sin pagar se borra después, ver purgeUnpaidOrders).
export async function createFlowPayment(config, { code, amount, email, subject, baseUrl }) {
  const result = await call(config, 'POST', '/payment/create', {
    commerceOrder: code,
    subject,
    currency: 'CLP',
    amount: String(amount),
    email,
    urlConfirmation: baseUrl + '/api/flow/confirm',
    urlReturn: baseUrl + '/api/flow/return',
    timeout: String(PAYMENT_TIMEOUT_SECONDS)
  });
  if (!result?.url || !result?.token) throw new Error('Flow no entregó la dirección de pago.');
  return result.url + '?token=' + encodeURIComponent(result.token);
}
export const PAYMENT_TIMEOUT_SECONDS = 3600;

// { status, commerceOrder, amount } del pago, consultado a Flow (nunca se cree lo que llega del navegador).
export async function getFlowPayment(config, token) {
  const result = await call(config, 'GET', '/payment/getStatus', { token });
  return {
    status: Number(result.status),
    commerceOrder: String(result.commerceOrder || ''),
    amount: Number(result.amount)
  };
}
