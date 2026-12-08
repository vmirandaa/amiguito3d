// Pruebas de la revisión de fotos (luz y nitidez) con imágenes sintéticas. Se corren con: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measurePhoto, photoWarnings } from '../js/photo-check.js';

// Imagen de prueba de size × size: fill(x, y) devuelve el gris de cada píxel.
function image(size, fill) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1)
    for (let x = 0; x < size; x += 1) {
      const value = fill(x, y);
      data.set([value, value, value, 255], (y * size + x) * 4);
    }
  return measurePhoto(data, size, size);
}
const checker = (low, high, cell) => (x, y) => ((Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? high : low);

test('una imagen clara y con bordes marcados no da avisos', () => {
  assert.deepEqual(photoWarnings(image(64, checker(60, 220, 4))), []);
});
test('una imagen oscura avisa que está oscura', () => {
  assert.deepEqual(photoWarnings(image(64, checker(5, 70, 4))), ['se ve muy oscura']);
});
test('una imagen sin bordes (degradado suave) avisa que está borrosa', () => {
  assert.deepEqual(photoWarnings(image(64, (x) => 100 + x)), ['se ve borrosa']);
});
