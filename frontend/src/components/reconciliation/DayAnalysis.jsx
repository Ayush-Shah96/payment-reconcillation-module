'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { exportToExcel } from '@/lib/excel';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/components/table/ColumnFilters';
import { dateLabel, money, responseError } from '@/components/reconciliation/format';
import DayCharts, { COLORS } from '@/components/reconciliation/DayCharts';

const COLUMNS = [
  { key: 'customer', label: 'Customer', type: 'text', value: (c) => c.customer },
  { key: 'amount', label: 'Received', type: 'number', value: (c) => c.amount },
  { key: 'applied', label: 'Knocked off', type: 'number', value: (c) => c.applied },
  { key: 'unapplied', label: 'Not yet applied', type: 'number', value: (c) => c.unapplied },
  { key: 'invoices', label: 'Invoices', type: 'text', value: (c) => (c.invoiceNumbers.length ? c.invoiceNumbers : ''), search: (c) => c.invoiceNumbers.join(' ') },
  { key: 'banks', label: 'Bank', type: 'text', value: (c) => c.banks },
  { key: 'salesman', label: 'Salesman', type: 'text', value: (c) => c.salesman },
];
const rupees = (v) => (v === null || v === undefined ? '—' : `₹${money(v)}`);
const late = (d) => (d === null || d === undefined ? '' : d > 0 ? `${d} days late` : d < 0 ? `${-d} days early` : 'on due date');
const TONE = { Updated: 'bg-green-50 text-green-800', 'Marked by salesman': 'bg-blue-50 text-blue-800', 'Invoices found': 'bg-blue-50 text-blue-800', Rejected: 'bg-red-50 text-red-700', Pending: 'bg-amber-50 text-amber-800' };

const BANK_TINTS = ['bg-blue-50 text-blue-800', 'bg-emerald-50 text-emerald-800', 'bg-violet-50 text-violet-800', 'bg-rose-50 text-rose-800', 'bg-amber-50 text-amber-800', 'bg-cyan-50 text-cyan-800'];

