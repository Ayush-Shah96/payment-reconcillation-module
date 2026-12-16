'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/lib/toast';

/* Master Data > Customer Average Payment Days.
   Late = days after the due date the customer usually pays. Early = days before the due date, for customers who pay early.
   Upload an Excel, download what is on screen, or type and change rows by hand. */

const COLS = [
  { key: 'customerName', label: 'Customer', align: 'left' },
  { key: 'salesman', label: 'Salesman', align: 'left' },
  { key: 'averageDaysToPay', label: 'Avg delay days', hint: 'after the due date', align: 'right', dec: 1 },
  { key: 'averageEarlyDays', label: 'Avg early days', hint: 'before the due date', align: 'right', dec: 1 },
  { key: 'creditPeriod', label: 'Credit period', hint: 'days', align: 'right', dec: 0 },
  { key: 'daysFromInvoice', label: 'Days from invoice', hint: 'receipt − invoice date', align: 'right', dec: 0 },
  { key: 'earlyPct', label: 'Paid early', hint: '% of receipts', align: 'right', dec: 1 },
  { key: 'coveragePct', label: 'Coverage', hint: '% of receipts used', align: 'right', dec: 0 },
  { key: 'totalReceipts', label: 'Total receipts', hint: '₹', align: 'right', dec: 0, money: true },
];
const fmt = (v, c) => (v == null || v === '' ? '—' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: c.dec ?? 1 }));
const EMPTY = { customerName: '', salesman: '', averageDaysToPay: '', averageEarlyDays: '', creditPeriod: '', note: '' };
const inp = 'w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px] focus:border-[#1b4f99] focus:outline-none';

