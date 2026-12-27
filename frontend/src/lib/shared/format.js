export function inr(value) {
  const n = Number(value || 0), abs = Math.abs(n);
  if (abs >= 10000000) return `₹${(n / 10000000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`;
  if (abs >= 100000) return `₹${(n / 100000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} L`;
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}
export function money(value) {
  return Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function dateLabel(value) {
  if (!value) return '—';
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
export async function responseError(response, fallback) {
  const payload = await response.json().catch(() => ({}));
  return new Error(payload.detail || payload.message || `${fallback} (${response.status})`);
}
export const METHOD_LABELS = { BEST: 'Best Case', FIFO: 'FIFO', MANUAL: 'Manual' };
export const methodText = row => (row.matchMethod ? `${METHOD_LABELS[row.matchMethod] || row.matchMethod}${row.matchEdited ? ' · changed by hand' : ''}` : '');

// Compact main-screen amounts for SUPERADMIN only. Detail views continue using money()/inr().
export function formatRoleAmount(value, role) {
  const n = Number(value || 0);
  if (['SUPER_ADMIN', 'SUPERADMIN'].includes(String(role || '').toUpperCase()))
    return `₹${(n / 10000000).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Cr`;
  return `₹${money(n)}`;
}
