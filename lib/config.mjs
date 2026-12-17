// Configuración del servidor: lee .env (antes que nada) y define carpetas, puerto y el servicio 3D en uso.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { tripo } from '../providers/tripo.mjs';

// Carpeta del proyecto (este archivo está en lib/).
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Tallas, precios y extras: se lee cada vez, así un cambio en data/catalog.json vale sin reiniciar.
export const loadCatalog = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'catalog.json'), 'utf8'));

// Lee .env sin pisar las variables que ya vengan definidas desde afuera.
if (fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));

// Número de una variable de entorno; vacía, negativa o no numérica usa el valor por defecto
// (así "PREVIEW_DAILY_BUDGET=" sin número no se lee como 0, que significa "sin límite").
export function envNumber(name, fallback) {
  const raw = process.env[name]?.trim();
  const value = Number(raw || fallback);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export const PORT = envNumber('PORT', 4173);
export const HOST = process.env.HOST || '127.0.0.1';
// Carpeta de reservas. ORDERS_DIR permite apuntar a otra (por ejemplo, datos de demostración).
export const ORDERS_DIR = process.env.ORDERS_DIR ? path.resolve(process.env.ORDERS_DIR) : path.join(ROOT, 'pedidos');
export const ORDERS_FILE = path.join(ORDERS_DIR, 'pedidos.jsonl');
export const STATES_FILE = path.join(ORDERS_DIR, 'estados.json');
// Mensajes del formulario de contacto, uno por línea. Solo los lee el panel.
export const CONTACT_FILE = path.join(ORDERS_DIR, 'contacto.jsonl');
// Mensajes ya respondidos: { número de línea: { repliedAt } }. El que no está, es nuevo.
export const CONTACT_STATES_FILE = path.join(ORDERS_DIR, 'contacto-estados.json');
// Las fotos de una vista previa se guardan aquí de forma temporal; solo pasan a la carpeta de reservas si el cliente reserva.
export const PHOTO_TMP = path.join(os.tmpdir(), 'amiguito-photos-' + PORT);

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

// Número de WhatsApp del negocio, solo dígitos con código de país (como lo pide wa.me), o '' si no hay uno válido.
// Acepta "+56 9 1234 5678", "56912345678" o "912345678" (celular chileno sin el 56).
export function whatsappNumber(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  const full = /^9\d{8}$/.test(digits) ? '56' + digits : digits;
  return /^\d{10,15}$/.test(full) ? full : '';
}
export const CONTACT_PHONE = whatsappNumber(process.env.CONTACT_PHONE);

// Datos para pagar por transferencia: se muestran al cliente al reservar y van en su correo. Sin banco, número de
// cuenta y titular, la transferencia no se ofrece.
export function bankDetails(env = process.env) {
  const get = (name) => env[name]?.trim() || '';
  const bank = {
    bank: get('BANK_NAME'),
    accountType: get('BANK_ACCOUNT_TYPE'),
    number: get('BANK_ACCOUNT_NUMBER'),
    holder: get('BANK_HOLDER'),
    rut: get('BANK_RUT'),
    email: get('BANK_EMAIL')
  };
  return bank.bank && bank.number && bank.holder ? bank : null;
}

// Servicio de generación 3D (providers/tripo.mjs).
export const provider = tripo;
// Plazos de las alertas de reservas atrasadas, en horas (vacío o 0 = sin alerta). Por definir con el taller.
export function overdueLimits() {
  return { newHours: envNumber('ALERT_NEW_HOURS', 0), paidHours: envNumber('ALERT_PAID_HOURS', 0) };
}