export default function AveragePaymentDays() {
  const { toast } = useToast();
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState({});
  const [mapping, setMapping] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState({ key: 'customerName', dir: 1 });
  const [editing, setEditing] = useState(null);
  const [limit, setLimit] = useState(300);
  const fileRef = useRef(null);

  const apply = (data) => { setRows(data.rows || []); setMeta(data.meta || {}); setMapping(data.mapping || {}); };
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/master-data/customer-average-payment-days', { cache: 'no-store' });
      if (!res.ok) throw new Error('Unable to load the payment-days list');
      apply(await res.json());
    } catch (e) { setError(e.message || 'Unable to load data'); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function call(url, options, working) {
    setBusy(working); setError(''); setMessage('');
    try {
      const res = await fetch(url, options);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'The change was not saved');
      apply(data);
      return data;
    } catch (e) { setError(e.message || 'The change was not saved'); return null; } finally { setBusy(''); }
  }
  async function upload(file) {
    if (!file) return;
    const fd = new FormData(); fd.append('file', file);
    const data = await call('/api/master-data/customer-average-payment-days', { method: 'POST', body: fd }, 'Reading the file… a large workbook can take a minute.');
    if (data) setMessage(`${data.message} ${Number(data.restampedInvoices || 0).toLocaleString('en-IN')} latest-upload invoice(s) restamped.`);
    if (fileRef.current) fileRef.current.value = '';
  }
  async function save() {
    const f = editing;
    const data = await call('/api/master-data/customer-average-payment-days/row', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...f, originalName: f.originalName || undefined }),
    }, 'Saving…');
    if (data) { setEditing(null); toast('Saved'); }
  }
  async function remove(r) {
    if (!window.confirm(`Remove "${r.customerName}" from the list? That customer will use the ${mapping.defaultDelayDays || 15}-day fallback.`)) return;
    const data = await call(`/api/master-data/customer-average-payment-days/row?name=${encodeURIComponent(r.customerName)}`, { method: 'DELETE' }, 'Removing…');
    if (data) toast('Removed');
  }

  const view = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out = rows.filter((r) => (!q || `${r.customerName} ${r.salesman || ''}`.toLowerCase().includes(q))
);
    const { key, dir } = sort;
    return out.sort((a, b) => {
      const x = a[key], y = b[key];
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * dir;
    });
  }, [rows, search, sort]);

  async function download() {
    const { exportToExcel } = await import('@/lib/excel');
    exportToExcel(view.map((r) => Object.fromEntries([
      ...COLS.map((c) => [c.label + (c.hint ? ` (${c.hint})` : ''), r[c.key] ?? '']),
      ['Source', r.source === 'manual' ? 'Edited by hand' : 'Uploaded'], ['Note', r.note || '']])),
    'Customer_Average_Payment_Days', 'Payment days');
  }
  async function template() {
    const XLSX = await import('xlsx');
    const ws = XLSX.utils.json_to_sheet([
      { Customer: 'ABC Pvt Ltd', Salesman: 'Umang', 'Avg delay days (after due date)': 12.5, 'Avg early days (before due date)': '', 'Credit period (days)': 30 },
      { Customer: 'XYZ Industries', Salesman: 'Keval', 'Avg delay days (after due date)': '', 'Avg early days (before due date)': 4, 'Credit period (days)': 60 }]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Payment days');
    XLSX.writeFile(wb, 'Customer_Average_Payment_Days_Template.xlsx');
  }
  const head = (c) => (sort.key === c.key ? (sort.dir > 0 ? ' ▲' : ' ▼') : '');
  return <div className="master-data-panel master-data-average flex flex-col gap-3 min-h-0 flex-1 bg-white border border-[#e0ddd4] rounded-xl p-4 overflow-hidden">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h3 className="text-[13px] font-semibold text-gray-900">Customer – Average Payment Days</h3>
        <p className="mt-1 max-w-3xl text-[11px] text-gray-500">Days after the due date a customer usually pays (delay), and days before it for customers who pay early. Delay days drive the forecast.</p></div>
      <div className="flex flex-wrap gap-2">
        <input ref={fileRef} type="file" accept=".xlsx,.xls,.xlsm,.csv" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
        <button onClick={() => fileRef.current?.click()} disabled={!!busy} className="px-3 py-2 rounded-lg bg-[#1b4f99] text-white text-[12px] disabled:opacity-50">Upload Excel / CSV</button>
        <button onClick={download} disabled={!view.length} className="px-3 py-2 rounded-lg border border-[#d5d9e2] text-[12px] disabled:opacity-50">⬇ Download Excel</button>
        <button onClick={() => setEditing({ ...EMPTY })} className="px-3 py-2 rounded-lg border border-[#d5d9e2] text-[12px]">+ Add customer</button>
        <button onClick={template} className="px-3 py-2 rounded-lg border border-[#d5d9e2] text-[12px]">Template</button>
        <button onClick={load} className="px-3 py-2 rounded-lg border border-[#d5d9e2] text-[12px]">Refresh</button>
      </div>
    </div>
    {busy && <p role="status" className="rounded bg-blue-50 p-2 text-[12px] text-blue-900">{busy}</p>}
    {error && <p role="alert" className="rounded bg-red-50 p-2 text-[12px] text-red-600">{error}</p>}
    {message && <p role="status" className="rounded border border-green-100 bg-green-50 p-2 text-[12px] text-green-800">{message}</p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customer or salesman…" className="w-72 rounded-lg border border-[#d5d9e2] px-3 py-1.5 text-[12px]" />
      <span className="text-[11px] text-gray-400">{view.length} of {rows.length} customers{meta.uploadedAt ? ` · updated ${new Date(meta.uploadedAt).toLocaleDateString('en-IN')}` : ''}</span>
    </div>
    <div className="master-data-table-wrap flex-1 overflow-auto rounded-lg border border-[#e0ddd4]">
      <table className="w-full min-w-[1000px] text-[12px]">
        <thead className="sticky top-0 z-10 bg-[#f7f6f2]"><tr>
          {COLS.map((c) => <th key={c.key} onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? -s.dir : 1 }))}
            className={`cursor-pointer select-none px-3 py-2 ${c.align === 'right' ? 'text-right' : 'text-left'}`}>
            {c.label}{head(c)}{c.hint && <span className="block text-[9.5px] font-normal text-gray-400">{c.hint}</span>}</th>)}
          <th className="px-3 py-2 text-left">Source</th><th className="px-3 py-2" />
        </tr></thead>
        <tbody className="divide-y divide-gray-100">
          {loading ? <tr><td colSpan={COLS.length + 2} className="py-8 text-center text-gray-400">Loading…</td></tr> :
            view.slice(0, limit).map((r, i) => <tr key={`${r.customerName}-${i}`} className="hover:bg-[#fafbfc]">
              {COLS.map((c) => <td key={c.key} className={`px-3 py-2 ${c.align === 'right' ? 'text-right tabular-nums' : ''}`}>
                {c.key === 'customerName' ? <>{r.customerName}{r.duplicate && <span className="ml-2 text-[10px] text-amber-700">Duplicate</span>}</> : c.align === 'right' ? fmt(r[c.key], c) : (r[c.key] || '—')}
              </td>)}
              <td className="px-3 py-2 text-[11px]">{r.source === 'manual' ? <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800" title={r.editedBy ? `by ${r.editedBy}` : ''}>Edited</span> : <span className="text-gray-400">Upload</span>}</td>
              <td className="whitespace-nowrap px-3 py-2 text-right">
                <button className="mr-2 text-[11.5px] font-semibold text-[#1b4f99]" onClick={() => setEditing({ ...EMPTY, ...r, originalName: r.customerName })}>Edit</button>
                <button className="text-[11.5px] text-red-600" onClick={() => remove(r)}>Remove</button>
              </td>
            </tr>)}
          {!loading && !view.length && <tr><td colSpan={COLS.length + 2} className="py-8 text-center text-gray-400">No records found.</td></tr>}
        </tbody>
      </table>
      {view.length > limit && <div className="p-3 text-center"><button className="rounded-lg border border-[#d5d9e2] px-3 py-1.5 text-[12px]" onClick={() => setLimit((n) => n + 500)}>Show more ({view.length - limit} left)</button></div>}
    </div>

    {editing && <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/35 p-4 sm:p-10" onMouseDown={(e) => { if (e.target === e.currentTarget) setEditing(null); }}>
      <div role="dialog" aria-label="Customer payment days" className="w-full max-w-xl rounded-2xl bg-white p-6 shadow-xl">
        <h3 className="mb-4 text-[15px] font-semibold text-gray-900">{editing.originalName ? 'Edit customer' : 'Add customer'}</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="sm:col-span-2 text-[11px] font-semibold text-gray-500">Customer name<input className={inp} value={editing.customerName} onChange={(e) => setEditing({ ...editing, customerName: e.target.value })} /></label>
          <label className="text-[11px] font-semibold text-gray-500">Average delay days <span className="font-normal">(after the due date)</span><input type="number" min="0" step="0.1" className={inp} value={editing.averageDaysToPay ?? ''} onChange={(e) => setEditing({ ...editing, averageDaysToPay: e.target.value })} /></label>
          <label className="text-[11px] font-semibold text-gray-500">Average early days <span className="font-normal">(before the due date)</span><input type="number" min="0" step="0.1" className={inp} value={editing.averageEarlyDays ?? ''} onChange={(e) => setEditing({ ...editing, averageEarlyDays: e.target.value })} /></label>
          <label className="text-[11px] font-semibold text-gray-500">Credit period (days)<input type="number" min="0" className={inp} value={editing.creditPeriod ?? ''} onChange={(e) => setEditing({ ...editing, creditPeriod: e.target.value })} /></label>
          <label className="text-[11px] font-semibold text-gray-500">Salesman<input className={inp} value={editing.salesman || ''} onChange={(e) => setEditing({ ...editing, salesman: e.target.value })} /></label>
          <label className="sm:col-span-2 text-[11px] font-semibold text-gray-500">Note (why it was changed)<input className={inp} value={editing.note || ''} onChange={(e) => setEditing({ ...editing, note: e.target.value })} /></label>
        </div>
        <p className="mt-3 text-[11px] text-gray-500">Give the delay days, the early days, or both. A row saved here is marked “Edited” and is kept when a new Excel is uploaded, unless the Excel has the same customer.</p>
        <div className="mt-4 flex justify-end gap-2">
          <button className="rounded-lg border border-[#d5d9e2] px-4 py-2 text-[12px]" onClick={() => setEditing(null)}>Cancel</button>
          <button className="rounded-lg bg-[#1b4f99] px-4 py-2 text-[12px] font-semibold text-white disabled:opacity-50" disabled={!!busy} onClick={save}>Save</button>
        </div>
      </div>
    </div>}
  </div>;
}
