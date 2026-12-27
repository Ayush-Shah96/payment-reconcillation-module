'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useEffectiveSession } from '@/lib/shared/effective-session';
import { formatRoleAmount } from '@/lib/shared/format';
import { Icon, SearchBox } from '@/app/shared/ui';
import { dateLabel, money, responseError } from '@/lib/shared/format';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/app/shared/ColumnFilters';

/** Payments > Payment Collection (administrators only). View and download: nothing here can be uploaded or edited. */
const PAGE = 300;
const isCheque = (row) => !!row.isCheque || row.type === 'CHEQUE';
const TYPES = { REGULAR: 'bg-slate-100 text-slate-700', DISCOUNTING: 'bg-violet-50 text-violet-700', CHEQUE: 'bg-amber-50 text-amber-800', ADVANCE: 'bg-sky-50 text-sky-700' };
const field = 'h-9 rounded-lg border border-[#d5d9e2] bg-white px-2.5 text-[12.5px] focus:border-[#1b4f99] focus:outline-none';
const th = 'border-b border-[#e0e4ec] bg-[#f6f8fb] px-3 py-2.5 text-left text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-500 whitespace-nowrap';
const td = 'border-b border-[#eef0f4] px-3 py-1.5';
const COLUMNS = [
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'date', label: 'Date', type: 'date', value: r => r.date },
  { key: 'particulars', label: 'Particulars', type: 'text', value: r => r.particulars },
  { key: 'utr', label: 'UTR', type: 'text', value: r => r.utr || 'No UTR', search: r => r.particulars },
  { key: 'amount', label: 'Amount', type: 'number', value: r => r.amount },
  { key: 'inCr', label: 'In Cr', type: 'number', value: r => r.amount / 1e7 },
  { key: 'month', label: 'Month', type: 'text', value: r => r.month },
  { key: 'weekly', label: 'Weekly', type: 'text', value: r => r.weekly },
  { key: 'type', label: 'Type', type: 'text', value: r => isCheque(r) ? 'CHEQUE' : r.type },
  { key: 'customer', label: 'Customer', type: 'text', value: r => r.customer || 'Not matched' },
];

async function saveFile(url, fallbackName) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw await responseError(res, 'Download failed');
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || fallbackName;
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function DownloadButton({ url, name, onError, label = 'Download Excel', disabled }) {
  const [busy, setBusy] = useState(false);
  return <button type="button" disabled={busy || disabled} onClick={async () => {
    setBusy(true); onError('');
    try { await saveFile(url, name); } catch (e) { onError(e.message); } finally { setBusy(false); }
  }} className="flex h-9 items-center gap-2 rounded-lg bg-[#18181b] px-4 text-[12.5px] font-medium text-white hover:bg-[#2d2c28] disabled:opacity-50">
    <Icon name="download" className="h-3.5 w-3.5 text-green-400" />{busy ? 'Preparing…' : label}
  </button>;
}

