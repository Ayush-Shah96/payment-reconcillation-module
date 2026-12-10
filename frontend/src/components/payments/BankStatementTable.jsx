'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cachedGet } from '@/lib/apiFetch';
import { downloadFile } from '@/lib/downloadFile';
import { ActiveFilters, ColumnHeader, filterRows, useColumnTable } from '@/components/table/ColumnFilters';
import { dateLabel, inr, money } from '@/components/reconciliation/format';

const PAGE = 300;
const COLUMNS = [
    { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
    { key: 'txnId', label: 'Transaction ID', type: 'text', value: r => r.txnId },
    { key: 'date', label: 'Date', type: 'date', value: r => r.date },
    { key: 'utr', label: 'UTR / Remark', type: 'text', value: r => r.utr || r.particulars, search: r => r.particulars },
    { key: 'withdrawal', label: 'Withdrawal amount', type: 'number', value: r => r.withdrawal },
    { key: 'deposit', label: 'Deposit amount', type: 'number', value: r => r.deposit },
    { key: 'balance', label: 'Balance INR', type: 'number', value: r => r.balance },
];

/** The closing balance of each bank for the dates and banks on screen. ``rows`` come newest transaction first. */
function closingBalances(rows) {
    const found = new Map();
    rows.forEach(r => { if (r.balance !== null && !found.has(r.bank)) found.set(r.bank, r); });
    return [...found.values()].sort((a, b) => a.bank.localeCompare(b.bank));
}

/** Reconciliation > Bank Statement: every line of the uploaded bank statements (credits and debits) for the accounts team. */
export default function BankStatementTable() {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [exporting, setExporting] = useState(false);
    const [limit, setLimit] = useState(PAGE);

    const all = useMemo(() => data?.rows || [], [data]);
    const table = useColumnTable(all, COLUMNS);
    const { setFilter, filters } = table;
    const opened = useRef(false);

    const load = useCallback(async (force = false) => {
        setLoading(true); setError('');
        try {
            const answer = await cachedGet('/api/reconciliation/statement-lines?all=true', { force: force === true });
            if (!opened.current) {          // open on the dates chosen at the last upload; the Date header changes or removes them
                opened.current = true;
                const { start, end } = answer.period || {};
                if (start || end) setFilter('date', { from: start || '', to: end || '' });
            }
            setData(answer);
        } catch (err) { setError(err?.status === 403 ? 'Bank statements are visible to the accounts team only.' : (err?.message || 'Could not load the bank statement.')); }
        finally { setLoading(false); }
    }, [setFilter]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => { setLimit(PAGE); }, [filters, table.sort]);

    const rows = table.rows;
    const totals = useMemo(() => rows.reduce((t, r) => ({ deposit: t.deposit + (r.deposit || 0), withdrawal: t.withdrawal + (r.withdrawal || 0) }), { deposit: 0, withdrawal: 0 }), [rows]);
    // Closing depends on the Date and Bank columns only: searching or filtering amounts does not change what a bank held.
    const closing = useMemo(() => closingBalances(filterRows(all, COLUMNS, { date: filters.date, bank: filters.bank })), [all, filters.date, filters.bank]);

    async function exportExcel() {
        setExporting(true); setError('');
        try {
            await downloadFile('/api/reconciliation/statement-lines/export', 'Bank_Statement.xlsx',
                { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: rows.map(r => r.id) }) });
        } catch (err) { setError(err?.message || 'Could not download the Excel.'); }
        finally { setExporting(false); }
    }

    return (<div className="flex flex-col gap-[11px]">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 kpi-scroll-row">
        {[
            { label: 'Lines', value: rows.length.toLocaleString('en-IN'), border: 'border-l-gray-400', color: 'text-gray-800' },
            { label: 'Total deposits', value: inr(totals.deposit), border: 'border-l-green-500', color: 'text-green-700' },
            { label: 'Total withdrawals', value: inr(totals.withdrawal), border: 'border-l-red-400', color: 'text-red-700' },
            { label: 'Net', value: inr(totals.deposit - totals.withdrawal), border: 'border-l-blue-500', color: 'text-blue-700' },
        ].map(card => <div key={card.label} className={`bg-white border border-[#e0ddd4] border-l-4 ${card.border} rounded-lg px-3 py-2.5`}>
          <p className="text-[9.5px] font-semibold uppercase tracking-[0.07em] mb-1 text-gray-400">{card.label}</p>
          <p className={`text-[15px] font-semibold tabular-nums ${card.color}`}>{card.value}</p>
        </div>)}
      </div>

      {closing.length > 0 && <div className="flex flex-wrap gap-2 text-[11px]" aria-label="Closing balance by bank">
        {closing.map(c => <span key={c.bank} className="bg-white border border-[#e0ddd4] rounded-full px-3 py-1 text-gray-600">{c.bank} closing balance <strong className={c.balance < 0 ? 'text-red-700' : 'text-gray-900'}>₹{money(c.balance)}</strong> <span className="text-gray-400">· {dateLabel(c.date)}</span></span>)}
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ActiveFilters table={table} />
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={() => load(true)} disabled={loading} className="forecast-control">↻ Refresh</button>
          <button type="button" onClick={exportExcel} disabled={exporting || !rows.length} className="forecast-control">{exporting ? 'Preparing…' : '⬇ Excel'}</button>
        </div>
      </div>
      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{error}</div>}
      {data?.truncated && <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">Only the latest {all.length.toLocaleString('en-IN')} of {data.total.toLocaleString('en-IN')} lines are loaded; sorting and filtering cover these.</div>}

      <div className="max-h-[68vh] overflow-auto bg-white border border-[#e0ddd4] rounded-lg shadow-sm">
        {loading && !data ? <div className="p-10 text-center text-[12px] text-gray-400">Loading bank statement…</div>
          : !all.length ? <div className="p-10 text-center text-[12px] text-gray-400">No bank statements have been uploaded yet. Upload them in Master Data → Bank Statements.</div>
            : <table className="bank-statement-table">
              <thead><tr>{COLUMNS.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
              <tbody>{rows.slice(0, limit).map(r => <tr key={r.id}>
                <td className="whitespace-nowrap font-semibold">{r.bank}</td>
                <td className="whitespace-nowrap text-gray-500">{r.txnId || '—'}</td>
                <td className="whitespace-nowrap">{dateLabel(r.date)}</td>
                <td className="max-w-[520px]">{r.utr && <span className="bs-utr">{r.utr}</span>}<span className="bs-remark">{r.particulars || '—'}</span></td>
                <td className={`is-num ${r.withdrawal ? 'is-debit' : 'text-gray-300'}`}>{r.withdrawal ? money(r.withdrawal) : '—'}</td>
                <td className={`is-num ${r.deposit ? 'is-credit' : 'text-gray-300'}`}>{r.deposit ? money(r.deposit) : '—'}</td>
                <td className={`is-num ${r.balance < 0 ? 'is-debit' : ''}`}>{r.balance === null ? '—' : money(r.balance)}</td>
              </tr>)}
              {!rows.length && <tr><td colSpan={COLUMNS.length} className="text-center text-gray-400">No statement lines match the column filters.</td></tr>}</tbody>
            </table>}
      </div>
      {rows.length > limit && <button type="button" onClick={() => setLimit(n => n + PAGE)} className="forecast-control self-center font-bold">Show more ({(rows.length - limit).toLocaleString('en-IN')} remaining)</button>}
    </div>);
}
