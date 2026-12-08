// CSV para abrir en Excel en español: separador ";" y marca BOM, para que lea bien las tildes.
// Cada celda va entre comillas (así ";" y los saltos de línea no rompen las columnas), y las que empiezan con
// = + - @ (o tabulador / retorno) llevan un apóstrofo delante: Excel las mostraría como fórmulas y las ejecutaría.
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value) {
  let text = String(value ?? '');
  if (FORMULA_START.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
// rows: lista de filas (la primera, los títulos). Devuelve el texto con BOM y saltos de línea de Windows.
export function toCsv(rows) {
  return '﻿' + rows.map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
}
