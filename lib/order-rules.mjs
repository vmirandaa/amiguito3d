// Reglas de una vista previa y de una reserva: textos, opciones y precios. No tocan el disco ni la red.
import {
  BASE_NAME_MAX,
  LINK,
  TRANSFER_DAYS,
  maxQuantity,
  extrasPrice,
  canPaint,
  unitPrice,
  pickOption
} from '../js/rules.js';
import { COMUNAS } from '../js/comunas.js';

// Texto de un campo JSON del navegador: solo texto o número. Un objeto como {"toString":1} hacía fallar String() (500).
export function asText(value) {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}
// eslint-disable-next-line no-control-regex -- buscar caracteres de control es justamente la idea
const CONTROL_CHARS = /[\u0000-\u001f\u007f]+/g;
// Quita caracteres de control y espacios de más, y recorta al largo máximo.
export function cleanText(value, max) {
  return asText(value).replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
// eslint-disable-next-line no-control-regex -- igual que CONTROL_CHARS, sin el salto de línea
const CONTROL_EXCEPT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f]+/g;
// Como cleanText, pero conserva los saltos de línea (notas internas en varias líneas).
export function cleanNote(value, max) {
  return asText(value).replace(/\r\n?/g, '\n').replace(CONTROL_EXCEPT_NEWLINE, ' ').trim().slice(0, max);
}
// Correo de un cliente (reserva y contacto). Sin ? & , ; < > ni comillas: un correo así podía meter asunto y texto
// en el enlace mailto: del panel.
export const EMAIL_FORMAT = /^[^\s@?&,;<>"']+@[^\s@?&,;<>"']+\.[^\s@?&,;<>"']+$/;
export const TAIL_OPTIONS = ['visible', 'not-visible', 'no-tail'];
// Resumen en español de la cola para el panel de reservas.
export function tailSummary(tail, tailNotes) {
  if (tail === 'not-visible') return 'Cola (no se ve en las fotos): ' + (tailNotes || 'sin descripción');
  if (tail === 'no-tail') return 'No tiene cola o es muy corta';
  return '';
}
// Extras del pedido (formato, estilo, base y cantidad): se validan contra data/catalog.json y el precio se calcula aquí,
// nunca con lo que mande el navegador. Devuelve { error } si algo no corresponde.
export function readOrderExtras(catalog, body) {
  const extras = catalog.extras || {};
  const formato = pickOption(extras.formatos, body.format);
  const estilo = pickOption(extras.estilos, body.style);
  const base = pickOption(extras.bases, body.base);
  if ((body.format && !formato) || (body.style && !estilo) || (body.base && !base))
    return { error: 'Alguna de las opciones elegidas ya no está disponible. Recarga la página.' };
  const max = maxQuantity(extras);
  const quantity = Number(asText(body.quantity ?? 1));
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > max)
    return { error: 'La cantidad debe ser entre 1 y ' + max + '.' };
  const baseName = base?.conNombre ? cleanText(body.baseName, BASE_NAME_MAX) : '';
  if (base?.conNombre && !baseName) return { error: 'Escribe el nombre que va en la base.' };
  // Va en el correo de confirmación (ver LINK).
  if (LINK.test(baseName)) return { error: 'El nombre de la base no puede llevar enlaces ni direcciones web.' };
  const extraPrice = extrasPrice([formato, estilo, base]);
  // Resumen legible para el panel, Mi pedido y los correos. Solo nombra lo que se aparta de lo básico.
  const parts = [];
  if (formato && Number(formato.precio) > 0)
    parts.push(formato.nombre.charAt(0).toLowerCase() + formato.nombre.slice(1));
  if (estilo && Number(estilo.precio) > 0) parts.push('estilo ' + estilo.nombre.toLowerCase());
  if (base && Number(base.precio) > 0)
    parts.push(base.conNombre ? base.nombre.toLowerCase() + ' «' + baseName + '»' : base.nombre.toLowerCase());
  return {
    format: formato?.id || '',
    style: estilo?.id || '',
    base: base?.id || '',
    baseName,
    quantity,
    extraPrice,
    items: [formato, estilo, base],
    extrasText: parts.join(' · ')
  };
}

