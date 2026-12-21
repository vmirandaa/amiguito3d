// Reglas que comparten el navegador (creador, Mi pedido) y el servidor. Si cambias una, cambia en los dos lados.
// El navegador las usa para avisar antes de enviar; el servidor las vuelve a revisar y es quien decide el precio final.

// Fotos de la mascota: una en "Foto suelta" o hasta cuatro por ángulos (frente, costados y espalda).
// El límite de peso es para la foto ya achicada por el navegador, que es la que se envía.
export const MAX_PHOTOS = 4;
// Vistas previas 2D por figura, contando la primera (cada una tiene un costo en el servicio).
export const MAX_PREVIEWS = 3;
export const MAX_PHOTO_MB = 5; // el navegador las deja en 4 MB o menos; con más, 4 subidas juntas ocupan mucha memoria
export const MAX_PHOTO_BYTES = MAX_PHOTO_MB * 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

// Precio en pesos chilenos: 22990 → $22.990.
export function formatPrice(value) {
  return '$' + Number(value).toLocaleString('es-CL');
}
export const SPECIES_LABELS = { perro: 'Perro', gato: 'Gato', otro: 'Otro animal' };

// Estados de una reserva, en orden, con su nombre para mostrar. El orden importa: canMoveTo (abajo) solo deja
// avanzar en esta lista, así que reordenarla cambia qué cambios de estado se permiten.
export const STATE_LABELS = {
  nueva: 'Nueva',
  pagada: 'Pagada',
  fabricacion: 'En fabricación',
  enviada: 'Enviada',
  cancelada: 'Cancelada'
};
export const ORDER_STATES = Object.keys(STATE_LABELS);
// Los estados solo avanzan (se pueden saltar), nunca vuelven a uno anterior; una reserva cancelada queda así.
export const canMoveTo = (from, to) => ORDER_STATES.indexOf(to) >= ORDER_STATES.indexOf(from || 'nueva');
// Estados de una reserva ya pagada.
export const PAID_STATES = ['pagada', 'fabricacion', 'enviada'];
// Por transferencia, el 3D (que se paga al servicio) se pide recién cuando el taller marca la reserva pagada.
export const transferPaid = (order) => order.payment !== 'transfer' || PAID_STATES.includes(order.status);
// Boleta que el taller sube en el panel para las reservas por transferencia (el servidor revisa además el contenido).
export const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;
export const RECEIPT_ACCEPT = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
// Palabras con que el buscador del panel encuentra una reserva según su boleta: "boleta" (todas las que la
// llevan), "sin boleta" (pagadas por transferencia a las que falta), "boleta enviada" o "boleta sin enviar".
// Vacío en las que no llevan boleta: Webpay, sin pagar, canceladas o con los datos ya borrados.
export function receiptSearchText(order) {
  if (order.payment !== 'transfer' || order.dataDeletedAt) return '';
  if (order.receipt)
    // También por el nombre del archivo: el que tenía al subirlo y el que quedó guardado.
    return [
      order.receipt.mailed ? 'boleta enviada' : 'boleta sin enviar boleta guardada',
      order.receipt.name,
      order.receipt.file
    ]
      .filter(Boolean)
      .join(' ');
  return PAID_STATES.includes(order.status) ? 'sin boleta falta boleta' : '';
}
// Estados que se avisan al cliente por correo. "Nueva" solo se ve en Mi pedido.
// Las reservas antiguas en "contactada" (estado que ya no existe) se leen como nueva.
export const STATUS_MAIL = ['pagada', 'fabricacion', 'enviada', 'cancelada'];

// Ángulos de las fotos en "Por ángulos" (el nombre en inglés es el que entiende el servicio 3D).
export const ANGLE_LABELS = { Front: 'Frente', Left: 'Costado izquierdo', Right: 'Costado derecho', Back: 'Espalda' };

// La figura en pocas palabras: "2 × 8 cm, pintada".
export function figureText(order) {
  return (
    (Number(order.quantity) > 1 ? order.quantity + ' × ' : '') +
    order.measure +
    (order.finish === 'pintada' ? ', pintada' : ', en blanco')
  );
}

// Código de reserva: F- y ocho caracteres hexadecimales (F-ABCDEF12).
export const ORDER_CODE = /^F-[0-9A-F]{8}$/;
// Correo de contacto del taller: el único lugar donde está escrito. Las páginas lo muestran en los enlaces
// [data-contact-email], que completa js/main.js; el servidor y los scripts lo importan de aquí.
export const CONTACT_EMAIL = 'contacto.amiguito3D@gmail.com';
export const CONTACT_MAILTO = 'mailto:' + CONTACT_EMAIL.toLowerCase();
// El creador guarda en este navegador el código y el correo de la última reserva: Mi pedido la abre sola.
export const LAST_ORDER_KEY = 'amiguito-mi-pedido';

// Nombre grabado en la base.
export const BASE_NAME_MAX = 24;
// La dirección en una línea, para el panel, los correos y el CSV.
export const addressLine = (order) => [order.address, order.commune, order.region].filter(Boolean).join(', ');

// Cuántas figuras iguales se pueden pedir en una reserva (cantidadMaxima en data/catalog.json).
export function maxQuantity(extras) {
  return Number(extras?.cantidadMaxima) || 10;
}

// Una talla se ofrece pintada si data/catalog.json le pone un recargo ("pintada").
export function canPaint(size) {
  return Boolean(size && Number(size.pintada) > 0);
}

// Opción de un extra (formato, estilo o base) por su id; sin id, la primera del catálogo. Un id que no existe da
// undefined: el servidor lo rechaza. La usan el creador y el servidor, así eligen igual la opción por defecto.
export function pickOption(list, id) {
  if (!Array.isArray(list) || !list.length) return undefined;
  return id ? list.find((item) => item.id === id) : list[0];
}

// Suma de los recargos de los extras elegidos (formato, estilo, base). Un extra que falta no suma.
export function extrasPrice(items) {
  return items.reduce((total, item) => total + (Number(item?.precio) || 0), 0);
}

// Precio de una figura: talla, más el recargo de pintarla si corresponde, más los extras.
export function unitPrice(size, painted, items) {
  return size.precio + (painted ? Number(size.pintada) : 0) + extrasPrice(items);
}

// Los datos para transferir, fila por fila (lo que falte no se muestra): en el creador, Mi pedido y el correo.
export function transferRows(bank) {
  return [
    ['Banco', bank.bank],
    ['Tipo de cuenta', bank.accountType],
    ['Número de cuenta', bank.number],
    ['Titular', bank.holder],
    ['RUT', bank.rut],
    ['Correo', bank.email]
  ].filter(([, value]) => value);
}
