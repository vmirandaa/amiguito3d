// Lo que usan todas las partes del panel: la caja de mensajes, datos de tarjeta, fechas y las llamadas al servidor.
import { el } from '../dom.js';
import { requestJson, jsonPost } from '../api.js';

export const boardMessage = document.querySelector('#board-message');
// Un dato de la tarjeta de reserva: título (dt) y contenido (dd).
export function field(label, ...content) {
  return el('div', {}, el('dt', label), el('dd', {}, ...content));
}
// Texto sin tildes y en minúsculas, para buscar sin importar cómo se escribió.
export function plainText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}
// Orden alfabético por un campo, sin importar mayúsculas ni tildes.
export const byText = (key) => (a, b) => (a[key] || '').localeCompare(b[key] || '', 'es', { sensitivity: 'base' });
// Un menú cuya elección queda guardada en este navegador: la recupera al cargar (si sigue en `valid`) y la guarda
// al cambiar, antes de llamar a `onChange`. Sin almacenamiento vale hasta recargar.
export function rememberChoice(select, key, valid, onChange) {
  try {
    const saved = window.localStorage.getItem(key);
    if (saved in valid) select.value = saved;
  } catch {
    /* sin almacenamiento: queda la opción por defecto */
  }
  select.addEventListener('change', () => {
    try {
      window.localStorage.setItem(key, select.value);
    } catch {
      /* sin almacenamiento */
    }
    onChange();
  });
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
  return requestJson('/api/admin/orders/' + order.code + '/' + kind, jsonPost(payload), fallback).catch(
    endSessionOn401
  );
}
