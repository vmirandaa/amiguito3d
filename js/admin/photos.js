// Fotos del cliente: enlaces directos (la cookie de sesión va sola) y diferidos, así el panel no baja
// todas las fotos de todas las reservas al abrir, solo las que se ven.
import { ANGLE_LABELS } from '../rules.js';
import { el } from '../dom.js';
import { DEMO } from '../api.js';

const photoDialog = document.querySelector('#photo-dialog');
const photoTitle = document.querySelector('#photo-dialog-title');
const photoImage = document.querySelector('#photo-image');
const photoPrev = document.querySelector('#photo-prev');
const photoNext = document.querySelector('#photo-next');
let photoOrder = null;
let photoIndex = 0;

function photoLabel(photo) {
  return ANGLE_LABELS[photo.label] || '';
}
function photoSrc(photo) {
  return DEMO ? photo.file : '/api/admin/photo/' + photo.file; // en la demo, la foto misma
}
export function photoThumb(order, index) {
  const photo = order.photos[index];
  const label = photoLabel(photo);
  // Medidas del recuadro (las fija el CSS): la página no se mueve mientras cargan.
  const image = el('img', { alt: '', loading: 'lazy', width: 84, height: 84, src: photoSrc(photo) });
  const button = el(
    'button',
    {
      type: 'button',
      className: 'photo-thumb',
      'aria-label': 'Ver foto ' + (index + 1) + (label ? ' (' + label + ')' : '') + ' de la reserva ' + order.code
    },
    image,
    label && el('span', label)
  );
  image.addEventListener(
    'error',
    () => {
      button.classList.add('failed');
      button.disabled = true;
    },
    { once: true }
  );
  button.addEventListener('click', () => openPhoto(order, index));
  return button;
}
function showPhoto() {
  const photo = photoOrder.photos[photoIndex];
  const label = photoLabel(photo);
  photoTitle.textContent =
    (photoOrder.petName || 'Sin nombre') +
    ', foto ' +
    (photoIndex + 1) +
    ' de ' +
    photoOrder.photos.length +
    (label ? ' (' + label.toLowerCase() + ')' : '');
  photoPrev.hidden = photoNext.hidden = photoOrder.photos.length < 2;
  photoImage.src = photoSrc(photo);
}
function openPhoto(order, index) {
  photoOrder = order;
  photoIndex = index;
  showPhoto();
  if (!photoDialog.open) photoDialog.showModal();
}
function stepPhoto(step) {
  if (!photoOrder) return;
  photoIndex = (photoIndex + step + photoOrder.photos.length) % photoOrder.photos.length;
  showPhoto();
}
photoPrev.addEventListener('click', () => stepPhoto(-1));
photoNext.addEventListener('click', () => stepPhoto(1));
photoDialog.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowLeft') stepPhoto(-1);
  if (event.key === 'ArrowRight') stepPhoto(1);
});
photoDialog.addEventListener('close', () => {
  photoOrder = null;
});
document.querySelector('#photo-close').addEventListener('click', () => photoDialog.close());
photoDialog.addEventListener('click', (event) => {
  if (event.target === photoDialog) photoDialog.close();
});
