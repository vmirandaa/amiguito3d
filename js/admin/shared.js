// Lo que usan todas las partes del panel: mensajes, datos de tarjeta, fechas y las llamadas al servidor.
import { el } from '../dom.js';
import { requestJson } from '../api.js';

export const boardMessage = document.querySelector('#board-message');

export function setMessage(box, text, isError) {
  box.textContent = text || '';
  box.className = 'admin-message' + (isError ? ' error' : '');
}
// Un dato de la tarjeta de reserva: título (dt) y contenido (dd).
export function field(label, ...content) {
  return el('div', {}, el('dt', label), el('dd', {}, ...content));
}
export function shortDate(value) {
  const date = new Date(value || NaN); // new Date(null) daría 1970
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('es-CL', { dateStyle: 'medium' });
}

// admin.js decide qué hacer cuando la sesión vence (guardar lo escrito, limpiar y pedir ingresar de nuevo).
export const session = { expired() {} };
// Se agrega a cada llamada del panel: si la sesión venció (401), se limpia lo cargado. El mensaje lo manda el servidor.
export function endSessionOn401(error) {
  if (error.status === 401) session.expired();
  throw error;
}
export function postOrder(order, kind, payload, fallback) {
  return requestJson(
    '/api/admin/orders/' + order.code + '/' + kind,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) },
    fallback
  ).catch(endSessionOn401);
}
