// Pruebas de la instrucción para la vista previa: el nombre que se graba en la base. Se corren con: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt } from '../lib/prompts.mjs';
import { BASE_NAME_MAX } from '../js/rules.js';

const engraved = (baseName) => buildPrompt({ base: 'base-nombre', baseName }).match(/name "([^"]*)"/)?.[1];

test('el nombre se graba entero, con el largo que acepta la página', () => {
  const longest = 'Princesa Valentina Rosal';
  assert.equal(longest.length, BASE_NAME_MAX);
  assert.equal(engraved(longest), 'PRINCESA VALENTINA ROSAL');
});

test('el nombre conserva tildes, «&» y el apóstrofo del iPhone; las comillas no salen de su lugar', () => {
  assert.equal(engraved('Ñandú & Sol'), 'ÑANDÚ & SOL');
  assert.equal(engraved('Peti’s'), "PETI'S");
  assert.equal(engraved('Luna/Sol'), 'LUNA SOL');
  assert.equal(engraved('Luna" and a hat'), 'LUNA AND A HAT');
  assert.equal(engraved('🐶'), undefined, 'sin letras, la base va sin texto');
});
