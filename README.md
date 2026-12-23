# AMIGUITO 3D · Figuras 3D de mascotas

La portada (`index.html`) presenta el servicio: una figura 3D de tu mascota hecha desde su foto. El creador (`crear.html`) sigue tres pasos: subir la foto y elegir estilo, formato y base; ver una vista previa (una imagen 2D, hasta 3 por figura) y reservar la figura en el tamaño elegido. Al pagar (sin forma de pago, al reservar) se genera el 3D desde la imagen elegida, y el cliente lo ve en la confirmación y en Mi pedido.

## Ponerlo en marcha

1. Instala Node.js 22.1 o posterior.
2. Crea una clave API en el servicio 3D que vas a usar, Tripo, en [developers.tripo3d.ai](https://developers.tripo3d.ai).
3. Copia `.env.example` como `.env` y pega tu clave en `TRIPO_API_KEY`.
4. Abre PowerShell en esta carpeta y ejecuta `npm start`.
5. Abre [http://127.0.0.1:4173](http://127.0.0.1:4173).

No pongas la clave dentro de los archivos HTML o JavaScript del navegador ni la compartas públicamente.

## Estructura del proyecto

- `index.html`, `crear.html`, `seguimiento.html` (Mi pedido), `admin.html`, `404.html`, `terminos.html` y `privacidad.html`: las páginas. Sus nombres quedan en español porque son las direcciones que ven los clientes.
- `css/main.css`: la hoja de estilos que usan las páginas. Se genera desde `scss/`.
- `scss/`: los estilos. `_tokens.scss` (colores, tipos y espacios), `_base.scss`, `_components.scss` (barra, botones, pie), `_forms.scss` y una parte por página en `scss/pages/`; `main.scss` los une y `_mixins.scss` trae atajos.
- `design.md`: el sistema de diseño fijo (colores, tipos, controles y reglas). Léelo antes de cambiar el diseño.
- `js/`: módulos del navegador (cada archivo dice con `import` qué usa de los otros). Por ser módulos, las páginas deben abrirse desde el servidor (`npm start`) o GitHub Pages, no con doble clic en el archivo.
  - `main.js` va en todas las páginas (tema, menú y la portada); `creator.js` (creador), `account.js` (Mi pedido e ingreso), `admin.js` (panel, con sus partes en `js/admin/`) y `contact.js` (formulario de contacto de la portada) van en la suya. `theme-boot.js` es un script clásico que aplica el modo oscuro antes de dibujar cada página.
  - `creator/`: las partes del creador. `photos.js` (subida libre o por ángulos), `wizard.js` (el formulario en dos partes, en computador y en celular), `waiting.js` (pantalla de espera), `order.js` (tamaño, extras, total y reserva), `draft.js` (el borrador que se guarda en el navegador, en IndexedDB, para no perder las fotos al recargar) y `shared.js` (el estado que comparten). `creator.js` las coordina y genera la vista previa.
  - Compartido: `catalog.js` (catálogo y precios), `viewer.js` (visor 3D), `dom.js` (el ayudante `el` para armar elementos), `api.js` (llamadas al servidor con mensajes para la persona), `csv.js` (exportación del panel, a prueba de fórmulas de Excel), `photo-check.js` (aviso de foto oscura o borrosa) y `rules.js`.
  - `rules.js` lo usa también el servidor: límites de fotos, código de reserva, cantidad máxima, nombre de la base y el cálculo del precio. Si cambias una regla, cambia en los dos lados.
- `data/catalog.json`: tallas, precios y extras.
- `assets/`: imágenes (`images/`), el modelo de muestra de la portada (`models/`) y las fuentes (`fonts/`, ver "Fuentes").
- `server.mjs`: el servidor. Solo decide qué atiende cada dirección; el trabajo está en `lib/`.
- `lib/`: el servidor por tema.
  - `config.mjs` (lee `.env`; carpetas, puerto y servicio 3D), `http.mjs` (responder y leer solicitudes).
  - `previews.mjs` (fotos y opciones → imagen de la vista previa, con los límites por visitante), `prompts.mjs` (la instrucción para la imagen según estilo, formato y base), `orders.mjs` (reservas y seguimiento), `admin.mjs` (ingreso y panel), `static.mjs` (páginas e imágenes).
  - `order-rules.mjs` (extras y textos de la reserva) y `pass.mjs` (protección contra envíos automáticos): reglas sin disco ni red, con pruebas.
  - `webpay.mjs` (pago con Webpay), `contact.mjs` (formulario de contacto), `health.mjs` (la ruta de salud para el monitoreo), `services.mjs` (estado de los servicios en el panel) y `turnstile.mjs` (comprobación de Cloudflare contra bots).
- `mailer.mjs`: los correos.
- `test/`: pruebas automáticas (ver "Revisar el código"): reglas, pase, correos, pagos, respaldos, el recorrido completo (`e2e.test.mjs`), el panel y el creador en un navegador, y que el menú y el pie sean iguales en las 7 páginas.
- `tools/`: herramientas que se corren a mano. `fake-tripo.mjs` y `fake-webpay.mjs` (Tripo y Webpay de mentira, ver "Probar sin gastar créditos"), `ports.mjs` y `sitio-prueba.mjs` (ayudas de las pruebas: puertos libres y levantar el sitio), `backup.mjs` (respaldar y restaurar, ver "Respaldos"; es la única que también corre en el servidor publicado), `mail-check.mjs` (`npm run mail:test`, ver "Avisos por correo"), `ver-correos.mjs` (`npm run correos`: arma `.verify/correos.html`, una página con todos los correos de ejemplo, para revisarlos sin enviar nada) y `marca/` (`node tools/marca/render.mjs` genera la imagen para compartir y el ícono del iPhone).
- `providers/`: el servicio de generación 3D (`tripo.mjs`) y sus utilidades (`shared.mjs`).
- `pedidos/`: las reservas guardadas (y los mensajes de contacto en `contacto.jsonl`). No entra a git.
- `respaldos/`: copias de `pedidos/` hechas con `npm run backup`. No entra a git.

## Vista previa

La vista previa la genera un servicio externo con cobro por créditos. Como es gratis para el visitante, cada una la pagas tú. El servicio es **Tripo**, en dos partes:

- **Vista previa (imagen 2D):** "imagen a imagen" de Tripo, con la foto de frente (o la primera) y una instrucción armada en `lib/prompts.mjs` según el estilo (realista o animado), el formato (figura, alcancía, ánfora o cuadro) y la base (con el nombre grabado si la eligió). Cuesta 5 créditos (US$0,05) y tarda unos 20 a 30 segundos. Con las mismas fotos el cliente puede pedir otra, hasta 3 por figura (`MAX_PREVIEWS` en `js/rules.js`); cada una cuenta también para los límites por conexión y del sitio. `TRIPO_IMAGE_MODEL` permite fijar otro modelo de imagen.
- **3D al pagar:** con Webpay, cuando el pago queda confirmado; por transferencia o sin forma de pago, cuando el taller la marca "Pagada" en el panel (mientras tanto el cliente ve que se arma al confirmar el pago). Así una reserva que nunca se paga no gasta créditos. El servidor pide el 3D desde la última imagen que salió bien (sin colores, porque la figura es blanca): 20 créditos (US$0,20), unos 2 minutos. Queda en `pedidos/<código>.glb`; el estado del pedido (`model3d` en `estados.json`) se revisa cada 15 segundos hasta que el modelo se descarga. Si falla, el panel muestra "Reintentar 3D". Tripo guarda la imagen 7 días: después ya no se puede volver a pedir el 3D desde ella. `TRIPO_MODEL` permite fijar otra versión del modelo 3D.

Las demás fotos y las indicaciones de cola, orejas o detalles no llegan a Tripo, pero quedan en la reserva para el taller.

**Marca de agua:** la vista previa que ve el cliente (en el creador y en Mi pedido) lleva el logo semitransparente repetido, grabado por el servidor al enviarla (`lib/watermark.mjs`, con el paquete `sharp`). El archivo guardado queda limpio y el panel del taller lo muestra sin marca. Sobre el visor 3D va una capa con el mismo logo, y las imágenes no se pueden arrastrar ni guardar con clic derecho o manteniendo el dedo en el iPhone. Ningún sitio puede impedir una captura de pantalla: la marca hace que salga en ella. La demo de GitHub Pages no tiene servidor, así que ahí la vista previa de muestra va sin marca grabada.
Cuando una vista previa está lista, el servidor descarga la imagen y la guarda junto a las fotos, así no depende de cuánto dure el enlace del servicio; al reservar se copia como `pedidos/<código>-vista.png`. Si el servicio falla (por ejemplo, sin créditos o con la clave equivocada), el cliente ve un mensaje simple y el motivo exacto queda en la consola del servidor.

**Aviso al taller:** si Tripo responde que la cuenta no tiene créditos (código 2010) o que la clave no sirve (códigos 2 y 1002), el servidor manda un correo a `NOTIFY_TO` explicando qué pasó y qué hacer. Como mucho manda uno cada 6 horas por cada tipo de problema (se lleva la cuenta en memoria: al reiniciar el servidor vuelve a avisar), y el cliente recibe su respuesta sin esperar el correo. Sin correo configurado, el aviso queda en la consola.

### Una prueba real con la clave de Tripo

Antes de publicar conviene hacer UNA vista previa real, para confirmar la clave y ver la calidad. Cuesta 5 créditos (US$0,05); si además reservas, el 3D cuesta 20 más.

1. Pon la clave en `TRIPO_API_KEY` del archivo `.env` (nunca en otro archivo ni en un mensaje) y deja `TRIPO_API_BASE` vacío.
2. `npm start` y abre [http://127.0.0.1:4173/crear.html](http://127.0.0.1:4173/crear.html). La consola debe decir "Servicio 3D: Tripo (configurado)".
3. Sube una foto buena (de frente, entera, con luz de día), elige estilo y formato, y genera. Tarda menos de un minuto.
4. Revisa: la imagen aparece en "Su figura", con el resumen de lo elegido, y no hay errores en la consola. En el panel de Tripo, el saldo bajó 5 créditos.
5. Si falla, la consola dice por qué (por ejemplo, "SIN CRÉDITOS" o "revisa TRIPO_API_KEY").

No hace falta reservar: la vista previa se borra sola a las 24 horas.

Límites de gasto y protección contra spam:

- `PREVIEW_LIMIT_PER_HOUR` y `PREVIEW_LIMIT_PER_DAY` limitan cuántas puede pedir una misma conexión por hora y por día (por defecto, 6 y 15).
- `PREVIEW_DAILY_BUDGET` es el tope del sitio completo en 24 horas (por defecto, 100): acota el gasto diario aunque lleguen muchas visitas.
- Al publicar el servidor detrás de Caddy en el VPS, define `TRUST_PROXY=true` para que los límites usen la dirección real de cada visitante, y deja `HOST` vacío: el servidor escucha solo en `127.0.0.1` y Caddy, en la misma máquina, le pasa las visitas. `HOST=0.0.0.0` (abierto a la red) solo si el hosting lo exige. El puerto sale de `PORT` (por defecto 4173).

Además, el creador tiene protecciones invisibles contra envíos automáticos:

- **Pase de la página:** al abrir el creador, el servidor entrega un pase firmado que se exige para generar. Cada pase sirve una sola vez y vence en 6 horas.
- **Tiempo mínimo:** el pase no se acepta en los primeros 4 segundos; una persona siempre tarda más en subir fotos y responder.
- **Campo trampa:** un campo oculto que las personas no ven. Si llega lleno, la vista previa se rechaza.
- **Turnstile (opcional):** con `TURNSTILE_SITE_KEY` y `TURNSTILE_SECRET_KEY` en `.env`, el creador y el formulario de contacto piden además la comprobación gratuita de Cloudflare, que casi siempre pasa sin mostrar nada. Las claves salen de [dash.cloudflare.com](https://dash.cloudflare.com) > Turnstile > Add widget, con el dominio del sitio y el modo "Managed". El script de Cloudflare se carga recién cuando la persona empieza a usar el formulario, y Privacidad lo menciona solo si está activado. Al activarlo, prueba un envío de verdad: con la clave del sitio o el dominio mal puestos nadie podría crear ni escribir (para apagarlo, vacía las dos claves y reinicia). Si Cloudflare no responde o la clave secreta está mal, se deja pasar y queda en la consola; si un bloqueador de anuncios lo impide, el mensaje lo explica. Para probarlo en el computador, Cloudflare publica [claves de prueba](https://developers.cloudflare.com/turnstile/troubleshooting/testing/).

Los rechazos quedan anotados en la consola del servidor. Los conteos viven en memoria y se reinician si se reinicia el servidor.

El visitante indica el animal y, si quiere, algún detalle; eso queda en la reserva para el taller. Las fotos se guardan en una carpeta temporal del sistema y se borran a las 24 horas, o al reiniciar el servidor, si nadie reserva. El visor muestra la figura en blanco, como se imprime, o con los colores de la foto.

### Probar sin gastar créditos

`tools/fake-tripo.mjs` imita la API de Tripo en tu computador: recibe las fotos, "genera" en unos segundos y entrega como vista previa `assets/images/vista-previa-muestra.png` y como 3D la figura de muestra de la portada. Un nombre para la base que diga "FALLA" hace que esa vista previa falle, para ver el mensaje de error. Así se puede probar el creador completo (vista previa y reserva) sin clave ni créditos.

- `npm run dev:fake`: levanta el simulador y el sitio en [http://127.0.0.1:4174](http://127.0.0.1:4174), con una clave de mentira (`simulada`) que reemplaza a la de `.env`, sin correos y con las reservas en una carpeta temporal del sistema (no en `pedidos/`). Se cierra con Ctrl+C.
- `node tools/fake-tripo.mjs [puerto]`: solo el simulador (por defecto en el puerto 4399). Para apuntar el sitio a él: `TRIPO_API_KEY=simulada` y `TRIPO_API_BASE=http://127.0.0.1:4399/v3`.
- `DEMORA_MS` fija cuánto tarda cada vista previa (por defecto, 8 segundos).
- Con la clave `clave-mala` responde como una clave inválida, y con `sin-creditos`, como una cuenta sin créditos: sirve para ver los mensajes de error que recibe el cliente.

## Figura de muestra en la portada

Si existe el archivo `assets/models/sample-figure.glb`, en el computador la portada lo muestra girando en blanco, como se imprime. En celulares y tablets se ve solo la imagen fija, para que la portada cargue rápido. Si el archivo no existe, se ve la ilustración. Conviene un modelo liviano (idealmente menos de 5 MB) y con derecho a usarlo comercialmente.

## Tamaños y precios

`data/catalog.json` es la única fuente de tallas, medidas y precios: la leen la portada, el creador y el servidor. Cámbialos ahí.

Cada talla tiene además el campo `pintada`: lo que se suma al precio si el cliente la pide pintada por el taller. Los valores actuales son de ejemplo. Si borras ese campo de una talla, esa talla solo se ofrece en blanco. La reserva guarda el acabado (`finish`), el precio base, el recargo y el total.

En `extras` están las opciones que el cliente elige al reservar, cada una con su recargo (`precio`, 0 = incluido):

- `formatos`: figura, alcancía, ánfora o cuadro 3D (se elige uno).
- `estilos`: realista o animado.
- `bases`: sin base, base sin nombre o base con nombre (`conNombre: true` pide escribir el nombre, hasta 24 letras).
- `cantidadMaxima`: cuántas figuras iguales se pueden pedir en una reserva.

Los valores actuales son de ejemplo. Puedes cambiar textos y precios, o agregar y quitar opciones, y el formulario se arma solo. El servidor vuelve a calcular el precio con el catálogo: total = (talla + pintada + extras) × cantidad. La reserva guarda lo elegido, el nombre de la base, la cantidad, el precio unitario y el total.

La portada dibuja la figura de muestra a escala sobre el precio de cada talla, a partir de su medida (`"8 cm"` → 8, relativa a la talla más grande).

## Reservas

Al reservar, el servidor agrega una línea a `pedidos/pedidos.jsonl` (código, talla, precio, nombre, correo, mascota y comentarios), copia la vista previa elegida como `pedidos/<código>-vista.png` y las fotos del cliente como `pedidos/<código>-foto-N.jpg`; el modelo llega después (al pagar) como `pedidos/<código>.glb`. Esa carpeta no se sirve por la web ni entra a git.

**Pago con Webpay.** Con `WEBPAY_COMMERCE_CODE` y `WEBPAY_API_KEY` en `.env`, reservar lleva al cliente a pagar en Webpay Plus de Transbank (`lib/webpay.mjs`), con tarjeta de crédito, débito o prepago. La reserva se guarda "por pagar" y no aparece en el panel, en Mi pedido ni en los correos hasta que el pago queda confirmado. Transbank no avisa al servidor: cuando el cliente vuelve al sitio (`/api/webpay/return`, por GET o por POST según el caso), el servidor confirma el pago con Transbank y solo lo da por bueno si responde aprobado y por el monto de la reserva. Pagada, queda como "pagada" y salen los correos. Si el banco rechaza la tarjeta, el cliente anula la compra o se le acaba el tiempo (unos minutos), vuelve al creador con todo lo que había elegido y puede reintentar. Volver a reservar la misma figura reutiliza el pago abierto (no hay cobro doble). Si el cliente pagó pero cerró el navegador antes de volver, el servidor confirma el pago por su cuenta: revisa cada 15 segundos los pagos abiertos hace menos de 15 minutos (Transbank anula solo el pago que no se confirma en cerca de un minuto). Si el monto no calza, la reserva queda marcada para revisar y llega un aviso al taller. Pasada una hora, las que nadie pagó se borran. Para cobrar de verdad hace falta `SITE_URL` con https (la dirección pública); sin ella el pago no se activa y el servidor lo dice al arrancar. Sin las claves, Webpay no se ofrece.

Para probar hay dos caminos. `npm run dev:fake` trae un Webpay simulado (`tools/fake-webpay.mjs`) con botones para pagar, simular una tarjeta rechazada o anular la compra: no necesita cuenta ni internet. El ambiente de integración de Transbank (`WEBPAY_API_BASE=https://webpay3gint.transbank.cl` más `WEBPAY_PRUEBA=true`, con el código de comercio y la llave de prueba que publica en [transbankdevelopers.cl](https://www.transbankdevelopers.cl/documentacion/como_empezar#ambientes), y sus tarjetas de prueba) no cobra de verdad y es el que Transbank pide usar antes de entregar la llave de producción. Para cobrar: código de comercio propio, pasar la validación de Transbank y dejar `WEBPAY_API_BASE` vacío.

**Pago por transferencia.** Con `BANK_NAME`, `BANK_ACCOUNT_NUMBER` y `BANK_HOLDER` en `.env` (y opcionales `BANK_ACCOUNT_TYPE`, `BANK_RUT` y `BANK_EMAIL`), el cliente puede pagar por transferencia. Al reservar ve el monto y los datos de la cuenta, con el aviso de poner el código de reserva en el comentario; los mismos datos le llegan por correo y los vuelve a ver en Mi pedido mientras no se pague. En el panel, la tarjeta dice "Transferencia por comprobar" con el monto y el código a buscar; al ver el depósito, el taller la marca "pagada" y el cliente recibe el correo de pago confirmado.

**Cómo se paga.** Si están activas las dos formas, el creador pregunta "Cómo quieres pagar" (transferencia marcada por defecto). Si hay una sola, se usa esa sin preguntar. Sin ninguna, se reserva sin cobrar y el taller escribe para coordinar. Los textos que hablan del pago (portada, creador, términos) cambian solos según lo activo (`js/site.js`, `/api/site`).

**Reservas atrasadas.** Con `ALERT_NEW_HOURS` (nueva sin atender, o transferencia sin recibir) y `ALERT_PAID_HOURS` (pagada sin enviar), el panel marca en rojo y pone arriba las reservas fuera de plazo, y llega un aviso al día al taller. Vacíos, no hay alertas, salvo dos que salen siempre: la del último día de una transferencia (ver abajo) y la de una enviada cuyo correo con el número de seguimiento falló (guardar el envío otra vez lo reintenta; se quita al salir el correo o a los 7 días del último intento).

**Transferencias que no llegan.** Una reserva por transferencia que sigue "nueva" a los 7 días (`TRANSFER_DAYS` en `js/rules.js`) se cancela sola y el cliente recibe un correo. Desde un día antes, el panel la marca en rojo y va en el aviso diario al taller; sin esas 24 horas de aviso no se cancela. Si la plata sí había llegado, el taller puede marcarla "pagada" aunque esté cancelada (solo las que se cancelaron solas).

**Borrado de datos.** Un año después de enviada o cancelada una reserva (`ORDER_RETENTION_DAYS`, 365; 0 = nunca), se borran su modelo, sus fotos, las notas y el envío del panel, y los datos del cliente; quedan el código, la talla y el precio, para las cuentas. Las fotos se borran antes: `PHOTO_RETENTION_CANCELLED_DAYS` (30) y `PHOTO_RETENTION_SHIPPED_DAYS` (90). Los mensajes de contacto se borran con el mismo plazo de `ORDER_RETENTION_DAYS`, contado desde que llegaron.

Para revisarlas, define `ADMIN_USER` y `ADMIN_PASSWORD` en `.env`, reinicia el servidor y entra en [http://127.0.0.1:4173/admin.html](http://127.0.0.1:4173/admin.html), que pide usuario y clave. Para más cuentas, agrega `ADMIN_ACCOUNTS=usuario:clave,usuario2:clave2` (la clave no puede llevar coma: si un trozo no es `usuario:clave`, se ignora toda la lista y se avisa al arrancar); todas pueden hacer lo mismo, y quitar un par y reiniciar le quita el acceso a esa persona. Al ingresar se abre una sesión de 12 horas, guardada en una cookie que el navegador no deja leer a la página. El panel lista las reservas, permite marcar su estado (nueva, pagada, en fabricación, enviada o cancelada; se guarda en `pedidos/estados.json`; solo avanza, nunca vuelve a uno anterior, y una cancelada queda así, salvo la que se canceló sola, que se puede marcar pagada), ver las fotos del cliente, y ver en 3D o descargar el modelo de cada una, anotar la empresa y el número de envío y notas internas (solo para el taller), ver el resumen del mes, leer los mensajes de contacto y descargar en CSV las reservas que se ven con el filtro y la búsqueda. Al publicar el sitio con HTTPS, define `COOKIE_SECURE=true` para que la sesión solo viaje cifrada.

**Estado de los servicios.** Arriba del panel se ve si Tripo, Webpay, el correo y el guardado de reservas funcionan ("Normal", "Con problemas" o "Sin configurar") y el motivo de la falla. Se revisa al abrir el panel, con "Actualizar" y cada 5 minutos con la lista a la vista, como mucho una vez por minuto: si acabas de arreglar algo, espera un minuto y pulsa "Actualizar". Son consultas: no gastan créditos, no crean cobros ni envían correos. Tripo queda "Con problemas" si el saldo no alcanza para un 3D (20 créditos).

**Corregir un estado marcado por error.** El panel no deja volver atrás. Para arreglarlo a mano: detén el servidor, abre `pedidos/estados.json`, busca el código de la reserva, cambia `"status"` al estado correcto (`nueva`, `pagada`, `fabricacion` o `enviada`) y vuelve a iniciarlo. Si la habías marcado enviada, deja también vacío `"shippedMailAt"` (queda `"shippedMailAt": ""`): si no, el correo con el número correcto no saldrá. Si queda mal escrito (una coma o comilla de más o de menos), el panel muestra todas las reservas como "nueva", no deja guardar nada y las de Webpay no se ven: corrige el archivo y reinicia. Hazlo pronto si fue una cancelación: las fotos de una reserva cancelada se borran a los 30 días (`PHOTO_RETENTION_CANCELLED_DAYS`). El correo que ya salió al cliente no se puede retirar.

**Boleta (solo transferencias):** en las reservas pagadas por transferencia, la tarjeta del panel tiene un recuadro "Boleta": el taller elige el archivo (PDF, JPG o PNG, hasta 5 MB) y "Enviar boleta" lo manda adjunto al correo del cliente. El archivo queda en `pedidos/<código>-boleta.<ext>` (entra en los respaldos) y la tarjeta muestra cuándo se envió, con un enlace para verlo. Subir otra la reemplaza y la envía de nuevo. Si el correo no está configurado o falla, la boleta queda guardada y el panel lo avisa. Las reservas pagadas con Webpay no lo muestran: ese comprobante lo entrega Transbank. En el buscador de reservas, "boleta" muestra las que la llevan, "sin boleta" las pagadas por transferencia a las que les falta, y "boleta enviada" o "boleta sin enviar" las que ya la tienen. También se puede buscar por el nombre del archivo que se subió. El archivo se borra junto con los demás datos de la reserva en el borrado anual.

## Mi pedido

En `seguimiento.html` el cliente escribe el código de su reserva y el correo con que la hizo, y ve en qué etapa está (recibida, pagada, en fabricación o enviada), los datos de su figura, los datos para transferir si aún no paga y, si la pide, la figura en 3D. Tras 20 intentos fallidos en 15 minutos desde una misma conexión, la búsqueda se bloquea un rato.

## Avisos por correo

Cada reserva envía dos correos: un aviso al taller (al responderlo le escribes al cliente) y una confirmación al cliente con su código. También salen correos al cliente cuando la reserva pasa a pagada, en fabricación, enviada o cancelada (el de enviada espera a que anotes el número de seguimiento, para incluirlo); al taller cuando alguien escribe por el formulario de contacto, y al taller cuando Tripo se queda sin créditos, rechaza la clave o no responde por más de una hora, cuando hay reservas atrasadas (una vez al día) o cuando un pago de Webpay hay que revisarlo. Si el cliente paga por transferencia, su correo trae los datos de la cuenta. Con `SITE_URL` en `.env`, la confirmación y los avisos de estado terminan con la dirección de Mi pedido (`/seguimiento.html`) y el aviso de reserva al taller con la del panel (`/admin.html`); sin ella van sin enlace. `npm run correos` muestra todos los correos con datos de ejemplo, sin enviarlos. Los textos están en `mailer.mjs`. Se activan definiendo `SMTP_HOST`, `SMTP_USER` y `SMTP_PASS` en `.env`. Si el envío falla, todo queda guardado igual y el error aparece en la consola del servidor; el panel lo dice solo con la boleta y con el aviso de enviada.

El envío usa el paquete `nodemailer`: ejecuta `npm install` una vez antes de `npm start`. Funciona con cualquier servicio SMTP; estas son las dos opciones recomendadas (datos consultados el 26-11-2026):

**a) Gmail, con contraseña de aplicación** (lo más simple para empezar; los correos salen desde tu cuenta de Gmail).

1. Activa la verificación en dos pasos de tu cuenta de Google. Google lo exige para crear contraseñas de aplicación ([support.google.com/accounts/answer/185833](https://support.google.com/accounts/answer/185833)).
2. Crea una contraseña de aplicación en [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords). Son 16 caracteres; Google la anula si cambias la clave de tu cuenta.
3. En `.env`: `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER=` tu dirección de Gmail completa y `SMTP_PASS=` la contraseña de aplicación (sin espacios). `MAIL_FROM` puede quedar vacío. [revisar: el servidor y el puerto de Gmail no se pudieron confirmar en una página oficial de Google en la consulta; son los de uso habitual.]

**b) Resend o Brevo, desde hola@amiguito3d.cl** (los correos salen con el dominio de la marca y llegan mejor a la bandeja de entrada). Ambos necesitan que el dominio amiguito3d.cl esté verificado: hay que agregar en el DNS del dominio los registros que te muestren (SPF y DKIM).

- **Resend** ([resend.com/docs/send-with-smtp](https://resend.com/docs/send-with-smtp)): agrega y verifica el dominio en Resend ([resend.com/docs/add-a-domain](https://resend.com/docs/add-a-domain); suele tardar unos 15 minutos, hasta 72 horas). Luego `SMTP_HOST=smtp.resend.com`, `SMTP_PORT=465`, `SMTP_USER=resend`, `SMTP_PASS=` una clave de la API de Resend y `MAIL_FROM=hola@amiguito3d.cl`.
- **Brevo** ([developers.brevo.com/docs/smtp-integration](https://developers.brevo.com/docs/smtp-integration)): verifica el remitente o el dominio en Brevo. Luego `SMTP_HOST=smtp-relay.brevo.com` [revisar: el nombre del servidor no aparece en la página consultada; confírmalo en la pestaña SMTP de Brevo], `SMTP_PORT=587`, `SMTP_USER` y `SMTP_PASS` = el usuario y la **clave SMTP** de [app.brevo.com/settings/keys/smtp](https://app.brevo.com/settings/keys/smtp) (no la clave de la API) y `MAIL_FROM=hola@amiguito3d.cl`.

`NOTIFY_TO` es la casilla donde llegan los avisos al taller (por defecto, `SMTP_USER`).

**Probar la configuración:** `npm run mail:test -- tu@correo.cl` manda UN correo de prueba con lo que hay en `.env` y, si falla, dice qué revisar: autenticación (usuario o clave), conexión (servidor o puerto) o remitente (`MAIL_FROM` no verificado). Nunca muestra la contraseña. Solo se corre a mano: `npm test` no la usa.

## Formulario de contacto

En las preguntas frecuentes de la portada hay un formulario (nombre, correo y mensaje de hasta 1000 letras) que reemplaza al botón de correo. Los enlaces al correo del pie siguen. El correo de contacto está escrito solo en `js/rules.js` (`CONTACT_EMAIL`): las páginas lo muestran en los enlaces `data-contact-email`, que completa `js/main.js`, así que para cambiarlo basta editar esa línea. Cada mensaje se guarda en `pedidos/contacto.jsonl`, aparece en el panel, con el botón "Mensajes" del encabezado (se responde por correo y se marca como respondido) y, con el correo configurado, llega a `NOTIFY_TO` con "responder a" el cliente. Tiene la misma protección que el creador (pase de la página, campo trampa) y acepta hasta 5 mensajes por hora desde una misma conexión. En GitHub Pages, sin servidor, el formulario avisa que aún no está activo y muestra el correo.

**WhatsApp.** Con `CONTACT_PHONE` en `.env` (con código de país, por ejemplo +56 9 1234 5678), el número aparece en el pie de todas las páginas y en Mi pedido, con un botón que abre WhatsApp. Vacío o inválido, no se muestra.

## Términos y privacidad

`terminos.html` y `privacidad.html` son un **borrador** (dicen "Texto en revisión"), escrito a partir de lo que el sitio hace de verdad. Lo que depende de leyes o de decisiones del negocio está marcado "[revisar]" o "[confirmar]". Se enlazan desde el pie de las páginas públicas, desde la casilla de aceptación del creador y junto al botón de reservar. Si cambias la retención de fotos (`PHOTO_RETENTION_*`), cambia también el texto de privacidad y la pregunta frecuente "¿Qué pasa con mis fotos?".

## Respaldos

- `npm run backup` copia la carpeta de reservas (`ORDERS_DIR`, por defecto `pedidos/`) completa a `BACKUP_DIR` (por defecto `respaldos/`), en una carpeta `pedidos-AAAAMMDD-HHMM`. Conserva los últimos `BACKUP_KEEP` (14) y borra los más antiguos. No copia los archivos `.tmp`. `BACKUP_DIR` no puede quedar dentro de la carpeta de reservas: el respaldo se niega con un aviso (se copiaría a sí mismo, y restaurar borraría los respaldos).
- `npm run restore -- pedidos-20261126-0300` deja ese respaldo como carpeta de reservas. Antes respalda lo que hay, y pide escribir "si" para seguir. **Detén el servidor antes de restaurar.** Después revisa en el panel las transferencias en "nueva": una que marcaste pagada después de ese respaldo vuelve a aparecer sin pagar, y se cancelaría sola (nunca antes de 24 horas). Las reservas posteriores a ese respaldo no están, tampoco las ya pagadas: compara el panel con los correos "Nueva reserva" del taller y con los pagos en el portal de Transbank. Si restauraste en el mismo servidor, siguen en el respaldo que se hizo justo antes de restaurar (la carpeta que muestra al terminar).

Programarlo una vez al día:

- **Windows (Programador de tareas):** Crear tarea básica → Diariamente → Iniciar un programa: `cmd`, con los argumentos `/c cd /d C:\ruta\a\amiguito3d && npm run backup >> respaldos\registro.txt 2>&1`.
- **En el VPS (cron):** lo deja armado el kit de publicación (paso 8 de su guía `PUBLICAR.md`; el kit se copia al proyecto como `deploy/`): `0 3 * * * sh /home/amiguito/amiguito3d/deploy/respaldo.sh >> /home/amiguito/amiguito3d/respaldos/registro.txt 2>&1`.

Un respaldo en el mismo servidor no sirve si el servidor se pierde: `deploy/respaldo.sh` corre `npm run backup` y además sube `respaldos/` a Google Drive con rclone (allá se guardan 14 días).

## Monitoreo

`/api/health` responde `{"ok":true,"ready":…,"writable":…}`: `ok` dice que el servidor responde, `ready` si el servicio 3D está configurado y `writable` si se pueden guardar reservas en `ORDERS_DIR`. No muestra rutas ni claves.

Para enterarte si el sitio se cae, crea un monitor gratis en [UptimeRobot](https://uptimerobot.com): tipo "HTTP(s) - Keyword", dirección `https://tu-sitio/api/health`, palabra clave `"writable":true`, cada 5 minutos, con aviso a tu correo. Así avisa tanto si el servidor no responde como si ya no puede guardar reservas.

## Fuentes

Las fuentes (Nunito y Geist) están en `assets/fonts/`, con sus licencias (SIL Open Font License), y se declaran en `scss/_fonts.scss`. Ya no se piden a Google Fonts: el sitio no conecta con terceros para mostrar el texto. Solo está el subconjunto latino (con tildes y ñ).

## Demo en GitHub Pages

GitHub Pages solo publica las páginas, sin servidor. Ahí `js/api.js` carga `js/demo.js`, que responde las rutas `/api` dentro del navegador con las mismas reglas de reserva (`lib/order-rules.mjs`): la vista previa es siempre la figura de muestra, se puede reservar por transferencia (datos inventados) o con un Webpay de mentira (`demo-webpay.html`), buscar la reserva en Mi pedido, escribir por el formulario de contacto y entrar al panel con usuario y clave `demo`, que parte con 4 reservas de ejemplo. Todo queda solo en ese navegador (localStorage): no se envían correos, no se cobra y no se gastan créditos. Una franja arriba lo avisa y tiene "Reiniciar demo". El sitio con servidor no carga la demo. Para probarla en otro servidor de archivos simple, en la consola del navegador: `localStorage.setItem('amiguito-demo', '1')`.

## Página no encontrada

`404.html` aparece cuando alguien entra a una dirección que no existe. GitHub Pages la usa sola; el servidor la entrega a los navegadores y responde en JSON a todo lo demás.

## Cabeceras de seguridad

El servidor (`lib/http.mjs`) agrega a todas sus respuestas cabeceras que piden al navegador más cuidado: no adivinar tipos de archivo, no mandar la dirección completa a otros sitios, no dejar que otro sitio muestre AMIGUITO 3D dentro de un marco y no usar cámara, micrófono, ubicación ni pagos. A las páginas les agrega además una política de contenido (`Content-Security-Policy`) que solo deja cargar scripts del propio sitio (model-viewer, el visor 3D, es una copia propia en `assets/vendor/`), del decodificador de modelos comprimidos de www.gstatic.com y los pequeños scripts escritos dentro de cada página. Estos últimos se autorizan por su huella (hash), que el servidor calcula solo al entregar la página: si cambias uno, no hay que tocar nada más. Las fuentes son del propio sitio. Si agregas un servicio externo nuevo (otra fuente, un script de estadísticas…), hay que sumarlo en `contentSecurityPolicy`; si no, el navegador lo bloquea y lo avisa en la consola. GitHub Pages no envía estas cabeceras: rigen solo con `npm start` o al publicar el servidor.

## Estilos (Sass)

Los estilos se escriben en la carpeta `scss/`, separados por tema: los tokens (`_tokens.scss`), la base, los componentes y formularios compartidos, y una parte por página en `scss/pages/` (`_home.scss`, `_creator.scss`, `_account.scss`, `_admin.scss`, `_error.scss`). `scss/main.scss` los une en el orden en que se aplican: cada parte puede ajustar a las anteriores. Con Sass se genera `css/main.css`, la hoja que leen todas las páginas y GitHub Pages.

- Ejecuta `npm install` una vez (instala Sass, además de lo del servidor).
- Después de cambiar algo en `scss/`, ejecuta `npm run build:css` para regenerar `css/main.css`.
- Mientras trabajas, `npm run watch:css` lo regenera solo cada vez que guardas un archivo.
- No edites `css/main.css` a mano: se reemplaza al regenerarlo.
- Antes de subir a GitHub, regenera `css/main.css` y súbelo junto con los cambios de `scss/`: GitHub Pages publica el `.css`, no compila el `.scss`.

`scss/_mixins.scss` trae atajos para escribir estilos nuevos: `@include phone { … }` para reglas solo en celular. Para usarlos, agrega `@use 'mixins' as *;` al principio del archivo. Los colores son variables de CSS definidas en `_tokens.scss` (`var(--color-accent)`, `var(--color-paper-2)`…), porque cambian solas en modo oscuro; no escribas colores sueltos fuera de ese archivo.

Las vistas previas en curso se mantienen en memoria, así que se pierden al reiniciar el servidor; las reservas ya registradas no.

## Revisar el código

Con `npm install` hecho, estos comandos revisan el JavaScript (no cambian nada del sitio):

- `npm test`: corre todas las pruebas de `test/` (precios y extras, pase contra spam, correos, pagos, respaldos, páginas…). Ninguna usa la clave real de Tripo ni envía correos.
  - `e2e.test.mjs` levanta el servidor de verdad contra los simuladores y recorre vista previa, reserva, Mi pedido y el panel, con sus casos de error.
  - `admin-ui.test.mjs` y `creator-ui.test.mjs` abren el panel y el creador en Edge o Chrome (sin ventana, con `playwright-core`) y hacen lo que haría una persona. Si el equipo no tiene ninguno de los dos, se saltan y lo avisan.
  - `pages.test.mjs` revisa que el menú y el pie sean iguales en las 7 páginas.
  - En total tarda unos 40 segundos.
- `npm run lint`: ESLint avisa de variables sin uso, nombres mal escritos y errores comunes.
- `npm run format`: Prettier deja el formato parejo en todos los `.js` y `.mjs` (comillas, sangría, largo de línea).
- `npm run check`: los tres a la vez, sin modificar archivos. Conviene correrlo antes de cada commit.

Para que VS Code formatee al guardar, instala la extensión Prettier: toma la configuración de `.prettierrc.json`.
