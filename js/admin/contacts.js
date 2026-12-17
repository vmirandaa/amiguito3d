// Mensajes del formulario de contacto: solo para leer; se responden por correo.
import { requestJson } from '../api.js';
import { el } from '../dom.js';
import { field, endSessionOn401 } from './shared.js';

const contactsBox = document.querySelector('#admin-contacts');
const ordersView = document.querySelector('#orders-view');
const messagesButton = document.querySelector('#admin-messages');
const csvButton = document.querySelector('#admin-csv');
const title = document.querySelector('#board-title');
let showingMessages = false;
let total = 0;

// "Mensajes", en el encabezado, cambia el panel entre las reservas y los mensajes de contacto.
function setView(messages) {
  showingMessages = messages;
  ordersView.hidden = messages;
  contactsBox.hidden = !messages;
  csvButton.hidden = messages;
  title.textContent = messages ? 'Mensajes' : 'Reservas';
  messagesButton.replaceChildren(
    ...(messages ? ['Volver a reservas'] : ['Mensajes', total ? el('b', String(total)) : ''])
  );
  messagesButton.setAttribute('aria-pressed', String(messages));
}
messagesButton.addEventListener('click', () => setView(!showingMessages));

export async function loadContacts() {
  const { contacts } = await requestJson('/api/admin/contact', {}, 'No se pudieron cargar los mensajes.').catch(
    endSessionOn401
  );
  total = contacts.length;
  setView(showingMessages);
  contactsBox.replaceChildren(
    ...(contacts.length
      ? contacts.map((contact) => {
          const date = new Date(contact.at || NaN); // new Date(null) daría 1970
          const reply = el(
            'a',
            {
              href:
                'mailto:' +
                encodeURIComponent(contact.email) +
                '?subject=' +
                encodeURIComponent('Tu mensaje a AMIGUITO 3D')
            },
            contact.email
          );
          return el(
            'dl',
            { className: 'order-card' },
            field(
              'Fecha',
              Number.isNaN(date.getTime())
                ? ''
                : date.toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' })
            ),
            field('De', contact.name, el('br'), reply),
            Object.assign(field('Mensaje', contact.message), { className: 'order-notes contact-text' })
          );
        })
      : [el('p', { className: 'admin-empty' }, 'Todavía no hay mensajes del formulario de contacto.')])
  );
}