function InvoicesPopup({ customer, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(`/api/payment-collection/invoices?customerId=${encodeURIComponent(customer.id)}`, { cache: 'no-store' })
      .then(async (res) => { if (!res.ok) throw await responseError(res, 'Could not load the invoices'); setRows((await res.json()).invoices); })
      .catch((e) => setError(e.message));
    const esc = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [customer.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = (status) => (rows || []).filter((r) => r.status === status).reduce((s, r) => s + r.outstanding, 0);
  const all = (rows || []).reduce((s, r) => s + r.outstanding, 0);
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div role="dialog" aria-label={`Open invoices of ${customer.name}`} className="flex max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
      <div className="flex items-start justify-between gap-3 border-b border-[#e0e4ec] px-5 py-3">
        <div>
          <h3 className="text-[15px] font-semibold text-gray-900">{customer.name}</h3>
          <p className="text-[11.5px] text-gray-500">Open invoices as of the latest outstanding upload</p>
        </div>
        <div className="flex items-center gap-2">
          <DownloadButton url={`/api/payment-collection/download?customerId=${encodeURIComponent(customer.id)}`} name="Open_Invoices.xlsx" onError={setError} disabled={!rows?.length} />
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-lg text-gray-500 hover:bg-[#eef1f6]"><Icon name="close" /></button>
        </div>
      </div>
      {error && <p role="alert" className="bg-red-50 px-5 py-2 text-[12px] text-red-700">{error}</p>}
      <div className="grid grid-cols-3 gap-2 px-5 py-3">
        {[['Due', total('Due'), 'text-red-600'], ['Not due', total('Not due'), 'text-green-700'], ['Total outstanding', all, 'text-gray-900']].map(([label, value, tone]) => (
          <div key={label} className="rounded-xl border border-[#e0e4ec] px-3 py-2">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">{label}</p>
            <p className={`text-[15px] font-semibold tabular-nums ${tone}`}>₹{money(value)}</p>
          </div>))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-[#e0e4ec]">
        <table className="w-full min-w-[700px] text-[12px]">
          <thead className="sticky top-0"><tr>{['Invoice', 'Invoice date', 'Due date', 'Invoice amt', 'Outstanding', 'Due days', 'Status'].map((h, i) => <th key={h} className={`${th} ${i > 2 && i < 6 ? '!text-right' : ''}`}>{h}</th>)}</tr></thead>
          <tbody>
            {!rows && !error && <tr><td colSpan={7} className="py-8 text-center text-gray-400">Loading…</td></tr>}
            {rows && !rows.length && <tr><td colSpan={7} className="py-8 text-center text-gray-400">No open invoices.</td></tr>}
            {rows?.map((r) => <tr key={r.number}>
              <td className={`${td} font-medium text-gray-900`}>{r.number}</td>
              <td className={td}>{dateLabel(r.invoiceDate)}</td>
              <td className={td}>{dateLabel(r.dueDate)}</td>
              <td className={`${td} text-right tabular-nums`}>{money(r.amount)}</td>
              <td className={`${td} text-right font-semibold tabular-nums`}>{money(r.outstanding)}</td>
              <td className={`${td} text-right tabular-nums ${r.days >= 0 ? 'text-red-600' : 'text-green-700'}`}>{r.days ?? '—'}</td>
              <td className={td}><span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${r.status === 'Due' ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>{r.status}</span></td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </div>
  </div>;
}

export default function PaymentCollection() {
  const { data: session } = useSession();
  const { effectiveUser, isImpersonating } = useEffectiveSession();
  const me = (isImpersonating ? effectiveUser : session?.user) || {};
  const [data, setData] = useState(null);
  const [range, setRange] = useState({ start: '', end: '' });       // empty: the latest month, which moves on by itself
  const [bank, setBank] = useState('');
  const [type, setType] = useState('');
  const [company, setCompany] = useState('');
  const [utr, setUtr] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [error, setError] = useState('');
  const [popup, setPopup] = useState(null);

  const asked = useRef(0);                                          // an older, slower answer must not replace a newer one
  const load = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const res = await fetch(`/api/payment-collection?${new URLSearchParams(range)}`, { cache: 'no-store' });
      if (!res.ok) throw await responseError(res, 'Could not load the collections');
      const answer = await res.json();
      if (mine === asked.current) { setData(answer); setError(''); }
    } catch (e) { if (mine === asked.current) setError(e.message); }
  }, [range]);
  // Shows a new upload without reloading the page: every minute, and when you come back to the window.
  useEffect(() => {
    load();
    const timer = setInterval(load, 60000);
    window.addEventListener('focus', load);
    return () => { clearInterval(timer); window.removeEventListener('focus', load); };
  }, [load]);
  const all = data?.rows || [];
  // `base` feeds the cards, so picking one card does not zero the others.
  const base = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (data?.rows || []).filter((r) => (!bank || r.bank === bank)
      && (!company || (r.customer || 'Not matched') === company)
      && (!utr || (r.utr || 'No UTR') === utr)
      && (!needle || `${r.customer || 'not matched'} ${r.particulars} ${r.utr}`.toLowerCase().includes(needle)));
  }, [data, bank, company, utr, search]);
  const rows = useMemo(() => (!type ? base : base.filter((r) => (type === 'UNMATCHED' ? !r.customerId : type === 'CHEQUE' ? isCheque(r) : r.type === type))), [base, type]);
  const table = useColumnTable(rows, COLUMNS);
  const shownRows = table.rows;
  useEffect(() => { setLimit(PAGE); }, [range, bank, type, company, utr, search, table.filters, table.sort]);
  const sum = (list) => list.reduce((s, r) => s + r.amount, 0);
  const cards = [
    ['Total collected', sum(base), `${base.length.toLocaleString('en-IN')} receipts`, ''],
    ['Regular', sum(base.filter((r) => r.type === 'REGULAR')), 'bank transfers', 'REGULAR'],
    ['Cheque', sum(base.filter(isCheque)), 'cheque deposits', 'CHEQUE'],
    ['Discounting', sum(base.filter((r) => r.type === 'DISCOUNTING')), 'discounting receipts', 'DISCOUNTING'],
    ['Customer not matched', sum(base.filter((r) => !r.customerId)), `${base.filter((r) => !r.customerId).length} receipts`, 'UNMATCHED'],
  ];
  const options = (key) => [...new Set(all.map((r) => r[key]).filter(Boolean))].sort();
  const companies = [...new Set(all.map((r) => r.customer || 'Not matched'))].sort((a, b) => a.localeCompare(b));
  const utrs = [...new Set(all.map((r) => r.utr || 'No UTR'))].sort((a, b) => a.localeCompare(b));
  const params = new URLSearchParams({ start: data?.start || '', end: data?.end || '', bank, type, company, utr, q: search.trim() });
  const uploaded = data?.lastUploaded ? new Date(data.lastUploaded).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;

  return <div className="flex h-full min-h-0 flex-col gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1.5 text-[12px] text-gray-500">From<input type="date" className={field} value={range.start || data?.start || ''} onChange={(e) => setRange({ start: e.target.value, end: range.end || data?.end || '' })} /></label>
      <label className="flex items-center gap-1.5 text-[12px] text-gray-500">To<input type="date" className={field} value={range.end || data?.end || ''} onChange={(e) => setRange({ start: range.start || data?.start || '', end: e.target.value })} /></label>
      <select aria-label="Bank" className={field} value={bank} onChange={(e) => setBank(e.target.value)}><option value="">All banks</option>{options('bank').map((b) => <option key={b}>{b}</option>)}</select>
      <select aria-label="Type" className={field} value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{options('type').map((t) => <option key={t}>{t}</option>)}<option value="UNMATCHED">Customer not matched</option></select>
      <select aria-label="Company" className={field} value={company} onChange={(e) => setCompany(e.target.value)}><option value="">All companies</option>{companies.map((name) => <option key={name} value={name}>{name}</option>)}</select>
      <select aria-label="UTR" className={`${field} max-w-[220px]`} value={utr} onChange={(e) => setUtr(e.target.value)}><option value="">All UTRs</option>{utrs.map((ref) => <option key={ref} value={ref}>{ref}</option>)}</select>
      <SearchBox value={search} onChange={setSearch} placeholder="Search customer, UTR or narration" />
      <div className="flex-1" />
      {uploaded && <span className="text-[11.5px] text-gray-400">Latest entry {dateLabel(data.lastDate)} · uploaded {uploaded}</span>}
      <DownloadButton url={`/api/payment-collection/download?${params}`} name="Payment_Collection.xlsx" onError={setError} disabled={!shownRows.length} />
    </div>
    {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-[12px] text-red-700">{error}</p>}
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
      {cards.map(([label, value, sub, key]) => <button type="button" key={label} aria-pressed={type === key} onClick={() => setType(type === key ? '' : key)} className={`rounded-xl border px-3 py-2 text-left transition-colors hover:border-[#1b4f99] ${type === key ? 'border-[#1b4f99] bg-[#f4f7ff] ring-1 ring-[#1b4f99]' : 'border-[#e0e4ec] bg-white'}`}>
        <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">{label}</p>
        <p className="text-[16px] font-semibold tabular-nums text-gray-900" title={`₹${money(value)}`}>{formatRoleAmount(value, me.role)}</p>
        <p className="text-[10.5px] text-gray-400">{sub}</p>
      </button>)}
    </div>
    <ActiveFilters table={table} />
    <div className="min-h-[240px] flex-1 overflow-auto rounded-xl border border-[#e0e4ec] bg-white">
      <table className="w-full min-w-[1100px] text-[12px]">
        <thead className="sticky top-0 z-10"><tr>{COLUMNS.map((c) => <ColumnHeader key={c.key} table={table} column={c.key} className={th} />)}</tr></thead>
        <tbody>
          {!data && !error && <tr><td colSpan={10} className="py-10 text-center text-gray-400">Loading…</td></tr>}
          {data && !shownRows.length && <tr><td colSpan={10} className="py-10 text-center text-gray-400">{all.length ? 'Nothing matches these filters.' : 'No collections for these dates. They appear here once the accounts team uploads the bank statements.'}</td></tr>}
          {shownRows.slice(0, limit).map((r) => <tr key={r.id} className="hover:bg-[#f8faff]">
            <td className={`${td} whitespace-nowrap font-medium`}>{r.bank}</td>
            <td className={`${td} whitespace-nowrap`}>{dateLabel(r.date)}</td>
            <td className={`${td} max-w-[280px] truncate text-gray-500`} title={r.particulars}>{r.particulars}</td>
            <td className={`${td} max-w-[150px] truncate text-gray-500`} title={r.utr}>{r.utr || '—'}</td>
            <td className={`${td} whitespace-nowrap text-right font-semibold tabular-nums`}>{formatRoleAmount(r.amount, me.role)}</td>
            <td className={`${td} text-right tabular-nums text-gray-500`}>{(r.amount / 1e7).toFixed(2)}</td>
            <td className={`${td} whitespace-nowrap`}>{r.month}</td>
            <td className={`${td} whitespace-nowrap`}>{r.weekly}</td>
            <td className={td}><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${TYPES[r.type] || TYPES.REGULAR}`}>{r.type}</span>{isCheque(r) && r.type !== 'CHEQUE' && <span className="ml-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">CHEQUE</span>}</td>
            <td className={`${td} min-w-[220px]`}>{r.customerId
              ? <button type="button" onClick={() => setPopup({ id: r.customerId, name: r.customer })} title="View open invoices" className="text-left font-medium text-[#1b4f99] hover:underline">{r.customer}</button>
              : <span className="text-gray-400">{r.customer || 'Not matched'}</span>}</td>
          </tr>)}
        </tbody>
      </table>
      {shownRows.length > limit && <div className="p-3 text-center"><button type="button" className="rounded-lg border border-[#d5d9e2] px-3 py-1.5 text-[12px]" onClick={() => setLimit((n) => n + PAGE)}>Show more ({(shownRows.length - limit).toLocaleString('en-IN')} left)</button></div>}
    </div>
    {popup && <InvoicesPopup customer={popup} onClose={() => setPopup(null)} />}
  </div>;
}
