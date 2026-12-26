import { money, saleValue } from '@/lib/shared/money';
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
  return saleValue(value);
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

/* Densities (kg per litre): the salesman types rates and freight per KG, the Tabular format shows them per LITRE. */
export const DENSITIES = [
  { name: 'Methanol', value: 0.785, match: /methanol|methyl\s*alcohol/i },
  { name: 'Acetone', value: 0.78, match: /acetone/i },
  { name: 'IPA', value: 0.79, match: /\bipa\b|isopropyl|iso\s*propyl/i },
  { name: 'Toluene', value: 0.867, match: /toluene/i },
  { name: 'NBA', value: 0.81, match: /\bnba\b|n[-\s]*butyl\s*alcohol|n[-\s]*butanol/i },
];
export const densityFor = (product) => DENSITIES.find((d) => d.match.test(String(product || '')))?.value ?? null;

export function payFrom(text) {
  const v = String(text || '').trim();
  if (!v) return '';
  if (/^a$/i.test(v)) return 'Advance';
  if (/^l$/i.test(v)) return 'LC';
  if (/^\d+$/.test(v)) return `${v} days`;
  const pd = v.match(/^pdc\s*[-–]?\s*(\d{1,3})?$/i);             // PDC-30 -> PDC (Post Dated Cheque) - 30 days
  if (pd) return pd[1] ? `PDC (Post Dated Cheque) - ${pd[1]} days` : 'PDC (Post Dated Cheque)';
  const al = v.match(/^([al])\s*[-–]\s*(\d{1,3})$/i);            // A-30 -> Advance - 30 days, L-90 -> LC - 90 days
  if (al) return `${al[1].toUpperCase() === 'A' ? 'Advance' : 'LC'} - ${al[2]} days`;
  const c = v.match(/^c\s*[-–]?\s*(\d{1,3})?$/i);            // C-30 -> Credit - 30 days (loan type)
  if (c) return c[1] ? `Credit - ${c[1]} days` : 'Credit';
  const h = v.match(/^(h|bd)\s*[-–]?\s*(\d{1,3})?$/i);       // H-60 -> Hundi - 60 days, BD-90 -> Bill Discount - 90 days
  if (h) { const word = h[1].toLowerCase() === 'h' ? 'Hundi' : 'Bill Discount'; return h[2] ? `${word} - ${h[2]} days` : word; }
  const i = v.match(/^immediate\s*[-–]\s*(\d{1,3})$/i);       // Immediate-3 -> Immediate - 3 days
  if (i) return `Immediate - ${i[1]} days`;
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

/* Whole rupees in Indian grouping; a dash when there is no figure. */
export function rupees(v) {
  return money(v);
}

/* The customer's credit terms from Master Data, written the way the payment buttons read them: "90 Days" -> C-90, "90 Days PDC" -> PDC-90. */
export function payFromTerms(terms) {
  const t = String(terms || '').trim();
  if (!t) return '';
  if (/^adv(ance)?$/i.test(t)) return 'A';
  const lc = t.match(/^l\.?\s?c\.?\s*(\d{1,3})\s*days?$/i);
  if (lc) return `L-${lc[1]}`;
  const d = t.match(/^(\d{1,3})\s*days?\s*(pdc)?$/i);
  return d ? `${d[2] ? 'PDC' : 'C'}-${d[1]}` : t;
}
export const creditDays = (customer) => (String(customer?.master_terms || customer?.payment_terms || '').match(/(\d{1,3})\s*days?/i)?.[1]
  || String(customer?.master_terms || customer?.payment_terms || '').match(/^c\s*-?\s*(\d{1,3})$/i)?.[1] || '');

/* The chemicals offered or sold to a customer on one day, one entry each (worked out on the server). */
export function offeredItems(entry) {
  return entry?.offered_items || entry?.quote?.items || [];
}
