'use client';
import { useEffect, useState, useCallback } from 'react';
import { formatCurrency, formatDate } from '@/lib/shared/utils';
import { safeJson } from '@/lib/shared/http';
import { exportToExcel } from '@/lib/shared/excel';
const STATUS_CONFIG = {
    PENDING: { label: 'Pending', cls: 'bg-blue-50 text-blue-700 border border-blue-200' },
    PARTIAL: { label: 'Partial', cls: 'bg-amber-50 text-amber-700 border border-amber-200' },
    FULFILLED: { label: 'Fulfilled', cls: 'bg-green-50 text-green-700 border border-green-200' },
    BROKEN: { label: 'Broken', cls: 'bg-red-50 text-red-700 border border-red-200' },
};
export default function CommitmentsPage() {
    const [commitments, setCommitments] = useState([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [localFilter, setLocalFilter] = useState('');
    const [sortKey, setSortKey] = useState('promisedDate');
    const [sortDir, setSortDir] = useState('asc');
    const [updatingId, setUpdatingId] = useState(null);
    const load = useCallback(async (sk = sortKey, sd = sortDir) => {
        setLoading(true);
        const params = new URLSearchParams();
        params.set('sortKey', sk);
        params.set('sortDir', sd);
        const res = await fetch(`/api/commitments?${params}`);
        if (res.ok)
            setCommitments((await safeJson(res, [])).map(c => ({ ...c, customer: c.customer || { id: c.customerId, name: c.customerName || 'Customer unavailable' }, invoice: c.invoice || (c.invoiceId || c.invoiceNumber ? { id: c.invoiceId, invoiceNumber: c.invoiceNumber || '' } : null) })));
        setLoading(false);
    }, [sortKey, sortDir]);
    useEffect(() => { load(); }, [load]);
    async function updateStatus(id, status) {
        setUpdatingId(id);
        await fetch('/api/commitments', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, status }),
        });
        setUpdatingId(null);
        load();
    }
    function handleSort(key) {
        const nextDir = sortKey === key ? (sortDir === 'asc' ? 'desc' : 'asc') : 'asc';
        setSortKey(key);
        setSortDir(nextDir);
    }
    function SortIcon({ col }) {
        if (sortKey !== col)
            return <span className="text-gray-300 ml-0.5 text-[10px]">↕</span>;
        return <span className="text-[#1b4f99] ml-0.5 font-bold text-[10px]">{sortDir === 'asc' ? '↑' : '↓'}</span>;
    }
    function handleExport() {
        exportToExcel(filtered.map((c) => ({
            'Customer': (c.customer?.name || c.customerName || 'Customer unavailable'),
            'Invoice': c.invoice?.invoiceNumber || '',
            'Amount': c.amount,
            'Promised Date': formatDate(c.promisedDate) || '',
            'Committed By': c.committedBy || '',
            'Status': c.status,
            'Note': c.note || '',
            'Recorded On': new Date(c.createdAt).toLocaleDateString('en-IN'),
        })), 'Commitments_Register', 'Commitments');
    }
    const filtered = commitments.filter((c) => {
        if (search && !(c.customer?.name || c.customerName || 'Customer unavailable').toLowerCase().includes(search.toLowerCase()) &&
            !((c.invoice?.invoiceNumber || '').toLowerCase().includes(search.toLowerCase())))
            return false;
        if (localFilter === 'overdue')
            return c.status === 'PENDING' && new Date(c.promisedDate) < today;
        if (localFilter && c.status !== localFilter)
            return false;
        return true;
    });
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const stats = {
        pending: commitments.filter(c => c.status === 'PENDING').length,
        broken: commitments.filter(c => c.status === 'BROKEN').length,
        overdue: commitments.filter(c => c.status === 'PENDING' && new Date(c.promisedDate) < today).length,
        totalPending: commitments.filter(c => c.status === 'PENDING').reduce((s, c) => s + c.amount, 0),
    };
    return (<div className="p-4 md:p-5 flex flex-col gap-3 h-full overflow-hidden bg-[#f4f3ef]">
      {/* Stats */}
      <div className="kpi-scroll-row grid grid-cols-4 gap-2">
        {[
            { label: 'Active Commitments', value: stats.pending, sub: `${stats.overdue} past due`, color: 'text-blue-700', border: 'border-l-blue-500', filter: 'PENDING' },
            { label: 'Total Committed', value: formatCurrency(stats.totalPending), sub: 'pending amount', color: 'text-gray-800', border: 'border-l-gray-400', filter: '' },
            { label: 'Broken', value: stats.broken, sub: 'needs follow-up', color: 'text-red-700', border: 'border-l-red-500', filter: 'BROKEN' },
            { label: 'Past Due Date', value: stats.overdue, sub: 'of pending', color: 'text-amber-700', border: 'border-l-amber-500', filter: 'overdue' },
        ].map((s) => {
            const isActive = localFilter === s.filter && s.filter !== '';
            return (<div key={s.label} onClick={() => s.filter !== undefined ? setLocalFilter(localFilter === s.filter ? '' : s.filter) : undefined} className={`border border-[#e0ddd4] border-l-4 ${s.border} rounded-lg px-3 py-2.5 ${s.filter !== undefined ? 'cursor-pointer hover:shadow-sm' : ''} transition-all ${isActive ? 'bg-[#1b4f99] border-l-[#1b4f99] border-[#1b4f99]' : 'bg-white'}`}>
            <p className={`text-[10px] font-semibold uppercase tracking-[0.07em] mb-1 ${isActive ? 'text-white/80' : 'text-gray-400'}`}>{s.label}</p>
            <p className={`text-[15px] font-semibold tabular-nums ${isActive ? 'text-white' : s.color}`}>{s.value}</p>
            <p className={`text-[10.5px] mt-0.5 ${isActive ? 'text-white/70' : 'text-gray-400'}`}>{s.sub}</p>
          </div>);
        })}
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 bg-white border border-[#e0ddd4] rounded-lg px-3 py-2 shadow-sm">
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/>
          </svg>
          <input type="text" placeholder="Search customer or invoice…" value={search} onChange={(e) => setSearch(e.target.value)} className={`pl-8 pr-3 py-1.5 border rounded-full text-[12.5px] w-52 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-gray-300'}`}/>
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <span className="text-[12px] text-gray-400">{filtered.length} records</span>
          <button onClick={handleExport} className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-700 rounded-lg text-[12px] font-medium transition-colors">
            <svg className="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/>
            </svg>
            Export
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-lg border border-[#e0ddd4] overflow-hidden shadow-sm flex-1 min-h-0">
        <div className="overflow-x-auto overflow-y-auto h-full">
          <table className="w-full text-[13px] min-w-[700px]">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
                <th onClick={() => handleSort('customer')} className={`text-left px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'customer' ? 'text-gray-800' : 'text-gray-500'}`}>Customer<SortIcon col="customer"/></th>
                <th onClick={() => handleSort('invoice')} className={`text-left px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'invoice' ? 'text-gray-800' : 'text-gray-500'}`}>Invoice<SortIcon col="invoice"/></th>
                <th onClick={() => handleSort('amount')} className={`text-right px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'amount' ? 'text-gray-800' : 'text-gray-500'}`}>Committed Amt<SortIcon col="amount"/></th>
                <th onClick={() => handleSort('promisedDate')} className={`text-center px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'promisedDate' ? 'text-gray-800' : 'text-gray-500'}`}>Promise Date<SortIcon col="promisedDate"/></th>
                <th onClick={() => handleSort('committedBy')} className={`text-left px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'committedBy' ? 'text-gray-800' : 'text-gray-500'}`}>Committed By<SortIcon col="committedBy"/></th>
                <th onClick={() => handleSort('status')} className={`text-center px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'status' ? 'text-gray-800' : 'text-gray-500'}`}>Status<SortIcon col="status"/></th>
                <th className="text-left px-3 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Note</th>
                <th className="text-right px-3 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? Array.from({ length: 5 }).map((_, i) => (<tr key={i} className="animate-pulse"><td colSpan={8} className="px-3 py-3"><div className="h-4 bg-gray-200 rounded w-full"/></td></tr>)) : filtered.length === 0 ? (<tr>
                  <td colSpan={8} className="text-center py-16">
                    <div className="text-gray-400">
                      <svg className="w-10 h-10 mx-auto mb-3 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/>
                      </svg>
                      <p className="text-[13px] font-medium">No commitments found</p>
                      <p className="text-[12px] mt-1 text-gray-400">Record commitments from the dashboard</p>
                    </div>
                  </td>
                </tr>) : filtered.map((c) => {
            const isPastDue = c.status === 'PENDING' && new Date(c.promisedDate) < today;
            return (<tr key={c.id} className={`hover:bg-[#fafaf7] transition-colors ${isPastDue ? 'bg-amber-50/40' : ''}`}>
                    <td className="px-3 py-2.5 font-semibold text-gray-900">{(c.customer?.name || c.customerName || 'Customer unavailable')}</td>
                    <td className="px-3 py-2.5">
                      {c.invoice ? (<span className="font-mono text-[11.5px] text-blue-700 bg-blue-50/60 px-1.5 py-0.5 rounded border border-blue-100">{c.invoice.invoiceNumber}</span>) : (<span className="text-gray-300 text-[12px]">—</span>)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-gray-900 tabular-nums">{formatCurrency(c.amount)}</td>
                    <td className="px-3 py-2.5 text-center">
                      <span className={`text-[12px] font-medium ${isPastDue ? 'text-red-600 font-semibold' : 'text-gray-600'}`}>
                        {isPastDue && '⚠ '}{formatDate(c.promisedDate)}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-gray-600 text-[12.5px]">{c.committedBy || <span className="text-gray-300">—</span>}</td>
                    <td className="px-3 py-2.5 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${STATUS_CONFIG[c.status].cls}`}>
                        {STATUS_CONFIG[c.status].label}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-gray-500 text-[12px] max-w-[180px] truncate">{c.note || <span className="text-gray-300">—</span>}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center justify-end gap-1">
                        {c.status === 'PENDING' && (<>
                            <button onClick={() => updateStatus(c.id, 'FULFILLED')} disabled={updatingId === c.id} className="px-2 py-1 text-[11px] bg-green-600 hover:bg-green-700 text-white rounded disabled:opacity-60">
                              Fulfilled
                            </button>
                            <button onClick={() => updateStatus(c.id, 'BROKEN')} disabled={updatingId === c.id} className="px-2 py-1 text-[11px] border border-red-200 text-red-600 rounded hover:bg-red-50 disabled:opacity-60">
                              Broken
                            </button>
                          </>)}
                        {c.status === 'BROKEN' && (<button onClick={() => updateStatus(c.id, 'PENDING')} disabled={updatingId === c.id} className="px-2 py-1 text-[11px] border border-blue-200 text-blue-600 rounded hover:bg-blue-50 disabled:opacity-60">
                            Reopen
                          </button>)}
                      </div>
                    </td>
                  </tr>);
        })}
            </tbody>
          </table>
        </div>
      </div>
    </div>);
}
