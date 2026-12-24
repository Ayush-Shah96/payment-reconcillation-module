'use client';
import { useMemo, useState } from 'react';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/components/table/ColumnFilters';
import { dateLabel, money } from '@/components/reconciliation/format';

const rupees = v => (v === null || v === undefined ? '—' : `₹${money(v)}`);
const TOTALS = ['outstanding', 'overdue', 'receivedDay', 'receivedMonth', 'receivedTotal'];

/** Daily Analysis (administrators only): payment and outstanding, customer by customer. */
export default function CustomerPosition({ date, rows, loading, error, onRetry }) {
  const [search, setSearch] = useState('');

  const columns = useMemo(() => [
    { key: 'customer', label: 'Customer', type: 'text', value: r => r.customer },
    { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman },
    { key: 'outstanding', label: 'Outstanding', type: 'number', value: r => r.outstanding },
    { key: 'overdue', label: 'Overdue', type: 'number', value: r => r.overdue },
    { key: 'receivedDay', label: `Paid on ${dateLabel(date)}`, type: 'number', value: r => r.receivedDay },
    { key: 'receivedMonth', label: 'Paid this month', type: 'number', value: r => r.receivedMonth },
    { key: 'receivedTotal', label: 'Paid overall', type: 'number', value: r => r.receivedTotal },
    { key: 'lastDate', label: 'Last payment', type: 'date', value: r => r.lastDate },
    { key: 'lastAmount', label: 'Last amount', type: 'number', value: r => r.lastAmount },
  ], [date]);
  const needle = search.trim().toLowerCase();
  const found = useMemo(() => (needle ? rows.filter(r => `${r.customer} ${r.salesman || ''}`.toLowerCase().includes(needle)) : rows), [rows, needle]);
  const table = useColumnTable(found, columns);
  const sum = key => table.rows.reduce((n, r) => n + Number(r[key] || 0), 0);

  return <section className="flex flex-col gap-2" aria-label="Customer payments and outstanding">
    <div className="recon-table-toolbar">
      <div className="recon-table-caption"><strong>Customer payment and outstanding</strong>
        <span>{table.rows.length.toLocaleString('en-IN')} customers · outstanding as of the latest upload · payments from bank statements · admin only</span></div>
      <div className="flex flex-wrap items-center gap-2">
        <ActiveFilters table={table} />
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search customer or salesman…" aria-label="Search customers" className="forecast-control bg-white w-56" />
      </div>
    </div>
    {error && <div role="alert" className="forecast-inline-error">{error}<button type="button" onClick={onRetry}>Try again</button></div>}
    <div className="h-[420px] overflow-auto rounded-lg border border-[#e0ddd4] bg-white">
      <table className="day-table is-themed w-full min-w-[1100px]">
        <thead><tr>{columns.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
        <tbody>
          {table.rows.map(r => <tr key={r.customerId}>
            <td className="font-semibold">{r.customer}</td>
            <td>{r.salesman || '—'}</td>
            <td className="is-num font-semibold text-red-700">{rupees(r.outstanding)}</td>
            <td className={`is-num ${r.overdue > 0 ? 'text-red-700' : ''}`}>{rupees(r.overdue)}</td>
            <td className="is-num text-green-700">{r.receivedDay ? rupees(r.receivedDay) : '—'}</td>
            <td className="is-num text-green-700">{r.receivedMonth ? rupees(r.receivedMonth) : '—'}</td>
            <td className="is-num text-green-700">{r.receivedTotal ? rupees(r.receivedTotal) : '—'}</td>
            <td className="whitespace-nowrap">{dateLabel(r.lastDate)}</td>
            <td className="is-num">{rupees(r.lastAmount)}</td>
          </tr>)}
          {!table.rows.length && <tr><td colSpan={columns.length} className="text-center text-slate-400">{loading ? 'Loading…' : rows.length ? 'No customer matches.' : 'No outstanding or payments to show.'}</td></tr>}
        </tbody>
        {table.rows.length > 0 && <tfoot><tr><td colSpan="2">Total ({table.rows.length})</td>{TOTALS.map(k => <td key={k} className="is-num">{rupees(sum(k))}</td>)}<td colSpan="2" /></tr></tfoot>}
      </table>
    </div>
  </section>;
}
