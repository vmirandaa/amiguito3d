// Resumen del mes, filtro por estado, buscador y exportación a CSV, sobre las tarjetas de cards.js.
import { formatPrice, SPECIES_LABELS, STATE_LABELS } from '../rules.js';
import { el, setMessage } from '../dom.js';
import { toCsv, csvDate } from '../csv.js';
import { boardMessage, plainText } from './shared.js';
import { renderCards, arrangeCards, showCards, restoreDrafts } from './cards.js';

const statsBox = document.querySelector('#admin-stats');
const filterSelect = document.querySelector('#admin-filter');
const searchInput = document.querySelector('#admin-search');
const countLine = document.querySelector('#admin-count');
const csvButton = document.querySelector('#admin-csv');
const sortSelect = document.querySelector('#admin-sort');
let allOrders = [];
let allStates = [];
let currentFilter = 'todas';
// Vistas previas del mes y créditos por cada una, que manda el servidor junto con las reservas.
let previewStats = null;

// Dibuja las tarjetas de las reservas cargadas, devuelve a cada una lo escrito sin guardar y aplica filtro y búsqueda.
export function showOrders(orders, states, previews, drafts) {
  allOrders = orders;
  allStates = states;
  previewStats = previews;
  renderCards(orders, states, refreshBoard);
  sortBoard();
  restoreDrafts(drafts);
  refreshBoard();
}

function stat(label, value, note) {
  return el('div', { className: 'admin-stat' }, el('span', label), el('strong', value), el('small', note));
}
// Las ventas se cuentan por la fecha de la reserva, no por la del pago, que el panel no registra.
function renderStats(orders) {
  const now = new Date();
  const inMonth = orders.filter((order) => {
    const date = new Date(order.createdAt);
    return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
  });
  const sum = (list) => list.reduce((total, order) => total + (Number(order.price) || 0), 0);
  const figures = (list) => list.reduce((total, order) => total + (Number(order.quantity) || 1), 0);
  const sold = inMonth.filter((order) => order.status === 'pagada' || order.status === 'enviada');
  const pending = orders.filter((order) => order.status === 'nueva');
  const month = now.toLocaleString('es-CL', { month: 'long' });
  const active = inMonth.filter((order) => order.status !== 'cancelada').length;
  const since = now.getTime() - 28 * 24 * 60 * 60 * 1000;
  const lastWeeks = orders.filter(
    (order) => order.status !== 'cancelada' && new Date(order.createdAt).getTime() >= since
  ).length;
  const overdue = orders.filter((order) => order.overdue).length;
  const stats = [
    overdue
      ? stat(
          'Atrasadas',
          String(overdue),
          overdue === 1 ? 'reserva fuera de plazo, arriba' : 'reservas fuera de plazo, arriba'
        )
      : null,
    stat(
      'Vendido en ' + month,
      formatPrice(sum(sold)),
      figures(sold) + (figures(sold) === 1 ? ' figura pagada o enviada' : ' figuras pagadas o enviadas')
    ),
    stat(
      'Por cobrar',
      formatPrice(sum(pending)),
      pending.length + (pending.length === 1 ? ' reserva nueva' : ' reservas nuevas')
    ),
    stat('Reservas en ' + month, String(active), 'sin contar las canceladas'),
    stat('Reservas en 4 semanas', String(lastWeeks), 'últimos 28 días, sin contar las canceladas'),
    previewStats
      ? stat(
          'Vistas previas en ' + month,
          String(previewStats.month),
          'unos ' + previewStats.month * previewStats.creditsEach + ' créditos (aprox.)'
        )
      : null
  ];
  statsBox.replaceChildren(...stats.filter(Boolean));
}
// Menú "Mostrar": todas o un estado, con cuántas reservas hay en cada uno (los estados sin reservas no salen).
function renderFilters(orders, states) {
  const options = ['todas', ...states].flatMap((state) => {
    const count = state === 'todas' ? orders.length : orders.filter((order) => order.status === state).length;
    if (state !== 'todas' && !count && currentFilter !== state) return [];
    const label = state === 'todas' ? 'Todas' : STATE_LABELS[state] || state;
    return [el('option', { value: state }, label + ' (' + count + ')')];
  });
  filterSelect.replaceChildren(...options);
  filterSelect.value = currentFilter;
}
filterSelect.addEventListener('change', () => {
  currentFilter = filterSelect.value;
  refreshBoard();
});
function matchesSearch(order, query) {
  if (!query) return true;
  return [order.code, order.name, order.email, order.petName, order.notes, order.petNotes].some((value) =>
    plainText(value).includes(query)
  );
}
searchInput.addEventListener('input', () => refreshBoard());