/** Reconciliation > Daily Analysis: one statement day - bank by bank, customer by customer, and the invoices knocked off. */
export default function DayAnalysis() {
  const [date, setDate] = useState('');               // '' = the latest statement day
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState({});

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await apiFetch(`/api/reconciliation/day-analysis${date ? `?date=${date}` : ''}`, { cache: 'no-store' });
      if (!response.ok) throw await responseError(response, 'Could not load the day');
      setData(await response.json()); setOpen({});
    } catch (err) { setError(err?.message || 'Could not load the day.'); }
    finally { setLoading(false); }
  }, [date]);
  useEffect(() => { load(); }, [load]);

  const customers = useMemo(() => data?.customers || [], [data]);
  const table = useColumnTable(customers, COLUMNS, { sort: { key: 'amount', dir: 'desc' } });
  const t = data?.totals || {};
  const dates = data?.dates || [];
  const at = dates.indexOf(data?.date);
  const sum = (key) => table.rows.reduce((n, c) => n + c[key], 0);

  const bankNames = (data?.banks || []).map((b) => b.bank);
  const pill = (bank) => <span key={bank} className={`mr-1 inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[9.5px] font-bold ${BANK_TINTS[Math.max(0, bankNames.indexOf(bank)) % BANK_TINTS.length]}`}>{bank}</span>;

  // From a chart: open that customer's row and bring it into view (column filters that would hide it are dropped).
  function showCustomer(key) {
    if (!table.rows.some((c) => c.key === key)) table.clear();
    setOpen((o) => ({ ...o, [key]: true }));
    setTimeout(() => document.getElementById(`day-row-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  }

  function download() {
    const lines = table.rows.flatMap((c) => c.receipts.flatMap((r) => (r.invoices.length ? r.invoices : [null]).map((i, n) => ({
      Date: data.date, Customer: c.customer, Salesman: c.salesman || '', Bank: r.bank || '', UTR: r.utr || '', Narration: r.particulars,
      'Amount Received': n === 0 ? r.amount : '', 'Invoice No': i?.number || '', 'Due Date': i?.dueDate || '', 'Invoice Amount': i?.invoiceAmount ?? '',
      'Knocked Off': i?.amount ?? '', 'Days Late (+) / Early (-)': i?.daysLate ?? '', Source: i?.source || '', Status: r.status,
    }))));
    exportToExcel(lines, `Daily_Analysis_${data.date}`, 'Daily Analysis');
  }

  if (loading && !data) return <div className="forecast-panel"><div className="forecast-empty">Loading the day…</div></div>;
  if (error && !data) return <div role="alert" className="forecast-inline-error">{error}<button type="button" onClick={load}>Try again</button></div>;
  if (!data?.date) return <div className="forecast-panel"><div className="forecast-empty">No bank statements have been uploaded yet. Upload them in Master Data → Bank Statements.</div></div>;

  const share = (v, of) => (of ? Math.min(100, Math.round((v / of) * 100)) : 0);
  const cards = [
    ['Received from customers', rupees(t.received), `${t.credits} payment${t.credits === 1 ? '' : 's'} · ${t.customers} identified customer${t.customers === 1 ? '' : 's'}`, COLORS.received, '₹', null],
    ['Knocked off', rupees(t.applied), `${t.invoices} invoice${t.invoices === 1 ? '' : 's'} · ${share(t.applied, t.received)}% of received`, COLORS.applied, '✓', share(t.applied, t.received)],
    ['Not yet applied', rupees(t.unapplied), t.unidentified ? `${rupees(t.unidentified)} from unidentified payers` : 'All payers identified', COLORS.unapplied, '…', share(t.unapplied, t.received)],
    ['Debits', rupees(t.debit), `All statement credits ${rupees(t.statementCredit)}`, COLORS.debit, '↑', null],
  ];
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-1.5">
        <button type="button" className="forecast-control" aria-label="Earlier statement day" disabled={at < 0 || at >= dates.length - 1} onClick={() => setDate(dates[at + 1])}>‹</button>
        <input type="date" aria-label="Statement date" className="forecast-control bg-white" value={data.date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <button type="button" className="forecast-control" aria-label="Later statement day" disabled={at <= 0} onClick={() => setDate(dates[at - 1])}>›</button>
        <span className="ml-1 text-[11px] font-semibold text-slate-500">{new Date(`${data.date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long' })}{at === 0 ? ' · latest upload' : ''}{loading ? ' · loading…' : ''}</span>
      </div>
      <div className="forecast-action-row">
        <button type="button" className="forecast-control" onClick={load} disabled={loading}>↻ Refresh</button>
        <button type="button" className="forecast-control" onClick={download} disabled={!table.rows.length}>⬇ Excel</button>
      </div>
    </div>
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}

    <div className="recon-kpi-grid kpi-scroll-row">
      {cards.map(([label, value, note, color, icon, filled]) => <div className="recon-kpi" key={label} style={{ border: `1px solid ${color}55`, borderTop: `4px solid ${color}`, background: `linear-gradient(135deg, ${color}1f, #fff 70%)` }}>
        <div className="flex items-center justify-between gap-2"><div className="recon-kpi-label">{label}</div>
          <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-extrabold text-white" style={{ background: color }}>{icon}</span></div>
        <div className="recon-kpi-value">{value}</div><div className="mt-1 text-[9px] text-slate-500">{note}</div>
        {filled !== null && <div className="mt-1.5 h-1 rounded-full bg-slate-200"><div className="h-full rounded-full" style={{ width: `${filled}%`, background: color }} /></div>}
      </div>)}
    </div>

    <DayCharts data={data} onPickDay={setDate} onPickCustomer={showCustomer} />

    {data.banks.length > 0 && <div className="overflow-x-auto rounded-lg border border-[#e0ddd4] bg-white">
      <table className="day-table w-full min-w-[640px]">
        <thead><tr><th>Bank</th><th className="is-num">Credit</th><th className="is-num">Debit</th><th className="is-num">From customers</th><th className="is-num">Closing balance</th></tr></thead>
        <tbody>{data.banks.map((b) => <tr key={b.bank}>
          <td>{pill(b.bank)}</td>
          <td className="is-num text-green-700">{rupees(b.credit)}{b.credits > 0 && <small>{b.credits} entries</small>}</td>
          <td className="is-num text-red-700">{rupees(b.debit)}{b.debits > 0 && <small>{b.debits} entries</small>}</td>
          <td className="is-num">{rupees(b.customerAmount || 0)}</td>
          <td className="is-num font-semibold">{rupees(b.closing)}</td>
        </tr>)}</tbody>
      </table>
    </div>}

    <div className="recon-table-toolbar">
      <div className="recon-table-caption"><strong>Customer payments on {dateLabel(data.date)}</strong><span>{table.rows.length} of {customers.length} · click a customer to see payments and invoices</span></div>
      <ActiveFilters table={table} />
    </div>
    <div className="max-h-[62vh] overflow-auto rounded-lg border border-[#e0ddd4] bg-white">
      <table className="day-table w-full min-w-[980px]">
        <thead><tr>{COLUMNS.map((c) => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
        <tbody>
          {table.rows.map((c) => <React.Fragment key={c.key}>
            <tr id={`day-row-${c.key}`} className="cursor-pointer hover:bg-[#f8faff]" onClick={() => setOpen((o) => ({ ...o, [c.key]: !o[c.key] }))}>
              <td><button type="button" aria-expanded={!!open[c.key]} className="flex items-center gap-1.5 text-left font-semibold text-slate-900">
                <span aria-hidden="true" className="w-2 text-slate-400">{open[c.key] ? '▾' : '▸'}</span>{c.customer}</button>
                {!c.identified && <small className="ml-3.5 text-amber-700">Customer not identified</small>}</td>
              <td className="is-num font-semibold">{rupees(c.amount)}{c.credits > 1 && <small>{c.credits} payments</small>}</td>
              <td className="is-num">{c.applied ? <><span className="font-semibold" style={{ color: '#1c5cab' }}>{rupees(c.applied)}</span>
                <span className="ml-auto mt-1 block h-1 w-20 rounded-full bg-slate-100"><span className="block h-full rounded-full" style={{ width: `${share(c.applied, c.amount)}%`, background: COLORS.applied }} /></span></> : '—'}</td>
              <td className={`is-num ${c.unapplied > 0.5 ? 'text-amber-700' : 'text-slate-300'}`}>{c.unapplied > 0.5 ? rupees(c.unapplied) : '—'}</td>
              <td className="max-w-[260px]">{c.invoiceNumbers.length ? <span title={c.invoiceNumbers.join(', ')}>{c.invoiceNumbers.slice(0, 3).join(', ')}{c.invoiceNumbers.length > 3 ? ` +${c.invoiceNumbers.length - 3}` : ''}</span> : <span className="text-slate-300">—</span>}</td>
              <td>{c.banks.map(pill)}</td>
              <td>{c.salesman || '—'}</td>
            </tr>
            {open[c.key] && <tr><td colSpan={COLUMNS.length} className="bg-[#f6f9ff]">
              {c.receipts.map((r) => <div key={r.id} className="mb-2 rounded-md border border-[#d9e2f5] bg-white p-2.5 last:mb-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <strong className="tabular-nums">{rupees(r.amount)}</strong><span className="font-semibold">{r.bank}</span>
                  <span className="text-slate-500">{r.utr ? `UTR ${r.utr}` : 'No UTR'}</span>
                  <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${TONE[r.status]}`}>{r.status}</span>
                  {r.discounting && <span className="rounded bg-violet-50 px-1.5 py-0.5 text-[9px] font-bold text-violet-800">Discounting</span>}
                </div>
                <div className="mt-1 break-all text-[10px] text-slate-400">{r.particulars}</div>
                {r.invoices.length ? <table className="day-sub mt-2 w-full">
                  <thead><tr><th>Invoice</th><th>Due date</th><th>Paid</th><th className="is-num">Invoice amount</th><th className="is-num">Knocked off</th><th>From</th></tr></thead>
                  <tbody>{r.invoices.map((i) => <tr key={`${i.number}-${i.source}`}>
                    <td className="font-semibold">{i.number}</td><td>{i.dueDate ? dateLabel(i.dueDate) : '—'}</td>
                    <td className={i.daysLate > 0 ? 'text-red-700' : 'text-green-700'}>{late(i.daysLate) || '—'}</td>
                    <td className="is-num">{rupees(i.invoiceAmount)}</td><td className="is-num font-semibold">{rupees(i.amount)}</td><td className="text-slate-500">{i.source}</td>
                  </tr>)}</tbody>
                </table> : <div className="mt-1.5 text-[10.5px] text-amber-700">No invoice marked against this payment yet.</div>}
              </div>)}
            </td></tr>}
          </React.Fragment>)}
          {!table.rows.length && <tr><td colSpan={COLUMNS.length} className="text-center text-slate-400">{customers.length ? 'Nothing matches the column filters.' : 'No customer payments on this day.'}</td></tr>}
        </tbody>
        {table.rows.length > 0 && <tfoot><tr><td>Total ({table.rows.length})</td><td className="is-num">{rupees(sum('amount'))}</td><td className="is-num">{rupees(sum('applied'))}</td><td className="is-num">{rupees(sum('unapplied'))}</td><td colSpan="3" /></tr></tfoot>}
      </table>
    </div>

    {[['Debits of the day', data.debits, (d) => d.utr ? `UTR ${d.utr}` : ''], ['Credits not counted as customer payments', data.excluded, (d) => d.reason]].map(([title, list, extra]) => list.length > 0 &&
      <details key={title} className="rounded-lg border border-[#e0ddd4] bg-white">
        <summary className="cursor-pointer px-3 py-2.5 text-[11.5px] font-bold text-slate-700">{title} · {list.length} · {rupees(list.reduce((n, d) => n + d.amount, 0))}</summary>
        <div className="max-h-[40vh] overflow-auto border-t border-[#f0efe9]"><table className="day-table w-full">
          <thead><tr><th>Bank</th><th>Narration</th><th /><th className="is-num">Amount</th></tr></thead>
          <tbody>{list.map((d) => <tr key={d.id}><td className="whitespace-nowrap font-semibold">{d.bank}</td><td className="break-all">{d.particulars || '—'}</td><td className="text-slate-500">{extra(d)}</td><td className="is-num">{rupees(d.amount)}</td></tr>)}</tbody>
        </table></div>
      </details>)}
  </>;
}
