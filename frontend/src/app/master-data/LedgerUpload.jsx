'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/app/shared/ColumnFilters';
import { IconButton, TH, Toolbar } from '@/app/shared/ui';
import { exportToExcel } from '@/lib/shared/excel';
import { useCanUploadAccounts } from '@/lib/shared/useCanUpload';

/* Master Data > Bank Statements > Ledgers. Accounts upload the ERP receipt book ("Item Wise Bank Statement Data"). Each voucher is paired with its
   bank credit; when Sales has mapped the credit to the invoices the voucher names, the receipt is marked Updated and leaves Approved Invoices. */
const STATES = { UPDATED: ['Updated', 'bg-green-50 text-green-700'], CHECK: ['Check', 'bg-amber-50 text-amber-800'], BOOKED: ['Booked', 'bg-blue-50 text-blue-700'],
  UNMATCHED: ['No credit yet', 'bg-gray-100 text-gray-600'], INTERNAL: ['Own transfer', 'bg-gray-50 text-gray-400'] };
const COLUMNS = [
  { key: 'date', label: 'Date', type: 'date', value: r => r.date },
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'voucherNo', label: 'Voucher', type: 'text', value: r => r.voucherNo },
  { key: 'party', label: 'Party', type: 'text', value: r => r.party },
  { key: 'chequeNo', label: 'Cheque / UTR', type: 'text', value: r => r.chequeNo },
  { key: 'amount', label: 'Amount', type: 'number', value: r => r.amount },
  { key: 'bills', label: 'Invoices', type: 'text', value: r => r.bills },
  { key: 'state', label: 'Status', type: 'text', value: r => (STATES[r.state] || [r.state])[0] },
  { key: 'note', label: 'Note', type: 'text', value: r => r.note },
];
const inr = v => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const PAGE = 300;

