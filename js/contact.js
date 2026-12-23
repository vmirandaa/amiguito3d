// Formulario de contacto de la portada (preguntas frecuentes). Lo recibe el servidor en /api/contact, con la misma
// protección que el creador: un pase firmado que se pide al abrir la página y que sirve una vez.
import { requestJson, jsonPost, passSender } from './api.js';
import { CONTACT_EMAIL } from './rules.js';
import { humanCheck } from './turnstile.js';
import { showFieldError, clearFieldError, setMessage, PHONE_QUERY } from './dom.js';

const form = document.querySelector('#contact-form');
const nameInput = document.querySelector('#contact-name');
const emailInput = document.querySelector('#contact-email');
const messageInput = document.querySelector('#contact-message');
const submit = document.querySelector('#contact-submit');
const statusBox = document.querySelector('#contact-status');
const FALLBACK = ' También puedes escribirnos a ' + CONTACT_EMAIL + '.';
const sendWithPass = passSender(humanCheck(form, document.querySelector('#contact-check')));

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

form.addEventListener('input', (event) => clearFieldError(event.target));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const body = {
    name: nameInput.value.trim(),
    email: emailInput.value.trim(),
    message: messageInput.value.trim(),
    website: document.querySelector('#contact-website').value
  };
  setMessage(statusBox, '');
  if (!body.name) return showFieldError(nameInput, 'Escribe tu nombre.');
  if (!body.email || !emailInput.checkValidity())
    return showFieldError(emailInput, 'Revisa tu correo: lo usaremos para responderte.');
  if (!body.message) return showFieldError(messageInput, 'Escribe tu mensaje.');
  submit.disabled = true;
  setMessage(statusBox, 'Enviando tu mensaje…');
  try {
    await sendWithPass((headers) =>
      requestJson('/api/contact', jsonPost(body, headers), 'No pudimos enviar tu mensaje.')
    );
    form.reset();
    setMessage(statusBox, 'Recibimos tu mensaje. Te responderemos a ' + body.email + '.', 'success');
  } catch (error) {
    setMessage(statusBox, (error.message || 'No pudimos enviar tu mensaje.') + FALLBACK, 'error');
  } finally {
    submit.disabled = false;
  }
});
