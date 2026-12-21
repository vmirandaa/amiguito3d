// Ancho de celular: el mismo que $phone-max en scss/_mixins.scss.
export const PHONE_QUERY = '(max-width: 700px)';

// Mensaje de estado bajo un formulario (panel, Mi pedido, contacto): la caja trae su clase en el HTML; aquí solo
// cambian el texto y el tono: 'error' (rojo), 'success' (verde) o nada.
// Con data-fade en la caja (el panel), el aviso se desvanece y la caja se vacía: a los 5 s, o a los 12 s si es un
// error (más tiempo para leerlo, sin que quede pegado arriba para siempre).
export function setMessage(box, text, tone) {
  clearTimeout(box.fadeTimer);
  box.classList.remove('fading');
  box.textContent = text || '';
  box.classList.toggle('error', tone === 'error');
  box.classList.toggle('success', tone === 'success');
  if (!('fade' in box.dataset) || !text) return;
  box.fadeTimer = setTimeout(
    () => {
      box.classList.add('fading');
      box.fadeTimer = setTimeout(() => setMessage(box, ''), 400);
    },
    tone === 'error' ? 12000 : 5000
  );
}

// Ayudante para armar elementos de la página sin repetir createElement, className y textContent.
//
//   el('button', { type: 'button', className: 'boton', 'aria-label': 'Cerrar' }, '×')
//   el('p', 'Solo texto')                 // sin propiedades
//   el('li', {}, el('strong', 'Título'), ' y más texto')
//
// Las propiedades con guion (aria-*, data-*) y role van como atributos; el resto, como propiedades del elemento
// (type, className, href, hidden…). El texto se agrega como texto, nunca como HTML.
export function el(tag, props, ...children) {
  if (props === null || typeof props !== 'object' || props instanceof Node) {
    children.unshift(props);
    props = {};
  }
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.includes('-') || key === 'role') node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false && child !== ''));
  return node;
}

// Aviso junto al campo que falta o está mal: borde rojo, el mensaje debajo (lo lee el lector de pantalla) y el foco
// ahí. Cada formulario lo borra al escribir con clearFieldError en su evento input.
export function showFieldError(input, message) {
  const id = input.id + '-error';
  let note = document.getElementById(id);
  if (!note) {
    note = el('p', { id, className: 'field-error' });
    // El teléfono va en una fila con el +56: el aviso va debajo de la fila, no dentro (le quitaba espacio al ejemplo).
    (input.closest('.phone-field') || input).after(note);
  }
  note.textContent = message;
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', id);
  input.focus();
}
export function clearFieldError(input) {
  if (!input.hasAttribute('aria-invalid')) return;
  input.removeAttribute('aria-invalid');
  input.removeAttribute('aria-describedby');
  document.getElementById(input.id + '-error')?.remove();
}
