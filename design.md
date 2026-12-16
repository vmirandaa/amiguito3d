# Diseño: AMIGUITO 3D

El sistema visual del sitio, en la dirección Cinematográfica que aprobó el cliente (09-12-2026). Todo cambio de diseño parte de aquí; se cambia a propósito.

## Sistema
- **Dirección:** Cinematográfica. Escenas oscuras con una luz celeste que sube desde abajo, títulos serif grandes, encabezados de sección como índice (número pequeño + título) e hilos finos de 1 px en vez de tarjetas con relleno.
- **Modos:** abre en oscuro (noche azul marino); el botón ofrece el claro (paleta azul de día). Se lee en `:root[data-mode="dark"]`.
- **Marca:** "AMIGUITO 3D", frase "Amigos que quedarán para siempre…". Logo temporal: la A en un círculo (`favicon.svg`, `.brand-symbol`) hasta que llegue el definitivo.

## Archivos
- `scss/_paleta-naranja.scss`: los colores de los dos modos (la paleta en uso, sacada del logo naranja). `_paleta-noche.scss` (azul marino), `_paleta-azul.scss` y `_paleta-verde.scss` quedan como alternativas.
- `scss/_tokens.scss`: espacios, tipos, radios, movimiento y capas. `scss/_fonts.scss`: Nunito (títulos) y Geist (texto), guardadas en `assets/fonts/`. El logo es una imagen temporal (`assets/images/logo-temporal.webp`).
- `scss/_base.scss`, `_components.scss` (barra, logo, botones, pie), `_forms.scss`, `_mixins.scss` (`phone` hasta 700 px, `tablet` hasta 60rem) y una parte por página en `scss/pages/`.
- `scss/main.scss` une todo; `npm run build:css` genera `css/main.css`.
- Imágenes de marca (vista al compartir e ícono de iPhone): `tools/marca/*.html`, generadas con `node tools/marca/render.mjs`.

## Reglas
- Ningún color escrito a mano: solo las variables de la paleta (así funcionan los dos modos). Las luces usan `--color-dusk-*`.
- Títulos en Nunito 800 (redondeada, combina con el logo); texto, etiquetas y navegación en Geist.
- Un botón principal por pantalla (píldora del acento); el secundario es de contorno.
- La portada muestra cosas reales: la foto y la figura que salió de ella, y piezas del taller. Nada inventado.
- Movimiento con el scroll solo dentro de `@media (prefers-reduced-motion: no-preference)` y con `.js`: sin script o con movimiento reducido, todo queda quieto y visible. El motor está en `js/main.js` (`[data-scroll]` → `--p`, `[data-pin]` → `--pin`, `:root` → `--page`).
- Accesibilidad: contraste AA en ambos modos, foco visible (`--color-focus`), objetivos de 44 px como mínimo.