// Orden de la lista. Las atrasadas siempre van arriba; el orden elegido queda guardado en este navegador.
// Solo se reordena al elegir otro orden o al cargar: cambiar el estado de una reserva no la mueve de lugar.
const byDate = (order) => new Date(order.createdAt).getTime() || 0;
const SORTS = {
  recientes: (a, b) => byDate(b) - byDate(a),
  antiguas: (a, b) => byDate(a) - byDate(b),
  cliente: (a, b) => (a.name || '').localeCompare(b.name || '', 'es', { sensitivity: 'base' }),
  mascota: (a, b) => (a.petName || '').localeCompare(b.petName || '', 'es', { sensitivity: 'base' }),
  precio: (a, b) => (Number(b.price) || 0) - (Number(a.price) || 0)
};
const SORT_KEY = 'amiguito-admin-orden';
try {
  const saved = window.localStorage.getItem(SORT_KEY);
  if (saved in SORTS) sortSelect.value = saved;
} catch {
  /* sin almacenamiento: queda el orden por defecto */
}
function sortBoard() {
  const compare = SORTS[sortSelect.value] || SORTS.recientes;
  arrangeCards((a, b) => Boolean(b.overdue) - Boolean(a.overdue) || compare(a, b));
}
sortSelect.addEventListener('change', () => {
  try {
    window.localStorage.setItem(SORT_KEY, sortSelect.value);
  } catch {
    /* sin almacenamiento: el orden vale hasta recargar */
  }
  sortBoard();
});

// Las reservas que pasan el filtro por estado y la búsqueda: las de la lista y las que van al CSV.
function visibleOrders() {
  const query = plainText(searchInput.value.trim());
  return allOrders.filter(
    (order) => (currentFilter === 'todas' || order.status === currentFilter) && matchesSearch(order, query)
  );
}
// Pone al día el resumen, los filtros y qué tarjetas se ven, sin volver a dibujarlas.
function refreshBoard() {
  renderStats(allOrders);
  renderFilters(allOrders, allStates);
  const visible = visibleOrders();
  showCards(new Set(visible.map((order) => order.code)), allOrders.length);
  csvButton.disabled = !visible.length;
  countLine.textContent =
    visible.length === allOrders.length ? '' : 'Mostrando ' + visible.length + ' de ' + allOrders.length + ' reservas.';
}

// --- Exportar a CSV: las reservas que se ven con el filtro y la búsqueda actuales ---
const CSV_COLUMNS = [
  ['Código', (order) => order.code],
  ['Fecha', (order) => csvDate(order.createdAt)],
  ['Estado', (order) => STATE_LABELS[order.status] || order.status],
  ['Cliente', (order) => order.name],
  ['Correo', (order) => order.email],
  ['Teléfono', (order) => order.phone],
  ['Región', (order) => order.region],
  ['Comuna', (order) => order.commune],
  ['Dirección', (order) => order.address],
  ['Mascota', (order) => order.petName],
  ['Especie', (order) => SPECIES_LABELS[order.species] || order.species],
  ['Talla', (order) => order.measure],
  ['Acabado', (order) => (order.finish === 'pintada' ? 'Pintada' : 'En blanco')],
  ['Extras', (order) => order.extrasText],
  ['Cantidad', (order) => order.quantity || 1],
  ['Precio', (order) => order.price],
  ['Regalo para', (order) => (order.gift ? order.giftTo || 'Sí' : '')],
  ['Dedicatoria', (order) => order.giftMessage],
  ['Comentarios', (order) => order.notes],
  ['Detalles de la mascota', (order) => order.petNotes],
  ['Empresa de envío', (order) => order.shipping?.carrier],
  ['Número de seguimiento', (order) => order.shipping?.number],
  ['Notas internas', (order) => order.internalNotes]
];
csvButton.addEventListener('click', () => {
  const orders = visibleOrders();
  const csv = toCsv([
    CSV_COLUMNS.map(([title]) => title),
    ...orders.map((order) => CSV_COLUMNS.map(([, get]) => get(order)))
  ]);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = el('a', {
    href: url,
    download: 'reservas-amiguito3d-' + new Date().toLocaleDateString('sv-SE') + '.csv'
  });
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  setMessage(boardMessage, orders.length + (orders.length === 1 ? ' reserva exportada.' : ' reservas exportadas.'));
});