export default function LedgerUpload() {
  const canUpload = useCanUploadAccounts();
  const [data, setData] = useState({ entries: [], counts: {} });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/reconciliation/upload/ledger', { cache: 'no-store' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || 'Unable to load the ledger');
      setData(await res.json());
    } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function post(url, body, working) {
    setBusy(working); setError('');
    try {
      const res = await fetch(url, { method: 'POST', body });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof out.detail === 'string' ? out.detail : 'The ledger was not saved');
      setData({ entries: out.entries, counts: out.counts });
      return out;
    } catch (e) { setError(e.message); return null; } finally { setBusy(''); }
  }
  async function upload(list) {
    if (!list?.length) return;
    const fd = new FormData();
    [...list].forEach(f => fd.append('files', f));
    const out = await post('/api/reconciliation/upload/ledger', fd, 'Reading the ledger…');
    if (out) setNotice({ ...out.result, read: out.read, fresh: out.new, same: out.alreadyThere, within: out.repeatedInFile || 0, payments: out.paymentsIgnored,
      dupes: (out.files || []).flatMap((f) => f.duplicates || []).slice(0, 12) });
    if (fileRef.current) fileRef.current.value = '';
  }
  async function rematch() {
    const out = await post('/api/reconciliation/upload/ledger/rematch', undefined, 'Pairing again…');
    if (out) setNotice({ ...out.result, read: null });
  }

  const table = useColumnTable(data.entries, COLUMNS, { sort: { key: 'date', dir: 'desc' } });
  const view = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? table.rows.filter(r => `${r.party} ${r.voucherNo} ${r.chequeNo} ${r.bills} ${r.customer}`.toLowerCase().includes(q)) : table.rows;
  }, [table.rows, search]);
  useEffect(() => setLimit(PAGE), [search, table.filters, table.sort]);
  const c = data.counts || {};

  return <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#e0ddd4] bg-white">
    <Toolbar search={search} onSearch={setSearch} placeholder="Search party, voucher, UTR, invoice"
      count={`${view.length.toLocaleString('en-IN')} of ${(c.total || 0).toLocaleString('en-IN')} vouchers`}>
      {canUpload && <input ref={fileRef} type="file" multiple accept=".xlsx,.xls,.xlsm,.csv" className="hidden" onChange={e => upload(e.target.files)} />}
      {canUpload && <IconButton icon="upload" label="Upload ledger (Item Wise Bank Statement Data)" onClick={() => fileRef.current?.click()} disabled={!!busy} />}
      <IconButton icon="refresh" label="Pair again with bank credits" onClick={rematch} disabled={!!busy} />
      <IconButton icon="download" label="Download Excel" disabled={!view.length} onClick={() => exportToExcel(view.map(r => ({ Date: r.date, Bank: r.bank, Voucher: r.voucherNo, Party: r.party,
        'Cheque / UTR': r.chequeNo, Amount: r.amount, Invoices: r.bills, Status: (STATES[r.state] || [r.state])[0], Note: r.note, 'Bank credit of': r.customer })), 'Ledger_Vouchers', 'Ledger')} />
    </Toolbar>
    <div className="flex flex-wrap gap-2 border-b border-[#e0ddd4] bg-[#fafaf8] px-3 py-2 text-[11.5px]">
      {Object.entries(STATES).map(([k, [label, cls]]) => <span key={k} className={`rounded-full px-2.5 py-1 font-semibold ${cls}`}>{label}: {(c[k.toLowerCase()] || 0).toLocaleString('en-IN')}</span>)}
      {c.lastUpload && <span className="ml-auto self-center text-gray-400">Last upload {new Date(c.lastUpload).toLocaleString('en-IN')}</span>}
    </div>
    {busy && <p role="status" className="bg-blue-50 px-3 py-1.5 text-[12px] text-blue-900">{busy}</p>}
    {error && <p role="alert" className="bg-red-50 px-3 py-1.5 text-[12px] text-red-600">{error}</p>}
    {notice && <div role="status" className="flex justify-between gap-2 border-b border-green-100 bg-green-50 px-3 py-1.5 text-[12px] text-green-800">
      <span>{notice.read != null ? `${notice.read.toLocaleString('en-IN')} vouchers read: ${notice.fresh} new, ${notice.same + notice.within} duplicates ignored (${notice.same} uploaded before, ${notice.within} repeated in the file). ` : ''}{notice.dupes?.length ? `Duplicate vouchers: ${notice.dupes.join(', ')}${notice.same + notice.within > notice.dupes.length ? '…' : ''}. ` : ''}
        {notice.paired} paired with bank credits now · {notice.UPDATED} receipts marked Updated · {notice.CHECK} to check · {notice.BOOKED} waiting for Sales.</span>
      <button onClick={() => setNotice(null)} aria-label="Dismiss">✕</button></div>}
    <ActiveFilters table={table} />
    <div className="flex-1 overflow-auto">
      <table className="w-full min-w-[1100px] text-[12px]">
        <thead className="sticky top-0 z-10 bg-[#f0efe9]"><tr>{COLUMNS.map(col => <ColumnHeader key={col.key} table={table} column={col.key} className={TH} />)}</tr></thead>
        <tbody className="divide-y divide-gray-100">
          {loading ? <tr><td colSpan={COLUMNS.length} className="py-8 text-center text-gray-400">Loading…</td></tr> : view.slice(0, limit).map(r => {
            const [label, cls] = STATES[r.state] || [r.state, ''];
            return <tr key={r.id} className="hover:bg-[#fafbfc]">
              <td className="whitespace-nowrap px-3 py-1.5">{r.date}</td><td className="px-3 py-1.5">{r.bank}</td><td className="px-3 py-1.5 font-semibold">{r.voucherNo}</td>
              <td className="px-3 py-1.5">{r.party}</td><td className="px-3 py-1.5">{r.chequeNo}</td><td className="whitespace-nowrap px-3 py-1.5 text-right">₹{inr(r.amount)}</td>
              <td className="px-3 py-1.5">{r.bills || <span className="text-gray-300">—</span>}</td>
              <td className="px-3 py-1.5"><span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${cls}`}>{label}</span></td>
              <td className="max-w-[320px] px-3 py-1.5 text-gray-500">{r.note}</td></tr>;
          })}
          {!loading && !view.length && <tr><td colSpan={COLUMNS.length} className="py-8 text-center text-gray-400">{c.total ? 'Nothing matches the filters.' : 'No ledger uploaded yet. Upload the ERP report “Item Wise Bank Statement Data”.'}</td></tr>}
        </tbody>
      </table>
      {view.length > limit && <div className="p-3 text-center"><button className="rounded-lg border border-[#d5d9e2] px-3 py-1.5 text-[12px]" onClick={() => setLimit(n => n + 500)}>Show more ({(view.length - limit).toLocaleString('en-IN')} left)</button></div>}
    </div>
  </div>;
}
