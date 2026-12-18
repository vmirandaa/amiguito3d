// Datos públicos del negocio que entrega el servidor (/api/site). Se piden una sola vez por página.
// Sin número configurado, phone queda vacío y no se muestra nada.
import './api.js'; // en GitHub Pages carga la demo antes de pedir /api/site
import { LAST_ORDER_KEY } from './rules.js';

let site;
export function loadSite() {
  site ??= fetch('/api/site')
    .then((response) => (response.ok ? response.json() : {}))
    .catch(() => ({}))
    .then((data) => ({
      phone: /^\d{10,15}$/.test(data?.phone) ? data.phone : '',
      payments: { flow: data?.payments?.flow === true, transfer: data?.payments?.transfer === true }
    }));
  return site;
}

// Cómo se paga, según lo que el servidor ofrece. "manual" (sin servidor o sin nada configurado): el taller coordina
// por correo, que es lo que dicen los textos escritos en las páginas.
export function payMode({ flow, transfer } = {}) {
  return flow && transfer ? 'ambos' : transfer ? 'transferencia' : flow ? 'flow' : 'manual';
}
const SHIPPING = ' La enviamos por courier a todo Chile. Envío por pagar.';
// Textos que cambian con la forma de pago. En "manual" no se tocan: valen los de las páginas.
export const PAY_TEXTS = {
  intro: {
    transferencia: 'Elige el tamaño, déjanos tus datos y paga por transferencia: te damos los datos al reservar.',
    flow: 'Elige el tamaño, déjanos tus datos y paga en línea con Flow al reservar.',
    ambos: 'Elige el tamaño, déjanos tus datos y paga al reservar: por transferencia o en línea con Flow.'
  },
  paso: {
    transferencia: 'Escoge la talla y paga por transferencia: te damos los datos al reservar.',
    flow: 'Escoge la talla y paga en línea al reservar.',
    ambos: 'Escoge la talla y paga al reservar, por transferencia o en línea.'
  },
  faq: {
    transferencia:
      'Al reservar te mostramos los datos para transferir el valor de la figura, y te llegan por correo.' + SHIPPING,
    flow: 'Pagas el valor de la figura al reservar, en línea con Flow.' + SHIPPING,
    ambos: 'Pagas el valor de la figura al reservar, por transferencia o en línea con Flow.' + SHIPPING
  },
  terminos: {
    transferencia:
      'Al reservar te mostramos los datos para pagar la figura por transferencia, y te los enviamos por correo. La reserva queda confirmada cuando recibimos el pago.',
    flow: 'Al reservar pagas la figura en línea con Flow. Si el pago no se completa, la reserva no se crea y no se cobra nada.',
    ambos:
      'Al reservar eliges cómo pagar la figura: por transferencia (te damos los datos y la reserva queda confirmada al recibir el pago) o en línea con Flow (si el pago no se completa, no se cobra nada).'
  },
  envio: {
    transferencia: 'Envío por pagar.',
    flow: 'Envío por pagar.',
    ambos: 'Envío por pagar.'
  },
  espera: {
    transferencia:
      'Reservar no te cobra al tiro: te damos los datos para transferir y lo fabricamos al recibir el pago.',
    flow: 'Al reservar pagas en línea con Flow. Si no completas el pago, no se cobra nada.',
    ambos: 'Al reservar eliges cómo pagar: por transferencia o en línea con Flow.'
  }
};
// Pone el texto que corresponde en cada elemento con data-pay-text="clave".
export function applyPayTexts(mode) {
  document.querySelectorAll('[data-pay-text]').forEach((element) => {
    const text = PAY_TEXTS[element.dataset.payText]?.[mode];
    if (text) element.textContent = text;
  });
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

// La última reserva hecha en este navegador ({ code, email }), o null sin almacenamiento o con el dato dañado.
export function readLastOrder() {
  try {
    return JSON.parse(window.localStorage.getItem(LAST_ORDER_KEY));
  } catch {
    return null;
  }
}
