// Datos públicos del negocio que entrega el servidor (/api/site). Se piden una sola vez por página.
// Sin servidor (GitHub Pages) o sin número configurado, phone queda vacío y no se muestra nada.
import { NO_SERVER } from './api.js';

let site;
export function loadSite() {
  site ??= (NO_SERVER ? Promise.reject() : fetch('/api/site'))
    .then((response) => (response.ok ? response.json() : {}))
    .catch(() => ({}))
    .then((data) => ({ phone: /^\d{10,15}$/.test(data?.phone) ? data.phone : '' }));
  return site;
}

// Enlace de WhatsApp con un mensaje ya escrito.
export function whatsappLink(phone, text) {
  return 'https://wa.me/' + phone + (text ? '?text=' + encodeURIComponent(text) : '');
}

// "+56 9 1234 5678" para un celular chileno; otro número, "+" y sus dígitos.
export function formatPhone(phone) {
  const cl = phone.match(/^56(9)(\d{4})(\d{4})$/);
  return cl ? '+56 ' + cl.slice(1).join(' ') : '+' + phone;
}
