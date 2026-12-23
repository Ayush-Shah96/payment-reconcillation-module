'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cachedGet, peekLast } from '@/lib/apiFetch';
import { downloadFile } from '@/lib/downloadFile';
import { ActiveFilters, ColumnHeader, filterRows, useColumnTable } from '@/components/table/ColumnFilters';
import { dateLabel, inr, money } from '@/components/reconciliation/format';

const PAGE = 300;
const BANKS = ['YES BANK', 'KOTAK', 'RBL', 'ICICI', 'HSBC'];
const COLUMNS = [
    { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
    { key: 'txnId', label: 'Transaction ID', type: 'text', value: r => r.txnId },
    { key: 'date', label: 'Date', type: 'date', value: r => r.date },
    { key: 'utr', label: 'UTR / Remark', type: 'text', value: r => r.utr || r.particulars, search: r => r.particulars },
    { key: 'debit', label: 'Debit', type: 'number', value: r => r.withdrawal || null },        // blank cells stay at the bottom when sorted
    { key: 'credit', label: 'Credit', type: 'number', value: r => r.deposit || null },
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
    const [showOpening, setShowOpening] = useState({});
    const [kind, setKind] = useState('all');           // all | credit | debit

    const all = useMemo(() => data?.rows || [], [data]);
    const table = useColumnTable(all, COLUMNS);
    const { setFilter, filters } = table;
    const opened = useRef(false);

    const load = useCallback(async (force = false) => {
        setError('');
        const url = '/api/reconciliation/statement-lines?all=true';
        const last = force === true ? null : peekLast(url);
        if (last) setLoading(false); else setLoading(true);                  // the last statement is painted at once, then refreshed quietly
        try {
            const answer = last && !opened.current ? last : await cachedGet(url, { force: force === true });
            if (!opened.current) {          // open on the dates chosen at the last upload; the Date header changes or removes them
                opened.current = true;
                const { start, end } = answer.period || {};
                if (start || end) setFilter('date', { from: start || '', to: end || '' });
            }
            setData(answer);
            if (answer === last) { const fresh = await cachedGet(url); if (fresh !== last) setData(fresh); }
        } catch (err) { setError(err?.status === 403 ? 'Bank statements are visible to the accounts team only.' : (err?.message || 'Could not load the bank statement.')); }
        finally { setLoading(false); }
    }, [setFilter]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => { setLimit(PAGE); }, [filters, table.sort, kind]);

    const filtered = table.rows;                      // after the column filters
    const totals = useMemo(() => filtered.reduce((t, r) => {
        if (r.deposit) { t.credits += 1; t.credit += Number(r.deposit) || 0; }
        else if (r.withdrawal) { t.debits += 1; t.debit += Number(r.withdrawal) || 0; }
        return t;
    }, { credits: 0, credit: 0, debits: 0, debit: 0 }), [filtered]);
    const rows = useMemo(() => (kind === 'credit' ? filtered.filter(r => r.deposit) : kind === 'debit' ? filtered.filter(r => r.withdrawal) : filtered), [filtered, kind]);
    // Closing depends on the Date and Bank columns only: searching or filtering amounts does not change what a bank held.
    const closing = useMemo(() => data?.closing || [], [data]);

    async function exportExcel() {
        setExporting(true); setError('');
        try {
            await downloadFile('/api/reconciliation/statement-lines/export', 'Bank_Statement.xlsx',
                { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: rows.map(r => r.id) }) });
        } catch (err) { setError(err?.message || 'Could not download the Excel.'); }
        finally { setExporting(false); }
    }

    return (<div className="flex flex-col gap-[11px]">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2" aria-label="Opening and closing balances for five banks">
        {BANKS.map(bank => {
          const item = closing.find(c => String(c.bank || '').toUpperCase() === bank || (bank === 'YES BANK' && String(c.bank || '').toUpperCase() === 'YES'));
          const opening = !!showOpening[bank];
          const amount = item ? (opening ? item.opening : item.balance) : null;
          return <button key={bank} type="button" onClick={() => setShowOpening(v => ({ ...v, [bank]: !v[bank] }))}
            aria-pressed={opening} title="Click to switch between closing and opening balance"
            className={`min-h-[82px] rounded-xl border px-3 py-2.5 text-left transition ${opening ? 'border-blue-300 bg-blue-50' : 'border-[#e0ddd4] bg-white hover:border-blue-200'}`}>
            <span className="block text-[9px] font-bold uppercase tracking-wider text-slate-500">{bank}</span>
            <span className="mt-1 block text-[9px] font-semibold text-slate-400">{opening ? 'Opening balance' : 'Closing balance'}</span>
            <strong className={`mt-0.5 block text-[15px] tabular-nums ${amount != null && amount < 0 ? 'text-red-700' : 'text-slate-900'}`}>{amount == null ? '—' : inr(amount)}</strong>
            <span className="mt-1 block text-[9px] text-slate-400">
              {opening ? (item?.openingDate ? dateLabel(item.openingDate) : 'No data') : (item?.closingDate ? dateLabel(item.closingDate) : 'No data')} · click to switch
            </span>
          </button>;
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show credits or debits">
        {[['all', 'All', null], ['credit', 'Credits', `${totals.credits.toLocaleString('en-IN')} · ${inr(totals.credit)}`], ['debit', 'Debits', `${totals.debits.toLocaleString('en-IN')} · ${inr(totals.debit)}`]].map(([k, label, sub]) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
            className={`rounded-lg border px-3 py-1.5 text-left text-[12px] font-semibold transition ${kind === k ? (k === 'debit' ? 'border-red-300 bg-red-50 text-red-800' : k === 'credit' ? 'border-green-300 bg-green-50 text-green-800' : 'border-blue-300 bg-blue-50 text-blue-800') : 'border-[#e0ddd4] bg-white text-slate-600 hover:border-blue-200'}`}>
            {label}{sub && <span className="ml-2 text-[10.5px] font-normal tabular-nums opacity-80">{sub}</span>}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 -mt-1">
        <ActiveFilters table={table} />
        <button type="button" onClick={() => load(true)} disabled={loading} className="forecast-control">↻ Refresh</button>
        <button type="button" onClick={exportExcel} disabled={exporting || !rows.length} className="forecast-control">{exporting ? 'Preparing…' : '⬇ Excel'}</button>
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
              {!rows.length && <tr><td colSpan={COLUMNS.length} className="text-center text-gray-400">No statement lines match the filters.</td></tr>}</tbody>
            </table>}
      </div>
      {rows.length > limit && <button type="button" onClick={() => setLimit(n => n + PAGE)} className="forecast-control self-center font-bold">Show more ({(rows.length - limit).toLocaleString('en-IN')} remaining)</button>}
    </div>);
}