// Datos de la reserva a partir de lo que envió el cliente y de su vista previa, con el precio calculado aquí.
// Devuelve { error } si algo no corresponde, o { order } sin código ni archivos (eso lo agrega handleOrder).
export function buildOrder(catalog, body, task) {
  const size = catalog.tallas.find((item) => item.id === body.size);
  if (!size) return { error: 'Elige un tamaño para tu amiguito.' };
  // Acabado: en blanco (incluido) o pintada por el taller, con el recargo que indica data/catalog.json para esa talla.
  const painted = body.finish === 'pintada';
  if (painted && !canPaint(size)) return { error: 'Esta talla no se ofrece pintada.' };
  const extras = readOrderExtras(catalog, body);
  if (extras.error) return extras;
  const name = cleanText(body.name, 80);
  const email = cleanText(body.email, 120);
  if (!name) return { error: 'Escribe tu nombre para reservar.' };
  if (!EMAIL_FORMAT.test(email)) return { error: 'Revisa tu correo: lo usaremos para confirmar el pedido.' };
  // Teléfono chileno: el courier lo pide para coordinar la entrega. +56 y 9 dígitos, con espacios o guiones.
  const phone = cleanText(body.phone, 20);
  if (!/^\+?[\d\s()-]+$/.test(phone) || !/^56\d{9}$/.test(phone.replace(/\D/g, '')))
    return { error: 'Revisa tu teléfono: debe tener 9 dígitos (por ejemplo 9 1234 5678).' };
  // Dirección de envío: por courier a todo Chile.
  // Solo texto: una lista como ["Valparaíso"] pasaba Object.hasOwn y quedaba guardada como lista.
  const region = Object.hasOwn(COMUNAS, asText(body.region)) ? asText(body.region) : '';
  const commune = region && COMUNAS[region].includes(asText(body.commune)) ? asText(body.commune) : '';
  const address = cleanText(body.address, 160);
  if (!region) return { error: 'Elige la región a la que enviamos tu amiguito.' };
  if (!commune) return { error: 'Elige la comuna a la que enviamos tu amiguito.' };
  if (!address) return { error: 'Escribe la dirección de envío (calle y número).' };
  // Nombre y dirección salen en el correo de confirmación, que va a la dirección escrita: con un enlace ahí, el
  // formulario serviría para mandar publicidad a cualquiera desde el correo del taller. (El nombre de la mascota se
  // revisa al crear la vista previa, y el de la base en readOrderExtras.)
  if (LINK.test(name)) return { error: 'Tu nombre no puede llevar enlaces ni direcciones web.' };
  if (LINK.test(address)) return { error: 'La dirección no puede llevar enlaces ni direcciones web.' };
  // El nombre y los comentarios pueden venir corregidos después de la vista previa; si no vienen, los de ella.
  const petName = body.petName === undefined ? task.petName : cleanText(body.petName, 40);
  if (LINK.test(petName)) return { error: 'El nombre de tu mascota no puede llevar enlaces ni direcciones web.' };
  const unit = unitPrice(size, painted, extras.items);
  // Regalo: no cambia el precio; se envía a la dirección que se escribió.
  const gift = body.gift === true;
  return {
    order: {
      size: size.id,
      measure: size.medida,
      finish: painted ? 'pintada' : 'blanco',
      basePrice: size.precio,
      paintPrice: painted ? Number(size.pintada) : 0,
      format: extras.format,
      style: extras.style,
      base: extras.base,
      baseName: extras.baseName,
      extraPrice: extras.extraPrice,
      extrasText: extras.extrasText,
      quantity: extras.quantity,
      unitPrice: unit,
      price: unit * extras.quantity,
      name,
      email,
      phone,
      address,
      commune,
      region,
      petName,
      species: task.species,
      petNotes: body.petNotes === undefined ? task.petNotes || '' : cleanText(body.petNotes, 300),
      notes: cleanText(body.notes, 300),
      gift,
      giftTo: gift ? cleanText(body.giftTo, 80) : '',
      giftMessage: gift ? cleanText(body.giftMessage, 200) : '',
      provider: task.provider,
      providerTask: task.ref
    }
  };
}

