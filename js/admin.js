// Panel del taller (admin.html): ingreso, carga de reservas, "Actualizar", salir y sesión vencida.
// Las partes están en js/admin/: board.js (resumen, filtros, búsqueda y CSV), cards.js (tarjetas, envío y notas),
// photos.js, model.js, contacts.js, services.js (estado de los servicios) y shared.js (lo común).
import { request, requestJson, jsonPost } from './api.js';
import { boardMessage, session, endSessionOn401 } from './admin/shared.js';
import { setMessage } from './dom.js';
import { showOrders } from './admin/board.js';
import { clearCards, unsavedDrafts, openDetailFromHash } from './admin/cards.js';
import { loadContacts } from './admin/contacts.js';
import { loadServices } from './admin/services.js';

const loginBox = document.querySelector('#admin-login');
const loginMessage = document.querySelector('#login-message');
const loginForm = document.querySelector('#admin-form');
const loginUser = document.querySelector('#admin-user');
const loginPassword = document.querySelector('#admin-password');
const board = document.querySelector('#admin-board');
const logoutButton = document.querySelector('#admin-logout');
const refreshButton = document.querySelector('#admin-refresh');

function showBoard(visible) {
  board.hidden = !visible;
  loginBox.hidden = visible;
  logoutButton.hidden = !visible;
  document.querySelector('#admin-messages').hidden = !visible;
}
// Lo escrito sin guardar (notas, envío) sobrevive al reingreso, que recarga admin.html.
// Queda solo en esta pestaña (sessionStorage) y loadOrders lo devuelve a su reserva.
const DRAFTS_KEY = 'amiguito-panel-sin-guardar';
function keepDrafts() {
  const drafts = unsavedDrafts();
  try {
    if (Object.keys(drafts).length) sessionStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
  } catch {
    /* almacenamiento bloqueado: se pierde como antes */
  }
}
function takeDrafts() {
  try {
    const drafts = JSON.parse(sessionStorage.getItem(DRAFTS_KEY)) || {};
    sessionStorage.removeItem(DRAFTS_KEY);
    return drafts;
  } catch {
    return {};
  }
}
// También al recargar, y en el celular al pasar a otra aplicación (puede cerrar la pestaña sin avisar). Si vuelve y el panel
// sigue ahí, la copia sobra. Con el ingreso a la vista no se toca: es lo rescatado de la sesión vencida.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) keepDrafts();
  else if (!board.hidden) takeDrafts();
});
window.addEventListener('pagehide', keepDrafts);
// Limpia lo cargado en pantalla (reservas, fotos y modelos) cuando la sesión termina.
function clearBoard() {
  clearCards();
  document.querySelectorAll('dialog[open]').forEach((dialog) => dialog.close());
  showBoard(false);
}
session.expired = () => {
  keepDrafts();
  clearBoard();
  // El mensaje del tablero se oculta con él: el aviso va al ingreso, que es lo que queda a la vista.
  setMessage(loginMessage, 'Tu sesión venció. Ingresa de nuevo.', 'error');
};

async function loadOrders() {
  // Los mensajes se cargan aparte: si fallan, las reservas se ven igual.
  const contacts = loadContacts().then(
    () => '',
    (error) => error.message
  );
  setMessage(boardMessage, 'Cargando reservas…');
  const result = await requestJson('/api/admin/orders', {}, 'No se pudieron cargar las reservas.').catch(
    endSessionOn401
  );
  showBoard(true);
  // Sin esperar: probar las conexiones puede tardar varios segundos.
  loadServices();
  // "Actualizar" vuelve a dibujar las tarjetas: lo escrito sin guardar (y lo rescatado del reingreso) pasa a ellas.
  showOrders(result.orders, result.states, result.previews || null, { ...takeDrafts(), ...unsavedDrafts() });
  // Terminó de cargar con la página oculta: takeDrafts borró la copia que se guardó al ocultarla.
  if (document.hidden) keepDrafts();
  setMessage(boardMessage, '');
  // Recargando con una vista detallada abierta (#reserva-…), se vuelve a abrir.
  openDetailFromHash();
  // Con reservas y mensajes ya dibujados, main.js devuelve la página a donde estaba antes de recargar.
  contacts.then((problem) => {
    if (problem) setMessage(boardMessage, problem, 'error');
    document.dispatchEvent(new Event('amiguito:cargado'));
  });
}

async function enter() {
  try {
    await loadOrders();
    setMessage(loginMessage, '');
  } catch (error) {
    showBoard(false);
    // Sin sesión es lo normal al llegar: se pide ingresar, sin marcarlo como error.
    if (error.status === 401) setMessage(loginMessage, 'Ingresa con tu usuario y tu clave.');
    else setMessage(loginMessage, error.message, 'error');
  }
}
async function logout() {
  try {
    await fetch('/api/admin/logout', { method: 'POST' });
  } catch {}
  takeDrafts(); // al salir a propósito, lo no guardado se descarta
  clearBoard();
  window.location.href = 'admin.html';
}
// Ingreso: con la sesión abierta se recarga la página, igual que al entrar con la sesión ya activa.
loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!loginUser.value.trim() || !loginPassword.value) {
    setMessage(loginMessage, 'Escribe tu usuario y tu clave.', 'error');
    return;
  }
  setMessage(loginMessage, 'Ingresando…');
  try {
    await request(
      '/api/admin/login',
      jsonPost({ user: loginUser.value.trim(), password: loginPassword.value }),
      'No se pudo ingresar.'
    );
    loginPassword.value = '';
    window.location.replace('admin.html');
  } catch (error) {
    loginPassword.value = '';
    setMessage(loginMessage, error.message, 'error');
  }
});
logoutButton.addEventListener('click', logout);
refreshButton.addEventListener('click', () =>
  loadOrders().catch((error) => setMessage(boardMessage, error.message, 'error'))
);
enter();
