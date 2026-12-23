// Borrador del creador: guarda en este navegador las fotos ya preparadas y lo elegido, para no perderlo al recargar (hasta 24 horas).
// Va en IndexedDB porque las fotos son archivos (localStorage solo guarda texto y tiene poco espacio).
// Si IndexedDB no está disponible (modo privado, bloqueado), todo sigue funcionando, solo que sin guardar.
const DB_NAME = 'amiguito-creador';
const STORE = 'borrador';
const KEY = 'actual';
// Un borrador sin cambios por más de 24 horas se borra al abrir el creador (lo promete privacidad.html).
const MAX_AGE = 24 * 60 * 60 * 1000;
let dbPromise = null;
let saveTimer = 0;
let stopped = false;
// Sube con cada borrado: un guardado que empezó antes (leyendo las fotos) ya no escribe encima.
let clearedAt = 0;
// Si esta pestaña guardó el borrador que hay ahora (ver scheduleSave).
let savedHere = false;

function openDb() {
  if (!dbPromise)
    dbPromise = new Promise((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onsuccess = () => {
        // Si otra pestaña necesita actualizar la base, esta conexión se cierra para no bloquearla; la próxima
        // vez se abre de nuevo (sin esto, los guardados siguientes fallaban en silencio).
        open.result.onversionchange = () => {
          open.result.close();
          dbPromise = null;
        };
        // El navegador también puede cerrarla por su cuenta (al borrar los datos del sitio con la página abierta).
        open.result.onclose = () => (dbPromise = null);
        resolve(open.result);
      };
      open.onerror = () => fail(open.error);
      open.onblocked = () => fail(new Error('IndexedDB bloqueado'));
      function fail(error) {
        dbPromise = null;
        reject(error);
      }
    });
  return dbPromise;
}
async function run(mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let transaction;
    try {
      transaction = db.transaction(STORE, mode);
    } catch (error) {
      // Conexión cerrada sin aviso: la próxima vez se abre una nueva en vez de fallar para siempre.
      dbPromise = null;
      throw error;
    }
    const result = action(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(result.result);
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });
}

// El borrador guardado, o null si no hay, si no se puede leer o si venció (entonces también se borra).
export async function loadDraft() {
  try {
    const draft = await run('readonly', (store) => store.get(KEY));
    if (!draft) return null;
    if (!(Date.now() - draft.savedAt < MAX_AGE)) {
      await clearDraft();
      return null;
    }
    return draft;
  } catch {
    return null;
  }
}
// Guarda lo que devuelva collect() (puede ser una promesa), medio segundo después del último cambio (se escribe una vez aunque se tipee rápido).
// Si collect() devuelve null no hay nada que valga la pena guardar, y se borra lo que guardó esta pestaña. Todas las
// pestañas comparten el borrador: otra pestaña del creador abierta y vacía borraba el de esta al tocar cualquier campo.
let pendingCollect = null;
// El guardado en curso (leyendo las fotos o escribiendo): flushDraft también lo espera.
let writing = Promise.resolve();
export function scheduleSave(collect) {
  if (stopped) return;
  window.clearTimeout(saveTimer);
  pendingCollect = collect;
  saveTimer = window.setTimeout(() => (writing = write(collect)), 500);
}
async function write(collect) {
  pendingCollect = null;
  if (stopped) return;
  const started = clearedAt;
  // Si una foto ya no se puede leer (se borró o se movió el archivo), queda el último borrador bueno.
  const data = await collect().catch(() => undefined);
  if (data === undefined) return;
  // Mientras se leían las fotos pudo hacerse la reserva o "Empezar de cero": entonces no se guarda.
  if (stopped || started !== clearedAt) return;
  if (!data && !savedHere) return;
  savedHere = Boolean(data);
  await run('readwrite', (store) =>
    data ? store.put({ ...data, savedAt: Date.now() }, KEY) : store.delete(KEY)
  ).catch(() => {});
}
// Guarda ya lo que estaba por guardarse (antes de ir a pagar a Webpay: al volver, el creador tiene todo).
export async function flushDraft() {
  if (pendingCollect) {
    window.clearTimeout(saveTimer);
    writing = write(pendingCollect);
  }
  await writing;
}
// Vuelve a guardar después de una reserva, cuando la persona genera otra figura en la misma visita.
export function resumeSaving() {
  stopped = false;
}
// Borra el borrador. Con stop, deja de guardar (la reserva ya se hizo y el creador debe quedar vacío al volver).
export async function clearDraft({ stop = false } = {}) {
  if (stop) stopped = true;
  clearedAt += 1;
  window.clearTimeout(saveTimer);
  pendingCollect = null;
  try {
    await run('readwrite', (store) => store.delete(KEY));
  } catch {
    /* sin IndexedDB no hay nada que borrar */
  }
}
