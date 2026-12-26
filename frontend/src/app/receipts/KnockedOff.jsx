'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/shared/apiFetch';
import { dateLabel, inr, money, responseError } from '@/lib/shared/format';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/app/shared/ColumnFilters';
import AutoMore from '@/app/shared/AutoMore';
import { downloadVoucherSheet } from '@/lib/receipts/voucherSheet';

/* Payments > Collected: the bank statement credits the salesmen have knocked off (marked paid), each with its bills. */
const PAGE = 200;
const against = r => [...r.invoices.map(i => i.invoiceNumber), r.onAccount ? `ON ACC ${r.onAccount}` : ''].filter(Boolean).join(' ');
const COLUMNS = [
  { key: 'date', label: 'Date', type: 'date', value: r => r.date },
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'utr', label: 'UTR', type: 'text', value: r => r.utr || 'No UTR', search: r => r.particulars },
  { key: 'customer', label: 'Customer', type: 'text', value: r => r.customerName },
  { key: 'amount', label: 'Amount', type: 'number', value: r => r.amount },
  { key: 'against', label: 'Knocked off against', type: 'text', value: against },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman },
  { key: 'approved', label: 'Knocked off on', type: 'date', value: r => r.approvedOn?.slice(0, 10) },
];

export default function KnockedOff() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const response = await apiFetch('/api/reconciliation/sales/knocked-off', { cache: 'no-store' });
      if (!response.ok) throw await responseError(response, 'Could not load the knocked-off payments');
      setRows((await response.json()).rows || []);
    } catch (err) { setError(err?.message || 'Could not load the knocked-off payments'); setRows(current => current || []); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const list = useMemo(() => rows || [], [rows]);
  const table = useColumnTable(list, COLUMNS);
  useEffect(() => { setLimit(PAGE); }, [table.filters, table.sort]);
  const total = table.rows.reduce((s, r) => s + Number(r.amount), 0);

  async function excel() {
    setBusy(true); setError('');
    try { await downloadVoucherSheet(table.rows.map(r => r.id)); }
    catch (err) { setError(err?.message || 'Could not download the Excel file.'); }
    finally { setBusy(false); }
  }

  return <>
    <div className="dash-toolbar justify-between">
      <div className="recon-table-caption"><strong>Bank payments knocked off by Sales</strong><span>{table.rows.length} payment{table.rows.length === 1 ? '' : 's'} · {inr(total)}</span></div>
      <div className="flex flex-wrap items-center gap-2">
        <ActiveFilters table={table} />
        <button type="button" onClick={load} className="forecast-control">↻ Refresh</button>
        <button type="button" onClick={excel} disabled={!table.rows.length || busy} className="forecast-control">{busy ? 'Preparing…' : `⬇ Voucher Excel (${table.rows.length})`}</button>
      </div>
    </div>
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}
    {rows === null ? <div className="forecast-panel"><div className="forecast-empty">Loading…</div></div>
      : !list.length ? <div className="forecast-panel"><div className="forecast-empty">Nothing knocked off yet. A payment appears here once it is marked paid.</div></div>
        : <div className="dash-wrap"><table className="dash-table">
          <thead><tr>{COLUMNS.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
          <tbody>{table.rows.slice(0, limit).map(r => <React.Fragment key={r.id}>
            <tr className={`dash-row ${open === r.id ? 'is-open' : ''}`}>
              <td className="whitespace-nowrap font-semibold">{dateLabel(r.date)}</td>
              <td className="whitespace-nowrap">{r.bank}</td>
              <td><strong className="block">{r.utr || 'No UTR'}</strong><small className="block max-w-[220px] truncate text-slate-400" title={r.particulars}>{r.particulars}</small></td>
              <td><strong>{r.customerName}</strong></td>
              <td className="whitespace-nowrap text-right font-semibold">₹{money(r.amount)}</td>
              <td><button type="button" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)} className="recon-invoice-select is-mapped">
                {[r.invoices.length === 1 ? r.invoices[0].invoiceNumber : r.invoices.length ? `${r.invoices.length} invoices` : '', r.onAccount ? `ON ACC ${r.onAccount}` : ''].filter(Boolean).join(' + ')}
                <span className="ml-2 font-bold text-[#1b4f99]">{open === r.id ? 'Hide' : 'View'}</span></button></td>
              <td>{r.salesman || '—'}</td>
              <td className="whitespace-nowrap">{dateLabel(r.approvedOn)}<small className="block text-slate-400">{r.approvedBy}</small></td>
            </tr>
            {open === r.id && <tr className="dash-detail"><td colSpan={COLUMNS.length}>
              <div className="dash-sub"><table><thead><tr><th>Invoice</th><th>Invoice date</th><th>Due date</th><th className="text-right">Invoice amount</th><th className="text-right">Knocked off</th><th>Note</th></tr></thead>
                <tbody>{r.invoices.map(i => <tr key={i.invoiceNumber}><td className="font-semibold">{i.invoiceNumber}</td><td>{dateLabel(i.invoiceDate)}</td><td>{dateLabel(i.dueDate)}</td>
                  <td className="text-right">{i.invoiceAmount != null ? `₹${money(i.invoiceAmount)}` : '—'}</td><td className="text-right">₹{money(i.amount)}</td><td>{i.note || '—'}</td></tr>)}
                  {r.onAccount && <tr><td className="font-semibold" colSpan={4}>ON ACC {r.onAccount} (advance)</td><td className="text-right">₹{money(r.onAccountAmount)}</td><td>{r.onAccountNote || '—'}</td></tr>}</tbody></table></div>
            </td></tr>}
          </React.Fragment>)}
          {!table.rows.length && <tr><td colSpan={COLUMNS.length} className="text-center text-slate-400">Nothing matches the column filters.</td></tr>}</tbody>
        </table></div>}
    <AutoMore when={table.rows.length > limit} onMore={() => setLimit(n => n + PAGE)} />
  </>;
}
