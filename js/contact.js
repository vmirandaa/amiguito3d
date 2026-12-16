// Formulario de contacto de la portada (preguntas frecuentes). Lo recibe el servidor en /api/contact, con la misma
// protección que el creador: un pase firmado que se pide al abrir la página y que sirve una vez.
import { requestJson } from './api.js';
import { showFieldError, clearFieldError, PHONE_QUERY } from './dom.js';

const form = document.querySelector('#contact-form');
const nameInput = document.querySelector('#contact-name');
const emailInput = document.querySelector('#contact-email');
const messageInput = document.querySelector('#contact-message');
const submit = document.querySelector('#contact-submit');
const statusBox = document.querySelector('#contact-status');
const FALLBACK = ' También puedes escribirnos a contacto.amiguito3D@gmail.com.';
let pass = '';

// En celular el formulario parte plegado tras un botón "Escríbenos", para que las preguntas no se alarguen tanto.
const openButton = document.querySelector('#contact-open');
if (openButton && window.matchMedia(PHONE_QUERY).matches) {
  form.hidden = true;
  openButton.hidden = false;
  openButton.setAttribute('aria-expanded', 'false');
  openButton.addEventListener('click', () => {
    form.hidden = false;
    openButton.hidden = true;
    openButton.setAttribute('aria-expanded', 'true');
    nameInput.focus();
  });
}

function setStatus(text, isError) {
  statusBox.textContent = text || '';
  statusBox.className = 'account-message' + (isError ? ' error' : '');
}
async function refreshPass() {
  try {
    pass = (await requestJson('/api/pass', { cache: 'no-store' })).pass || '';
  } catch {
    pass = ''; // sin servidor (por ejemplo, el sitio publicado solo como páginas): se avisa al enviar
  }
}
function post(body) {
  return requestJson(
    '/api/contact',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-amiguito-pass': pass },
      body: JSON.stringify(body)
    },
    'No pudimos enviar tu mensaje.'
  );
}
refreshPass();
form.addEventListener('input', (event) => clearFieldError(event.target));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const body = {
    name: nameInput.value.trim(),
    email: emailInput.value.trim(),
    message: messageInput.value.trim(),
    website: document.querySelector('#contact-website').value
  };
  setStatus('');
  if (!body.name) return showFieldError(nameInput, 'Escribe tu nombre.');
  if (!body.email || !emailInput.checkValidity())
    return showFieldError(emailInput, 'Revisa tu correo: lo usaremos para responderte.');
  if (!body.message) return showFieldError(messageInput, 'Escribe tu mensaje.');
  submit.disabled = true;
  setStatus('Enviando tu mensaje…');
  try {
    if (!pass) await refreshPass();
    await post(body).catch(async (error) => {
      // El pase vence o se usa al primer intento: se pide otro y se reintenta una vez (no vale en sus primeros segundos).
      if (error.status !== 403 || error.code !== 'pass') throw error;
      await refreshPass();
      await new Promise((resolve) => window.setTimeout(resolve, 4500));
      return post(body);
    });
    form.reset();
    setStatus('Recibimos tu mensaje. Te responderemos a ' + body.email + '.');
  } catch (error) {
    setStatus((error.message || 'No pudimos enviar tu mensaje.') + FALLBACK, true);
  } finally {
    submit.disabled = false;
    refreshPass();
  }
});
