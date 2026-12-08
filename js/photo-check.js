// Revisión rápida de una foto antes de generar: si está muy oscura o borrosa. Solo avisa, nunca bloquea.
// Trabaja sobre los píxeles de una copia chica (unos 256 px de lado), que el navegador saca de un canvas.

// Umbrales calibrados con las fotos de fotos-prueba/ (ninguna da aviso) y con copias oscurecidas y desenfocadas.
// El detalle de la calibración está en PENDIENTES.md.
export const DARK_BELOW = 60; // luminancia media, de 0 a 255
export const BLURRY_BELOW = 60; // varianza del Laplaciano sobre la copia chica
export const CHECK_SIDE = 256;

// rgba: Uint8ClampedArray de ImageData (4 valores por píxel). Devuelve { brightness, sharpness }.
export function measurePhoto(rgba, width, height) {
  const gray = new Float32Array(width * height);
  let total = 0;
  for (let index = 0; index < gray.length; index += 1) {
    const value = 0.2126 * rgba[index * 4] + 0.7152 * rgba[index * 4 + 1] + 0.0722 * rgba[index * 4 + 2];
    gray[index] = value;
    total += value;
  }
  // Laplaciano de 4 vecinos: una foto nítida tiene bordes marcados y su varianza es alta; una borrosa, baja.
  let sum = 0;
  let sumSquares = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const at = y * width + x;
      const lap = 4 * gray[at] - gray[at - 1] - gray[at + 1] - gray[at - width] - gray[at + width];
      sum += lap;
      sumSquares += lap * lap;
      count += 1;
    }
  }
  const mean = count ? sum / count : 0;
  return {
    brightness: gray.length ? total / gray.length : 0,
    sharpness: count ? sumSquares / count - mean * mean : 0
  };
}

// Avisos para la persona, en el orden en que se muestran.
export function photoWarnings({ brightness, sharpness }) {
  const warnings = [];
  if (brightness < DARK_BELOW) warnings.push('se ve muy oscura');
  if (sharpness < BLURRY_BELOW) warnings.push('se ve borrosa');
  return warnings;
}
