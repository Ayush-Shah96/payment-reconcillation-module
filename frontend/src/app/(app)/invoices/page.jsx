'use client';
import { useEffect, useState, useCallback } from 'react';
import { useDebounce } from '@/lib/useDebounce';
import { formatCurrency, formatDate, agingBadgeColor } from '@/lib/utils';
import { exportToExcel } from '@/lib/excel';
import { confirmMarkPaid } from '@/lib/confirmMarkPaid';
export default function InvoicesPage() {
    const [invoices, setInvoices] = useState([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [localFilter, setLocalFilter] = useState('');
    const [sortKey, setSortKey] = useState('daysOverdue');
    const [sortDir, setSortDir] = useState('desc');
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [total, setTotal] = useState(0);
    const [selectedIds, setSelectedIds] = useState(new Set());
    const debouncedSearch = useDebounce(search, 300);
    const load = useCallback(async (p = page, sk = sortKey, sd = sortDir) => {
        setLoading(true);
        const params = new URLSearchParams();
        if (debouncedSearch)
            params.set('search', debouncedSearch);
        params.set('sortKey', sk);
        params.set('sortDir', sd);
        params.set('page', String(p));
        params.set('pageSize', '5000');
        params.set('includePayments', 'false');
        const res = await fetch(`/api/invoices?${params}`);
        if (res.ok) {
            const data = await res.json();
            setInvoices(Array.isArray(data.invoices) ? data.invoices : []);
            setTotal(data.total);
            setPage(data.page);
            setTotalPages(data.totalPages);
        }
        setLoading(false);
    }, [page, debouncedSearch, sortKey, sortDir]);
    useEffect(() => { load(); }, [load]);
    async function markPaid(id, isPaid) {
        await fetch('/api/invoices', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, isPaid }),
        });
        load();
    }
    const allSelected = invoices.length > 0 && invoices.every((inv) => selectedIds.has(inv.id));
    const someSelected = invoices.some((inv) => selectedIds.has(inv.id));
    function toggleSelect(id) {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id))
                next.delete(id);
            else
                next.add(id);
            return next;
        });
    }
    function toggleSelectAll() {
        if (allSelected) {
            setSelectedIds(new Set());
        }
        else {
            setSelectedIds(new Set(invoices.map((inv) => inv.id)));
        }
    }
    async function bulkMarkPaid() {
        if (!confirmMarkPaid({ count: selectedIds.size }))
            return;
        await fetch('/api/invoices', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [...selectedIds], isPaid: true }),
        });
        setSelectedIds(new Set());
        load();
    }
    async function bulkMarkUnpaid() {
        await fetch('/api/invoices', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [...selectedIds], isPaid: false }),
        });
        setSelectedIds(new Set());
        load();
    }
    function handleSort(key) {
        const nextDir = sortKey === key ? (sortDir === 'asc' ? 'desc' : 'asc') : 'desc';
        setSortKey(key);
        setSortDir(nextDir);
        setPage(1);
    }
    function handleSearch(val) {
        setSearch(val);
        setPage(1);
    }
    const displayInvoices = localFilter
        ? invoices.filter(i => {
            if (localFilter === 'overdue')
                return !i.isPaid && i.daysOverdue >= 0;
            if (localFilter === 'not_due')
                return !i.isPaid && i.daysOverdue < 0;
            if (localFilter === 'paid')
                return i.isPaid;
            if (localFilter === 'outstanding')
                return !i.isPaid;
            return true;
        })
        : invoices;
    const overdueCount = invoices.filter((i) => !i.isPaid && i.daysOverdue >= 0).length;
    const notDueCount = invoices.filter((i) => !i.isPaid && i.daysOverdue < 0).length;
    const totalOutstanding = invoices.filter((i) => !i.isPaid).reduce((s, i) => s + i.outstandingAmount, 0);
    function handleExport() {
        exportToExcel(displayInvoices.map((inv) => ({
            'Customer': inv.customer?.name || inv.customerName || '—',
            'Invoice No': inv.invoiceNumber,
            'Invoice Date': formatDate(inv.invoiceDate) || '',
            'Due Date': formatDate(inv.dueDate) || '',
            'Invoice Amount': inv.invoiceAmount,
            'Outstanding Amount': inv.outstandingAmount,
            'Days Overdue': inv.daysOverdue,
            'Status': inv.isPaid ? 'Paid' : inv.daysOverdue >= 0 ? 'Overdue' : 'Not Due',
            'Note': inv.note || '',
        })), 'Invoices', 'Invoices');
    }
    function SortIcon({ col }) {
        if (sortKey !== col)
            return <span className="text-gray-300 ml-0.5 text-[10px]">↕</span>;
        return <span className="text-[#1b4f99] ml-0.5 font-bold text-[10px]">{sortDir === 'asc' ? '↑' : '↓'}</span>;
    }
    return (<div className="p-4 md:p-5 flex flex-col gap-3 h-full overflow-hidden bg-[#f4f3ef]">
      {/* Summary bar */}
      {loading && invoices.length === 0 ? (<div className="kpi-scroll-row grid grid-cols-3 gap-3">
          {Array.from({ length: 3 }).map((_, i) => (<div key={i} className="bg-white border border-gray-200 border-l-4 border-l-gray-300 rounded-lg px-4 py-3 animate-pulse">
              <div className="h-2.5 bg-gray-200 rounded w-16 mb-2"/>
              <div className="h-4 bg-gray-200 rounded w-20"/>
            </div>))}
        </div>) : (<div className="kpi-scroll-row grid grid-cols-3 gap-3">
          {[
                { label: 'Total Invoices', value: total.toString(), cls: 'text-gray-800', border: 'border-l-gray-400', filter: '' },
                { label: 'Overdue', value: overdueCount.toString(), cls: 'text-red-600', border: 'border-l-red-500', filter: 'overdue' },
                { label: 'Outstanding', value: formatCurrency(totalOutstanding), cls: 'text-[#1b4f99]', border: 'border-l-[#1b4f99]', filter: 'outstanding' },
            ].map((s) => {
                const isActive = localFilter === s.filter && s.filter !== '';
                return (<div key={s.label} onClick={() => s.filter !== undefined ? setLocalFilter(localFilter === s.filter ? '' : s.filter) : undefined} className={`border border-[#e0ddd4] border-l-4 ${s.border} rounded-lg px-3 py-2.5 ${s.filter !== undefined ? 'cursor-pointer hover:shadow-sm' : ''} transition-all ${isActive ? 'bg-[#1b4f99] border-l-[#1b4f99] border-[#1b4f99]' : 'bg-white'}`}>
              <p className={`text-[10px] font-semibold uppercase tracking-[0.07em] mb-1 ${isActive ? 'text-white/80' : 'text-gray-400'}`}>{s.label}</p>
              <p className={`text-[16px] font-semibold tabular-nums ${isActive ? 'text-white' : s.cls}`}>{s.value}</p>
            </div>);
            })}
        </div>)}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 bg-white border border-[#e0ddd4] rounded-lg px-3 py-2.5 shadow-sm">
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/>
          </svg>
          <input type="text" placeholder="Search customer or invoice…" value={search} onChange={(e) => handleSearch(e.target.value)} className={`pl-8 pr-3 py-1.5 border rounded-full text-[12.5px] w-52 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-[#c5c2ae]'}`}/>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <span className="text-[11.5px] text-gray-400">{invoices.length} shown of {total}</span>
          <button onClick={handleExport} className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-700 rounded-lg text-[12px] font-medium transition-colors">
            <svg className="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/>
            </svg>
            Export Excel
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-[#e0ddd4] rounded-lg overflow-hidden shadow-sm flex-1 min-h-0 flex flex-col">
        <div className="overflow-x-auto overflow-y-auto flex-1 min-h-0">
          <table className="w-full text-[13px] min-w-[700px]">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
                <th className="w-8 px-3 py-2.5">
                  <input type="checkbox" checked={allSelected} ref={el => { if (el)
        el.indeterminate = someSelected && !allSelected; }} onChange={toggleSelectAll} className="w-3.5 h-3.5 rounded accent-[#1b4f99] cursor-pointer"/>
                </th>
                  <Th label="Customer" col="customer" sortKey={sortKey} onClick={() => handleSort('customer')} align="left"><SortIcon col="customer"/></Th>
                <Th label="Invoice No" col="invoiceNumber" sortKey={sortKey} onClick={() => handleSort('invoiceNumber')} align="left"><SortIcon col="invoiceNumber"/></Th>
                <th className="px-3 py-2.5 text-center text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] whitespace-nowrap">Invoice Date</th>
                <Th label="Due Date" col="dueDate" sortKey={sortKey} onClick={() => handleSort('dueDate')} align="center"><SortIcon col="dueDate"/></Th>
                <th className="px-3 py-2.5 text-right text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] whitespace-nowrap">Inv Amt</th>
                <Th label="Outstanding" col="outstandingAmount" sortKey={sortKey} onClick={() => handleSort('outstandingAmount')} align="right"><SortIcon col="outstandingAmount"/></Th>
                <Th label="Days O/D" col="daysOverdue" sortKey={sortKey} onClick={() => handleSort('daysOverdue')} align="center"><SortIcon col="daysOverdue"/></Th>
                <th className="px-3 py-2.5 text-center text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Status</th>
                <th className="px-3 py-2.5 text-right text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Action</th>
              </tr>
              {selectedIds.size > 0 && (<tr className="bg-[#18181b] text-white">
                  <td colSpan={10} className="px-3 py-2.5">
                    <div className="flex items-center gap-3">
                      <span className="text-[12.5px] font-semibold">{selectedIds.size} selected</span>
                      <button onClick={bulkMarkPaid} className="px-3 py-1 bg-white/20 hover:bg-white/30 rounded-md text-[12px] font-medium transition-colors">Mark Paid</button>
                      <button onClick={bulkMarkUnpaid} className="px-3 py-1 bg-white/20 hover:bg-white/30 rounded-md text-[12px] font-medium transition-colors">Mark Unpaid</button>
                      <button onClick={() => setSelectedIds(new Set())} className="ml-auto text-white/50 hover:text-white text-[12px] px-2 py-1 hover:bg-white/10 rounded transition-colors">✕ Clear</button>
                    </div>
                  </td>
                </tr>)}
            </thead>
            <tbody className="divide-y divide-[#f0efe9]">
              {loading ? (Array.from({ length: 5 }).map((_, i) => (<tr key={i} className="animate-pulse">
                    {Array.from({ length: 10 }).map((_, j) => (<td key={j} className="px-3 py-2.5"><div className={`h-3 bg-gray-200 rounded ${j === 0 ? 'w-4' : j === 1 ? 'w-28' : j === 2 ? 'w-20' : j === 3 ? 'w-24' : j === 4 ? 'w-16' : j === 5 ? 'w-14' : j === 6 ? 'w-16' : j === 7 ? 'w-10' : j === 8 ? 'w-14' : 'w-12'}`}/></td>))}
                  </tr>))) : displayInvoices.length === 0 ? (<tr><td colSpan={10} className="text-center py-14">
                  <div className="text-gray-400">
                    <svg className="w-10 h-10 mx-auto mb-3 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
                    </svg>
                    <p className="text-[13px] font-medium text-gray-600">No invoices match filter</p>
                  </div>
                </td></tr>) : displayInvoices.map((inv) => (<tr key={inv.id} className={`hover:bg-[#fafaf7] transition-colors ${inv.isPaid ? 'opacity-55' : ''} ${selectedIds.has(inv.id) ? 'bg-blue-50/40' : ''}`}>
                  <td className="px-3 py-2.5">
                    <input type="checkbox" checked={selectedIds.has(inv.id)} onChange={() => toggleSelect(inv.id)} className="w-3.5 h-3.5 rounded accent-[#1b4f99] cursor-pointer"/>
                  </td>
                  <td className="px-3 py-2.5 font-semibold text-gray-900">{inv.customer?.name || inv.customerName || '—'}</td>
                  <td className="px-3 py-2.5 font-mono text-[12px] text-[#1b4f99] bg-blue-50/30">{inv.invoiceNumber}</td>
                  <td className="px-3 py-2.5 text-center text-gray-500">{formatDate(inv.invoiceDate)}</td>
                  <td className="px-3 py-2.5 text-center text-gray-500">{formatDate(inv.dueDate)}</td>
                  <td className="px-3 py-2.5 text-right text-gray-700 tabular-nums">{formatCurrency(inv.invoiceAmount)}</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-gray-900 tabular-nums">{formatCurrency(inv.outstandingAmount)}</td>
                  <td className="px-3 py-2.5 text-center">
                    {inv.daysOverdue >= 0 ? (<span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${agingBadgeColor(inv.daysOverdue)}`}>{inv.daysOverdue}d</span>) : <span className="text-[11px] text-gray-300">—</span>}
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${inv.isPaid ? 'bg-green-100 text-green-700 border border-green-200'
                : inv.daysOverdue >= 0 ? 'bg-red-50 text-red-700 border border-red-200'
                    : 'bg-blue-50 text-blue-700 border border-blue-200'}`}>
                      {inv.isPaid ? 'Paid' : inv.daysOverdue >= 0 ? 'Overdue' : 'Not Due'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button onClick={() => {
                if (!inv.isPaid && !confirmMarkPaid({ invoiceNumber: inv.invoiceNumber }))
                    return;
                markPaid(inv.id, !inv.isPaid);
            }} className={`px-2.5 py-1 rounded text-[11.5px] font-medium border transition-colors ${inv.isPaid
                ? 'border-gray-200 text-gray-500 hover:bg-gray-50'
                : 'border-green-200 text-green-700 bg-green-50 hover:bg-green-100'}`}>
                      {inv.isPaid ? 'Unmark' : 'Mark Paid'}
                    </button>
                  </td>
                </tr>))}
            </tbody>
          </table>
        </div>
      </div>

      {!loading && invoices.length > 0 && invoices.length < total && (<div className="text-center py-2 text-[11px] text-amber-600 font-medium">
          Showing {invoices.length} of {total} invoices — refine filters to see more
        </div>)}
    </div>);
}
function Th({ label, col, sortKey, onClick, align, children }) {
    return (<th onClick={onClick} className={`px-3 py-2.5 text-${align} text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] cursor-pointer select-none whitespace-nowrap hover:text-gray-800 transition-colors ${sortKey === col ? 'text-gray-800' : ''}`}>
      {label}{children}
    </th>);
}