// Reserva atrasada: "nueva" sin atender o "pagada" sin enviar por más horas de las fijadas (0 = sin alerta).
// El reloj parte en el último cambio de estado, o al reservar si nunca cambió. Devuelve el motivo o ''.
export function overdueReason(order, limits, now = Date.now()) {
  // Al cliente no le llegó su número de seguimiento y el taller tiene que reenviarlo (ver sendShippedMail). Hasta 7 días
  // después del último intento: si su correo no existe, reenviarlo nunca resulta y el aviso quedaba pegado.
  if (order?.status === 'enviada' && now - Date.parse(order.shippedMailFailed) < 7 * 24 * 3600_000)
    return order.shippedMailSending
      ? 'El correo con el número de seguimiento está saliendo: actualiza en un momento'
      : 'El correo con el número de seguimiento no salió: guarda el envío otra vez para reenviarlo';
  // El último día de una transferencia se avisa siempre, haya o no plazos: después se cancela sola (expireTransfers).
  if (order?.status === 'nueva' && order.payment === 'transfer') {
    const age = now - new Date(order.createdAt).getTime();
    if (age >= (TRANSFER_DAYS - 1) * 24 * 3600_000)
      return 'Transferencia sin recibir: se cancela sola en menos de un día';
  }
  const hours = order?.status === 'nueva' ? limits.newHours : order?.status === 'pagada' ? limits.paidHours : 0;
  if (!(hours > 0)) return '';
  const since = new Date(order.statusUpdatedAt || order.createdAt).getTime();
  if (!Number.isFinite(since) || now - since < hours * 3600_000) return '';
  const span = hours % 24 === 0 ? hours / 24 + (hours === 24 ? ' día' : ' días') : hours + ' h';
  if (order.status === 'pagada') return 'Pagada y sin enviar hace más de ' + span;
  // Por transferencia, "nueva" es esperar la plata: el taller revisa su cuenta o le escribe al cliente.
  return (order.payment === 'transfer' ? 'Transferencia sin recibir hace más de ' : 'Sin atender hace más de ') + span;
}

// Boleta que el taller sube desde el panel: PDF, JPG o PNG. Se reconoce por los primeros bytes del archivo,
// no por el nombre ni por el tipo que declara el navegador. Devuelve null si no es ninguno de los tres.
const RECEIPT_TYPES = [
  { ext: 'pdf', type: 'application/pdf', magic: [0x25, 0x50, 0x44, 0x46, 0x2d] }, // %PDF-
  { ext: 'jpg', type: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  { ext: 'png', type: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }
];
export function receiptType(bytes) {
  const found = RECEIPT_TYPES.find(({ magic }) => magic.every((byte, index) => bytes[index] === byte));
  return found ? { ext: found.ext, type: found.type } : null;
}
// Nombre con que el taller subió la boleta (llega en una cabecera, codificado): solo se muestra y se busca en el
// panel, nunca se usa como ruta. Sin carpetas ni caracteres raros, hasta 120 letras; '' si no se puede leer.
export function receiptName(header) {
  let name = '';
  try {
    name = decodeURIComponent(String(header || ''));
  } catch {
    return '';
  }
  return cleanText(name.split(/[\\/]/).pop(), 120);
}
// Los nombres que puede tener la boleta guardada de una reserva (uno por tipo de archivo).
export const receiptFiles = (code) => RECEIPT_TYPES.map((type) => code + '-boleta.' + type.ext);
// Tipo de una boleta ya guardada, por su nombre (<código>-boleta.<ext>); null si el nombre no es de una boleta.
export function receiptFileType(file) {
  const ext = /^F-[0-9A-F]{8}-boleta\.(pdf|jpg|png)$/.exec(String(file || ''))?.[1];
  return RECEIPT_TYPES.find((type) => type.ext === ext)?.type || null;
}
