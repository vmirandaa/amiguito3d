# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

AMIGUITO 3D: sitio para encargar figuras 3D de mascotas a partir de fotos. Node ≥ 22.1, ES modules, sin framework ni bundler; las dependencias de producción son `nodemailer` (correo) y `sharp` (marca de agua de las vistas previas, `lib/watermark.mjs`). En los textos para el cliente se dice "amiguito" y no "figura"; el panel, los correos al taller y los textos legales siguen con "figura". Todo el texto visible, los comentarios y la documentación van en español. El `README.md` es la referencia detallada (variables de `.env`, correo, respaldos, seguridad); `design.md` es el sistema de diseño y se lee antes de tocar estilos. `PENDIENTES.md` lista lo acordado y no hecho.

## Comandos

- `npm start`: servidor en http://127.0.0.1:4173 (lee `.env`; sin `TRIPO_API_KEY` las vistas previas quedan desactivadas).
- `npm run dev:fake`: sitio en el puerto 4174 contra un Tripo simulado (`tools/fake-tripo.mjs`): sin clave real, sin correos, reservas en una carpeta temporal. Usar esto para probar el creador; la API real gasta créditos y solo se usa con permiso explícito del usuario.
- `npm test` (`node --test`): todas las pruebas de `test/`. Una sola: `node --test test/rules.test.mjs`. `test/e2e.test.mjs` levanta el servidor real contra el simulador (~6 s).
- `npm run check`: lint + prettier --check + pruebas. `npm run format` aplica Prettier.
- `npm run build:css` / `npm run watch:css`: compila `scss/main.scss` → `css/main.css`. `css/main.css` es generado pero se commitea (GitHub Pages lo sirve sin compilar); nunca se edita a mano.
- `.claude/launch.json` define `amiguito` (4173), `amiguito-simulado` (4174) y `amiguito-wifi` (4174 abierto a la red wifi) para el navegador integrado. La skill `verify-amiguito` levanta una copia aislada y recorre el sitio para verificar cambios.

## Arquitectura

- **Páginas estáticas** en la raíz (`index.html`, `crear.html`, `seguimiento.html` = Mi pedido, `admin.html`, …). Los nombres en español son las URLs públicas. Cada una carga `js/main.js` más su módulo propio (`creator.js`, `account.js`, `admin.js`, `contact.js`); `theme-boot.js` es un script clásico que fija el modo antes de pintar. Al ser módulos, se abren desde el servidor, no con doble clic.
- **Creador** (`js/creator.js` + `js/creator/`): `creator.js` coordina; `shared.js` tiene el estado común; `draft.js` guarda el borrador (fotos incluidas) en IndexedDB.
- **Panel** (`js/admin.js` + `js/admin/`): `admin.js` maneja ingreso, carga y sesión; `cards.js` dibuja cada tarjeta una sola vez (filtrar, buscar o cambiar estado solo la muestra, oculta o ajusta, así lo escrito sin guardar no se pierde); `board.js` tiene resumen, filtros, búsqueda y CSV.
- **Código compartido cliente/servidor**: `js/rules.js` (límites de fotos, código de reserva, estados, cálculo de precio) lo importan también `lib/*.mjs`. El correo de contacto también vive ahí (`CONTACT_EMAIL`); en el HTML va como `<a data-contact-email></a>` y lo completa `js/main.js`. `data/catalog.json` es la única fuente de tallas, precios y extras; el servidor recalcula siempre el precio con él. Cambiar una regla = cambiarla ahí, no duplicarla.
- **Servidor**: `server.mjs` solo enruta (tabla `ROUTES` + regex para `/api/status/:id`, `/api/image/:id`, `/api/again/:id`, `/api/admin/*`, y el resto a `lib/static.mjs`). La lógica está en `lib/` por tema; `order-rules.mjs` y `pass.mjs` son puros (sin disco ni red) y tienen pruebas. `lib/http.mjs` pone las cabeceras de seguridad y la CSP; los scripts inline se autorizan por hash calculado al servir, pero cualquier origen externo nuevo hay que agregarlo a `contentSecurityPolicy`.
- **Errores**: lanzar un error con `status` y mensaje para el cliente, o `ProviderError` (`providers/shared.mjs`) con `userMessage`; el manejador de `server.mjs` decide qué ve el cliente y deja el detalle en consola.
- **Servicio 3D**: `providers/tripo.mjs`. La vista previa es una imagen 2D (imagen a imagen, con la instrucción de `lib/prompts.mjs` según estilo, formato y base; hasta 3 por figura); al pagar (Webpay confirmado; por transferencia o sin forma de pago, cuando el taller la marca "Pagada") se pide el 3D desde esa imagen (`startOrderModel` en `lib/orders.mjs`, revisado cada 15 s hasta guardarse en `pedidos/`). Vistas previas, límites por visitante y presupuesto diario viven en memoria (`lib/previews.mjs`) y se pierden al reiniciar; las fotos temporales se borran al arrancar.
- **Anti-spam**: `GET /api/pass` entrega un pase firmado de un solo uso, que no se acepta en los primeros 4 s, más un campo trampa; lo exigen generar y el formulario de contacto. Turnstile de Cloudflare es opcional (`lib/turnstile.mjs`, `js/turnstile.js`; sin claves en `.env` no se carga nada).
- **Persistencia**: archivos en `pedidos/` (no versionado): `pedidos.jsonl`, `estados.json`, `contacto.jsonl`, modelos `.glb`, fotos y boletas (`<código>-boleta.<ext>`, solo transferencias) por código de reserva. No hay base de datos. El pago con Webpay Plus de Transbank (`lib/webpay.mjs`; no hay aviso al servidor: se confirma cuando el cliente vuelve a `/api/webpay/return` o, si cerró la página, desde `confirmRecentPayments` cada 15 s: Transbank anula en cerca de un minuto lo que no se confirma) se activa con sus claves en `.env`; sin ellas se reserva sin cobrar.
- **Correo**: `mailer.mjs`; sin `SMTP_*` no se envía nada y todo se guarda igual.

## Estilos

`scss/` por partes (tokens, base, componentes, formularios, una por página en `scss/pages/`), unidas en `main.scss`. La paleta activa es `_paleta-naranja.scss`. Ningún color escrito a mano: solo variables CSS de la paleta (cambian con el modo oscuro/claro). Movimiento con scroll solo dentro de `prefers-reduced-motion: no-preference` y con la clase `.js`; el motor está en `js/main.js` (`[data-scroll]`, `[data-pin]`).
