// Utilidades de fechas, formato y HTML seguro.
// Las fechas se guardan como texto local "AAAA-MM-DD" para evitar errores de zona horaria.

export const pad = (n) => String(n).padStart(2, '0');

export function toISODate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseDate(s) {
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export const today = () => toISODate(new Date());

export function addDays(iso, n) {
  const d = parseDate(iso);
  d.setDate(d.getDate() + n);
  return toISODate(d);
}

export function diffDays(a, b) { // b - a en días
  return Math.round((parseDate(b) - parseDate(a)) / 86400000);
}

const LOCALE = 'es-AR';
const fmtLong = new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' });
const fmtLongYear = new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtShort = new Intl.DateTimeFormat(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
const fmtMonth = new Intl.DateTimeFormat(LOCALE, { month: 'long', year: 'numeric' });

export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const longDate = (iso) => cap(fmtLong.format(parseDate(iso)));
export const longDateYear = (iso) => cap(fmtLongYear.format(parseDate(iso)));
export const monthTitle = (y, m) => cap(fmtMonth.format(new Date(y, m, 1)));

// "Hoy", "Mañana", "Ayer", "lun 21 dic"...
export function relDate(iso) {
  if (!iso) return 'Sin fecha';
  const d = diffDays(today(), iso);
  if (d === 0) return 'Hoy';
  if (d === 1) return 'Mañana';
  if (d === -1) return 'Ayer';
  if (d < -1 && d > -7) return `Hace ${-d} días`;
  const s = fmtShort.format(parseDate(iso)).replace(/\./g, '');
  const y = parseDate(iso).getFullYear();
  return y !== new Date().getFullYear() ? `${s} ${y}` : s;
}

const money = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'ARS', minimumFractionDigits: 0, maximumFractionDigits: 2 });
export const fmtMoney = (n) => money.format(Number(n) || 0);

// Convierte "12.500,50" o "12500.5" en número
export function parseMoney(v) {
  if (typeof v === 'number') return v;
  if (!v) return 0;
  let s = String(v).replace(/[^\d,.-]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if ((s.match(/\./g) || []).length > 1 || /\.\d{3}$/.test(s)) s = s.replace(/\./g, '');
  const n = parseFloat(s);
  return isNaN(n) ? 0 : Math.round(n * 100) / 100;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function normalize(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Teléfono -> enlace de WhatsApp (asume Argentina si no tiene código de país)
export function waLink(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = '549' + d.slice(1).replace(/^(\d{2,4})15/, '$1');
  else if (!d.startsWith('54') && d.length <= 11) d = '549' + d.replace(/^(\d{2,4})15/, '$1');
  return `https://wa.me/${d}`;
}
