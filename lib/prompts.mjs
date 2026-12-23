// Instrucción para la vista previa 2D (imagen a imagen) según lo que eligió el cliente. El 3D se genera después
// desde esa misma imagen, así que la instrucción pide una pieza que se pueda leer en volumen: un solo animal,
// cuerpo entero, sin soportes ni objetos alrededor, sobre fondo liso.
import { BASE_NAME_MAX } from '../js/rules.js';

const SPECIES = { perro: 'dog', gato: 'cat', otro: 'animal' };

const STYLES = {
  realista:
    'a realistic figurine that keeps the exact same animal: breed, face, ear shape, fur texture and proportions',
  // Sin pedir la pose, una mascota dormida salía sentada y con los ojos abiertos.
  animado:
    'a cute cartoon (chibi) figurine: big head, small rounded body, friendly face, still clearly recognizable as this same animal (ear shape, markings, fur length), in exactly the same pose as in the photo: if it is lying down, curled up or asleep, it stays that way, with its eyes closed if they are closed in the photo'
};

const FORMATS = {
  figura: 'The piece is the figurine alone.',
  alcancia:
    'The figurine is also a coin bank: one visible coin slot on the top of its back. Keep the same pose as in the photo.',
  anfora:
    'The piece is a memorial urn: a closed, rounded container with a lid, and the animal sculpted resting on top of the lid as part of it.',
  cuadro:
    'The piece is a wall plaque: the animal sculpted in high relief inside a simple square frame, seen from the front.'
};

// El nombre va en mayúsculas y sin comillas (cerrarían el nombre dentro de la instrucción) ni símbolos raros, con el mismo
// largo que acepta la página: lo que se graba es lo que muestran el resumen y la reserva.
function engravingName(name) {
  return String(name || '')
    .normalize('NFC')
    .replace(/[’‘´`]/g, "'") // el apóstrofo del iPhone
    .replace(/[^\p{L}\p{N} .&'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, BASE_NAME_MAX)
    .toUpperCase();
}

function baseText(base, name, format) {
  if (format === 'cuadro') return '';
  if (base === 'base-nombre' && engravingName(name))
    return `The figurine rests on a round white base with the name "${engravingName(name)}" engraved in clean capital letters on the front of the base.`;
  if (base === 'base' || base === 'base-nombre') return 'The figurine rests on a plain round white base, with no text.';
  return 'No base: it rests directly on the surface. No text.';
}

export function buildPrompt({ species, style, format, base, baseName }) {
  const animal = SPECIES[species] || SPECIES.otro;
  return [
    `Turn the ${animal} in this photo into ${STYLES[style] || STYLES.realista}.`,
    FORMATS[format] || FORMATS.figura,
    baseText(base, baseName, format),
    'Exactly one animal and one single piece: do not add other animals, people, props or transparent supports.',
    `Studio product photo of a physical 3D-printed piece in matte white unpainted resin, whole piece visible and centered, ${format === 'cuadro' ? 'front' : 'three-quarter front'} view, soft light, plain light grey background.`
  ]
    .filter(Boolean)
    .join(' ');
}
