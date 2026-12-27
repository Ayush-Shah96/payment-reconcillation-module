/* How amounts are shown on Collections and Offers: the Super Admin reads them in lakhs, everyone else in exact rupees.
   Only the screen changes: stored values, what is typed, e-mails to customers and Excel files stay exact. */
export function inLakhs() {
  try {
    return /^SUPER_?ADMIN$/.test(String(JSON.parse(localStorage.getItem('collections_user') || '{}').role || '').toUpperCase());
  } catch { return false; }
}

const exact = (n) => Math.round(n).toLocaleString('en-IN');
const lakhs = (n) => `${(n / 1e5).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} L`;

/** An amount in rupees, without the ₹ sign (table cells and KPI cards). */
export function amount(value) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '0';
  return inLakhs() ? lakhs(n) : exact(n);
}

/** Main Collections dashboard amount: Crores for SUPERADMIN only; exact rupees for everyone else.
 * Keep amount()/money() unchanged for detail dialogs, exports and customer-facing messages. */
export function dashboardAmount(value) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '0';
  if (inLakhs()) return `${(n / 1e7).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Cr`;
  return exact(n);
}

/** The same with the ₹ sign; a dash when there is no figure. */
export function money(value) {
  if (value === null || value === undefined || value === '') return '—';
  return `₹${amount(value)}`;
}

/* Sale values are worked out in crore. These give them in the viewer's own unit. */
export const fromCrore = (cr) => (inLakhs() ? Number(cr || 0) * 100 : Number(cr || 0) * 1e7);
export const saleUnit = () => (inLakhs() ? '₹ L' : '₹');
export const saleNumber = (cr) => fromCrore(cr).toLocaleString('en-IN', inLakhs() ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 });
export const saleValue = (cr) => money(Number(cr || 0) * 1e7);
