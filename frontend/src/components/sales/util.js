/* Formatting and naming rules for the Sales screens. Business rules live on the server; these only display. */

export const PLACES = ['Kandla', 'Hazira', 'Mumbai', 'JNPT', 'Local'];

const SHORT_STOP = new Set(['pvt', 'private', 'ltd', 'limited', 'p', 'i', 'india', 'co', 'corporation',
  'corpn', 'site', 'division', 'industries', 'industry', 'the', 'and']);

/** "Offered today" short name: first and last real word, without company suffixes. */
export function shortName(name) {
  const words = String(name || '')
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/[.,]/g, ''))
    .filter((w) => w && !SHORT_STOP.has(w.toLowerCase()));
  if (!words.length) return name || '';
  return words.length > 1 ? `${words[0]} ${words[words.length - 1]}` : words[0];
}

export function fmtDate(value) {
  if (!value) return '—';
  const d = typeof value === 'string' && value.length === 10 ? new Date(`${value}T00:00:00`) : new Date(value);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function shortDate(value) {
  if (!value) return '—';
  const d = typeof value === 'string' && value.length === 10 ? new Date(`${value}T00:00:00`) : new Date(value);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

export function daysAgoText(days) {
  if (days === null || days === undefined) return 'Never';
  if (days === 0) return 'Today';
  return `${days}`;
}

export function crore(value) {
  return `₹ ${Number(value || 0).toFixed(2)} Cr`;
}

export function time12(hm) {
  const [h, m] = String(hm).split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export function longDate(iso) {
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Validity wording used in the email. mode 'hours' or 'time'. */
export function validityText(v, todayIso) {
  if (v.mode === 'time') {
    return v.time ? `till ${time12(v.time)} today, ${longDate(todayIso)}` : '[validity]';
  }
  const h = Number(v.hours);
  return h > 0 ? `${h} hour${h === 1 ? '' : 's'} from the time of this email` : '[validity]';
}

export function timeHasPassed(v) {
  if (v.mode !== 'time' || !v.time) return false;
  const n = new Date();
  const now = `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}`;
  return v.time <= now;
}

/** Value of a sold line in ₹ crore: MT × 1,000 × ₹/kg ÷ 1,00,00,000. */
export function lineValue(qty, rate) {
  if (qty === null || qty === undefined || rate === null || rate === undefined || qty === '' || rate === '') return 0;
  return (Number(qty) * 1000 * Number(rate)) / 1e7;
}

export function payFrom(text) {
  const v = String(text || '').trim();
  if (!v) return '';
  if (/^a$/i.test(v)) return 'Advance';
  if (/^l$/i.test(v)) return 'LC';
  if (/^\d+$/.test(v)) return `${v} days`;
  return v;
}

export function freightFrom(text) {
  const v = String(text || '').trim();
  if (!v) return '';
  if (/^e$/i.test(v)) return 'Ex';
  if (/^\d[\d,]*(\.\d+)?$/.test(v)) return `₹${Number(v.replace(/,/g, '')).toLocaleString('en-IN')}`;
  return v;
}

export function isPhone() {
  if (typeof window === 'undefined') return false;
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || window.innerWidth < 640;
}

export function todayIsoLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
