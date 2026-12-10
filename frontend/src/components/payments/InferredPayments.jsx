'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cachedGet } from '@/lib/apiFetch';
import { queryString } from '@/lib/downloadFile';
import { exportToExcel } from '@/lib/excel';
import { dateLabel, inr, money } from '@/components/reconciliation/format';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/components/table/ColumnFilters';

function isoDaysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const PAGE = 300;
const differenceText = value => (Math.abs(value) < 1 ? 'Agrees' : `${value > 0 ? 'Inferred exceeds bank by' : 'Bank exceeds inferred by'} ${inr(Math.abs(value))}`);
const COLUMNS = [
  { key: 'customer', label: 'Customer', type: 'text', value: r => r.customerName },
  { key: 'invoice', label: 'Invoice', type: 'text', value: r => r.invoiceNumber },
  { key: 'due', label: 'Due date', type: 'date', value: r => r.dueDate },
  { key: 'invoiceAmount', label: 'Invoice amount', type: 'number', value: r => r.invoiceAmount },
  { key: 'inferred', label: 'Inferred collected', type: 'number', value: r => r.inferredAmount },
  { key: 'inferredOn', label: 'Inferred on', type: 'date', value: r => r.inferredOn },
  { key: 'basis', label: 'Basis', type: 'text', value: r => r.basis },
  { key: 'bankCredits', label: 'Customer bank credits', type: 'number', value: r => r.bankCredits },
  { key: 'difference', label: 'Customer difference', type: 'number', value: r => r.difference },
];

/* Invoices the system treated as collected because an outstanding upload showed them reduced or gone, one row per invoice.
   The "Inferred on" column filter is also the period the server reports on (it decides which bank credits are compared). */
export default function InferredPayments({ endpoint = '/api/reconciliation/inferred' }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(PAGE);

  const all = useMemo(() => (data?.customers || []).flatMap(c => c.invoices.map(i => ({
    ...i, customerId: c.customerId, customerName: c.customerName, bankCredits: c.bankCredits, bankCreditCount: c.bankCreditCount, difference: c.difference,
    customerTotal: c.total }))), [data]);
  const table = useColumnTable(all, COLUMNS, { filters: { inferredOn: { from: isoDaysAgo(30), to: '' } }, sort: { key: 'customer', dir: 'asc' } });
  const rows = table.rows;
  const { from = '', to = '' } = table.filters.inferredOn || {};

  const latest = useRef(0);
  const load = useCallback(async (force = false) => {
    const call = ++latest.current;
    setLoading(true); setError('');
    try {
      const answer = await cachedGet(`${endpoint}${queryString({ start: from, end: to })}`, { force: force === true });
      if (call === latest.current) setData(answer);
    } catch (err) { if (call === latest.current) setError(err?.message || 'Could not load inferred payments.'); }
    finally { if (call === latest.current) setLoading(false); }
  }, [endpoint, from, to]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setLimit(PAGE); }, [table.filters, table.sort]);

  const customers = new Map(rows.map(r => [r.customerId, r.bankCredits]));
  function exportRows() {
    exportToExcel(rows.map(i => ({
      'Customer': i.customerName, 'Invoice No': i.invoiceNumber, 'Due Date': i.dueDate || '', 'Invoice Amount': i.invoiceAmount, 'Inferred Collected': i.inferredAmount,
      'Inferred On': i.inferredOn, 'Basis': i.basis, 'Customer Total Inferred': i.customerTotal, 'Customer Bank Credits (same period)': i.bankCredits,
    })), 'Inferred_Payments', 'Inferred Payments');
  }

  return <>
    <div className="recon-head"><div className="forecast-action-row">
      <button type="button" onClick={() => load(true)} className="forecast-control" disabled={loading}>↻ Refresh</button>
      <button type="button" onClick={exportRows} className="forecast-control" disabled={!rows.length}>⬇ Excel</button>
    </div></div>
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}

    <div className="recon-kpi-grid kpi-scroll-row">
      {[
        { label: 'Customers', value: String(customers.size), color: '#416b9f' },
        { label: 'Invoices inferred collected', value: String(rows.length), color: '#203b68' },
        { label: 'Inferred amount', value: inr(rows.reduce((s, r) => s + Number(r.inferredAmount), 0)), color: '#8493a8' },
        { label: 'Bank credits, same customers', value: inr([...customers.values()].reduce((s, v) => s + Number(v), 0)), color: '#b56b65' },
      ].map(card => <div className="recon-kpi" key={card.label} style={{ borderTop: `3px solid ${card.color}` }}><div className="recon-kpi-label">{card.label}</div><div className="recon-kpi-value">{card.value}</div></div>)}
    </div>

    <div className="recon-table-toolbar">
      <div className="recon-table-caption"><strong>Considered collected · inferred from upload</strong><span>{rows.length} invoice{rows.length === 1 ? '' : 's'} · each was reduced or dropped in an outstanding upload, not entered by hand</span></div>
      <ActiveFilters table={table} />
    </div>

    <div className="recon-table-wrap recon-table-wrap-dashboard">
      <table className="recon-table recon-inferred-table">
        <thead><tr>{COLUMNS.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
        <tbody>
          {rows.slice(0, limit).map(i => <tr className="recon-table-receipt" key={i.paymentId}>
            <td><strong>{i.customerName}</strong></td><td className="font-semibold">{i.invoiceNumber}</td><td className="whitespace-nowrap">{dateLabel(i.dueDate)}</td>
            <td className="whitespace-nowrap text-right">₹{money(i.invoiceAmount)}</td><td className="whitespace-nowrap text-right font-bold">₹{money(i.inferredAmount)}</td>
            <td className="whitespace-nowrap">{dateLabel(i.inferredOn)}</td><td><span className="recon-status pending" title={i.note}>{i.basis}</span></td>
            <td className="whitespace-nowrap text-right">{inr(i.bankCredits)} ({i.bankCreditCount})</td>
            <td className="whitespace-nowrap text-right"><span className={`recon-company-match ${Math.abs(i.difference) < 1 ? 'is-matched' : 'is-unmatched'}`}>{differenceText(i.difference)}</span></td>
          </tr>)}
          {!rows.length && <tr><td colSpan={COLUMNS.length} className="text-center text-slate-400">{loading ? 'Loading inferred payments…' : table.active.length ? 'Nothing matches the column filters.' : 'No payments have been inferred from uploads.'}</td></tr>}
        </tbody>
      </table>
    </div>
    {rows.length > limit && <button type="button" onClick={() => setLimit(n => n + PAGE)} className="forecast-control self-center font-bold">Show more ({rows.length - limit} remaining)</button>}

    <div className="recon-page-note">An invoice appears here when an outstanding upload showed it paid down or no longer listed, so the system recorded a payment on its own. Bank credits are the non-excluded credits matched to the same customer in the period set on "Inferred on" (the last 30 days when the page opens), so a large difference points to an inferred payment with no bank receipt yet, or a receipt not yet reflected in the accounts report. This tab is read-only.</div>
  </>;
}
