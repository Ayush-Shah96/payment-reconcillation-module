'use client';
import { useMemo, useState } from 'react';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/components/table/ColumnFilters';
import { dateLabel } from '@/components/reconciliation/format';

const customer = { key: 'customer', label: 'Customer / Invoice', type: 'text', value: r => r.customerName, search: r => r.invoiceNumber };
const due = { key: 'dueDate', label: 'Due date', type: 'date', value: r => r.dueDate };
const expected = { key: 'predictedDate', label: 'Expected date', type: 'date', value: r => r.predictedDate };
const delay = { key: 'delayDays', label: 'Delay (days)', type: 'number', value: r => r.delayDays };
const amount = label => ({ key: 'amount', label, type: 'number', value: r => r.outstanding });
const reference = { key: 'reference', label: 'UTR Number / Cheque No.', type: 'text', value: r => r.reference };

const COLUMNS = {
  due: [customer, due, delay, expected, amount('Payment')],
  forecast: [customer, due, delay, expected, amount('Payment')],
  collected: [customer, due, expected, amount('Collected amount'), reference],
};

const searchText = r => [r.customerName, r.invoiceNumber, r.reference, r.bank, dateLabel(r.dueDate), dateLabel(r.predictedDate),
  Math.round(Number(r.outstanding || 0)), Math.round(Number(r.outstanding || 0)).toLocaleString('en-IN')].join(' ').toLowerCase();

/** The invoice table of the Forecast day pop-up: a search box, and sort / filter on every column header. */
export default function DayBreakdown({ metric, label, source, lines, money }) {
  const columns = COLUMNS[metric];
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const found = useMemo(() => (needle ? lines.filter(r => searchText(r).includes(needle)) : lines), [lines, needle]);
  const table = useColumnTable(found, columns);
  const total = table.rows.reduce((sum, r) => sum + Number(r.outstanding || 0), 0);
  const amountAt = columns.findIndex(c => c.key === 'amount');

  const cell = (r, column) => {
    if (column.key === 'customer') return <td key={column.key}><strong>{r.customerName || '—'}</strong><small>{r.invoiceNumber || 'No invoice linked'}</small></td>;
    if (column.key === 'amount') return <td key={column.key} className="is-num">{money(r.outstanding)}</td>;
    if (column.key === 'delayDays') return <td key={column.key} className="is-num">{r.delayDays == null ? '—' : r.delayDays}</td>;
    if (column.key === 'reference') return <td key={column.key} className="forecast-detail-ref">{r.reference || '—'}{r.bank && <small>{r.bank}</small>}</td>;
    return <td key={column.key} className="whitespace-nowrap">{dateLabel(column.value(r))}</td>;
  };

  return <>
    <div className="forecast-detail-subhead"><div><strong>{label} records</strong><span>{source}</span></div>
      <span>{table.rows.length === lines.length ? `${lines.length.toLocaleString('en-IN')} rows` : `${table.rows.length.toLocaleString('en-IN')} of ${lines.length.toLocaleString('en-IN')} rows`}</span></div>
    <div className="forecast-detail-tools">
      <input type="search" value={search} onChange={e => setSearch(e.target.value)} aria-label={`Search ${label.toLowerCase()} records`}
        placeholder={metric === 'collected' ? 'Search customer, invoice, UTR, cheque, amount…' : 'Search customer, invoice, date, amount…'} />
      <ActiveFilters table={table} />
    </div>
    <div className="forecast-detail-table-scroll"><table className="forecast-detail-table">
      <thead><tr>{columns.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
      <tbody>
        {table.rows.map((r, i) => <tr key={`${r.invoiceNumber || 'line'}-${i}`}>{columns.map(c => cell(r, c))}</tr>)}
        {!table.rows.length && <tr><td colSpan={columns.length} className="text-center">{lines.length ? 'Nothing matches the search or filters.' : `No ${label.toLowerCase()} records are available for this date.`}</td></tr>}
      </tbody>
      {table.rows.length > 0 && <tfoot><tr><td colSpan={amountAt}>Sum of displayed records</td><td className="is-num">{money(total)}</td>{columns.length > amountAt + 1 && <td />}</tr></tfoot>}
    </table></div>
  </>;
}
