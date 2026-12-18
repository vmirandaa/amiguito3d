// Mensajes del formulario de contacto: se responden por correo y se marcan como respondidos (o vuelven a nuevos).
import { requestJson } from '../api.js';
import { el, setMessage } from '../dom.js';
import { boardMessage, endSessionOn401, plainText } from './shared.js';

const contactsBox = document.querySelector('#admin-contacts');
const messagesView = document.querySelector('#messages-view');
const filterSelect = document.querySelector('#contact-filter');
const sortSelect = document.querySelector('#contact-sort');
const searchInput = document.querySelector('#contact-search');
const countLine = document.querySelector('#contact-count');
const ordersView = document.querySelector('#orders-view');
const messagesButton = document.querySelector('#admin-messages');
const csvButton = document.querySelector('#admin-csv');
const title = document.querySelector('#board-title');
// La vista queda en la dirección (#mensajes): al recargar (F5) se vuelve a la misma.
let showingMessages = window.location.hash === '#mensajes';
let contacts = [];

// "Mensajes", en el encabezado, cambia el panel entre las reservas y los mensajes de contacto.
// La cuenta naranja son los mensajes nuevos (sin responder).
function setView(messages) {
  const fresh = contacts.filter((contact) => !contact.replied).length;
  showingMessages = messages;
  ordersView.hidden = messages;
  messagesView.hidden = !messages;
  csvButton.hidden = messages;
  title.textContent = messages ? 'Mensajes' : 'Reservas';
  messagesButton.replaceChildren(
    ...(messages
      ? ['Volver a reservas']
      : ['Mensajes', fresh ? el('b', { title: fresh === 1 ? '1 nuevo' : fresh + ' nuevos' }, String(fresh)) : ''])
  );
  messagesButton.setAttribute('aria-pressed', String(messages));
}
// Abrir los mensajes agrega un paso al historial: el gesto o el botón "atrás" del celular vuelve a las reservas
// en vez de salir del panel. Si se llegó por el enlace o recargando, "Volver a reservas" solo quita el #mensajes.
messagesButton.addEventListener('click', () => {
  if (!showingMessages) {
    window.history.pushState({ mensajes: true }, '', '#mensajes');
    setView(true);
  } else if (window.history.state?.mensajes) {
    window.history.back();
  } else {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    setView(false);
  }
});
window.addEventListener('popstate', () => setView(window.location.hash === '#mensajes'));
setView(showingMessages);

export async function loadContacts() {
  ({ contacts } = await requestJson('/api/admin/contact', {}, 'No se pudieron cargar los mensajes.').catch(
    endSessionOn401
  ));
  renderContacts();
}

// Filtro "Mostrar", orden y búsqueda, como en las reservas.
const FILTERS = { todos: () => true, nuevos: (contact) => !contact.replied, respondidos: (contact) => contact.replied };
const FILTER_LABELS = { todos: 'Todos', nuevos: 'Nuevos', respondidos: 'Respondidos' };
const byDate = (contact) => new Date(contact.at).getTime() || 0;
const SORTS = {
  recientes: (a, b) => byDate(b) - byDate(a),
  antiguos: (a, b) => byDate(a) - byDate(b),
  nombre: (a, b) => (a.name || '').localeCompare(b.name || '', 'es', { sensitivity: 'base' })
};
// El orden elegido queda guardado en este navegador, como el de las reservas.
const SORT_KEY = 'amiguito-admin-orden-mensajes';
try {
  const saved = window.localStorage.getItem(SORT_KEY);
  if (saved in SORTS) sortSelect.value = saved;
} catch {
  /* sin almacenamiento: queda el orden por defecto */
}
filterSelect.addEventListener('change', renderContacts);
sortSelect.addEventListener('change', () => {
  try {
    window.localStorage.setItem(SORT_KEY, sortSelect.value);
  } catch {
    /* sin almacenamiento: el orden vale hasta recargar */
  }
  renderContacts();
});
searchInput.addEventListener('input', renderContacts);

function renderContacts() {
  setView(showingMessages);
  const current = filterSelect.value || 'todos';
  filterSelect.replaceChildren(
    ...Object.keys(FILTERS).map((key) =>
      el('option', { value: key }, FILTER_LABELS[key] + ' (' + contacts.filter(FILTERS[key]).length + ')')
    )
  );
  filterSelect.value = current;
  const query = plainText(searchInput.value.trim());
  const visible = contacts
    .filter(FILTERS[current])
    .filter(
      (contact) => !query || [contact.name, contact.email, contact.message].some((v) => plainText(v).includes(query))
    )
    .sort(SORTS[sortSelect.value] || SORTS.recientes);
  countLine.textContent =
    visible.length === contacts.length ? '' : 'Mostrando ' + visible.length + ' de ' + contacts.length + ' mensajes.';
  contactsBox.replaceChildren(
    ...(visible.length
      ? visible.map(contactCard)
      : [
          el(
            'p',
            { className: 'admin-empty' },
            contacts.length
              ? 'No hay mensajes que coincidan con el filtro o la búsqueda.'
              : 'Todavía no hay mensajes del formulario de contacto.'
          )
        ])
  );
}

function contactCard(contact) {
  const date = new Date(contact.at || NaN); // new Date(null) daría 1970
  const mailto =
    'mailto:' + encodeURIComponent(contact.email) + '?subject=' + encodeURIComponent('Tu mensaje a AMIGUITO 3D');
  const toggle = el(
    'button',
    { className: 'button button-light', type: 'button' },
    contact.replied ? 'Marcar como nuevo' : 'Marcar como respondido'
  );
  toggle.addEventListener('click', () => mark(contact, toggle));
  return el(
    'article',
    { className: 'contact-card' + (contact.replied ? '' : ' is-new') },
    el(
      'header',
      {},
      el('span', { className: 'contact-tag' }, contact.replied ? 'Respondido' : 'Nuevo'),
      el('strong', contact.name),
      el('a', { href: mailto }, contact.email),
      Number.isNaN(date.getTime())
        ? ''
        : el(
            'time',
            { dateTime: date.toISOString() },
            date.toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' })
          )
    ),
    el('p', { className: 'contact-text' }, contact.message),
    el(
      'div',
      { className: 'contact-actions' },
      el('a', { className: 'button button-dark', href: mailto }, 'Responder por correo'),
      toggle
    )
  );
}

async function mark(contact, button) {
  button.disabled = true;
  try {
    const { replied } = await requestJson(
      '/api/admin/contact/' + contact.id,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ replied: !contact.replied })
      },
      'No se pudo marcar el mensaje.'
    ).catch(endSessionOn401);
    contact.replied = replied;
    renderContacts();
    setMessage(
      boardMessage,
      'Mensaje de ' + contact.name + (replied ? ' marcado como respondido.' : ' marcado como nuevo.')
    );
  } catch (error) {
    button.disabled = false;
    setMessage(boardMessage, error.message, 'error');
  }
}
