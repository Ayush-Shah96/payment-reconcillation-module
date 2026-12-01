'use client';
import { useEffect, useState, useCallback, useRef } from 'react';
import { useDebounce } from '@/lib/useDebounce';
import { formatCurrency, formatDate } from '@/lib/utils';
import { fetchJson } from '@/lib/http';
import { exportToExcel } from '@/lib/excel';
import { useToast } from '@/lib/toast';
import { useUnsavedWarning } from '@/hooks/useUnsavedWarning';
import { CustomerCombobox } from '@/components/CustomerCombobox';
const SOURCE_CONFIG = {
    MANUAL: { label: 'Manual', cls: 'bg-blue-50 text-blue-700 border border-blue-200' },
    SNAPSHOT_INFERRED: { label: 'Inferred', cls: 'bg-amber-50 text-amber-700 border border-amber-200' },
    FILE_UPLOAD: { label: 'Imported', cls: 'bg-purple-50 text-purple-700 border border-purple-200' },
};
export default function PaymentsPage() {
    const [payments, setPayments] = useState([]);
    const [invoices, setInvoices] = useState([]);
    const [loading, setLoading] = useState(true);
    const [showForm, setShowForm] = useState(false);
    const [selectedCustomerId, setSelectedCustomerId] = useState('');
    const [form, setForm] = useState({ invoiceId: '', amount: '', paymentDate: new Date().toISOString().split('T')[0], note: '' });
    const defaultDate = new Date().toISOString().split('T')[0];
    const [saving, setSaving] = useState(false);
    const [search, setSearch] = useState('');
    const debouncedSearch = useDebounce(search, 400);
    const [localSourceFilter, setLocalSourceFilter] = useState('');
    const [sortKey, setSortKey] = useState('paymentDate');
    const [sortDir, setSortDir] = useState('desc');
    const [confirmId, setConfirmId] = useState(null);
    const [deleting, setDeleting] = useState(null);
    const [dupWarning, setDupWarning] = useState(false);
    const [selectedPaymentIds, setSelectedPaymentIds] = useState(new Set());
    const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
    const [bulkDeleting, setBulkDeleting] = useState(null);
    const [page, setPage] = useState(1);
    const [total, setTotal] = useState(0);
    const [summary, setSummary] = useState({ totalReceived: 0, manualCount: 0, inferredCount: 0, importedCount: 0 });
    const fileRef = useRef(null);
    const sentinelRef = useRef(null);
    const loadingRef = useRef(false);
    const pageRef = useRef(page);
    const totalPagesRef = useRef(1);
    const genRef = useRef(0);
    const { toast, toastWithUndo } = useToast();
    useUnsavedWarning(showForm);
    const loadPayments = useCallback(async (p = 1, q = search, sk = sortKey, sd = sortDir) => {
        const gen = genRef.current;
        setLoading(true);
        loadingRef.current = true;
        const params = new URLSearchParams();
        if (q)
            params.set('search', q);
        params.set('sortKey', sk);
        params.set('sortDir', sd);
        params.set('page', String(p));
        params.set('pageSize', '50000');
        const res = await fetch(`/api/payments?${params}`);
        if (gen !== genRef.current)
            return;
        if (res.ok) {
            const data = await res.json();
            const pmts = Array.isArray(data.payments) ? data.payments : [];
            setPayments(prev => p <= 1 ? pmts : [...prev, ...pmts]);
            setTotal(data.total);
            setPage(data.page);
            totalPagesRef.current = data.totalPages;
            setSummary({ totalReceived: Number(data.summary?.totalReceived ?? 0), manualCount: Number(data.summary?.manualCount ?? 0), inferredCount: Number(data.summary?.inferredCount ?? 0), importedCount: Number(data.summary?.importedCount ?? 0) });
        }
        setLoading(false);
        loadingRef.current = false;
    }, [sortKey, sortDir]);
    useEffect(() => {
        loadPayments(1, debouncedSearch);
        fetchJson('/api/invoices?page=1&pageSize=5000&includePayments=false', undefined, { invoices: [], total: 0 }).then(d => setInvoices(d.invoices || []));
    }, [loadPayments, debouncedSearch]);
    useEffect(() => { pageRef.current = page; }, [page]);
    useEffect(() => {
        const sentinel = sentinelRef.current;
        if (!sentinel)
            return;
        const observer = new IntersectionObserver(entries => {
            if (entries[0].isIntersecting && pageRef.current < totalPagesRef.current && !loadingRef.current) {
                loadPayments(pageRef.current + 1);
            }
        }, { threshold: 0.1 });
        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [loadPayments]);
    // Derived: unique customers from unpaid invoices
    const customers = Array.from(new Map(invoices.filter(inv => inv?.customer?.id).map((inv) => [inv.customer.id, inv.customer])).values()).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    const invoicesForCustomer = invoices.filter((inv) => inv?.customer?.id === selectedCustomerId);
    function handleCustomerChange(customerId) {
        setSelectedCustomerId(customerId);
        setForm((prev) => ({ ...prev, invoiceId: '', amount: '' }));
    }
    function handleInvoiceChange(invoiceId) {
        const inv = invoices.find((i) => i.id === invoiceId);
        setForm((prev) => ({ ...prev, invoiceId, amount: inv ? inv.outstandingAmount.toFixed(2) : prev.amount }));
    }
    async function handleFileUpload(file) {
        const fd = new FormData();
        fd.append('file', file);
        await fetch('/api/upload?type=payments', { method: 'POST', body: fd });
        loadPayments(1);
    }
    function checkDuplicate() {
        if (!form.invoiceId || !form.amount || !form.paymentDate)
            return false;
        return payments.some((p) => (p.invoice?.invoiceNumber || p.invoiceNumber) === invoices.find((i) => i.id === form.invoiceId)?.invoiceNumber &&
            p.amount === parseFloat(form.amount) &&
            p.paymentDate.startsWith(form.paymentDate));
    }
    async function handleSaveFifo() {
        if (!selectedCustomerId || !form.amount || !form.paymentDate) {
            toast('Select customer and enter amount', 'error');
            return;
        }
        setSaving(true);
        let remaining = parseFloat(form.amount);
        const fifoInvoices = [...invoicesForCustomer].sort((a, b) => {
            const aDate = a.dueDate ? new Date(a.dueDate).getTime() : 0;
            const bDate = b.dueDate ? new Date(b.dueDate).getTime() : 0;
            return aDate - bDate;
        });
        let anyApplied = false;
        for (const inv of fifoInvoices) {
            if (remaining <= 0)
                break;
            const apply = Math.min(remaining, inv.outstandingAmount);
            await fetch('/api/payments', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ invoiceId: inv.id, amount: apply, paymentDate: form.paymentDate, note: form.note || 'FIFO allocation' }),
            });
            remaining -= apply;
            anyApplied = true;
        }
        if (!anyApplied) {
            setSaving(false);
            toast('No invoices to allocate to', 'error');
            return;
        }
        setShowForm(false);
        setSelectedCustomerId('');
        setDupWarning(false);
        setForm({ invoiceId: '', amount: '', paymentDate: new Date().toISOString().split('T')[0], note: '' });
        toast(`Payment split across invoices (FIFO)${remaining > 0 ? ` — ₹${remaining.toFixed(2)} unallocated` : ''}`);
        await loadPayments(1);
        // Reload invoices too so customer totals are fresh
        const invRes = await fetchJson('/api/invoices?page=1&pageSize=5000&includePayments=false', undefined, { invoices: [], total: 0 });
        setInvoices(invRes.invoices || []);
        setSaving(false);
    }
    async function handleSave(forceSave = false) {
        if (!form.invoiceId || !form.amount || !form.paymentDate) {
            toast('Fill all required fields', 'error');
            return;
        }
        if (!forceSave && checkDuplicate()) {
            setDupWarning(true);
            return;
        }
        setDupWarning(false);
        setSaving(true);
        await fetch('/api/payments', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...form, amount: parseFloat(form.amount) }),
        });
        setSaving(false);
        setShowForm(false);
        setSelectedCustomerId('');
        const savedForm = { ...form };
        setForm({ invoiceId: '', amount: '', paymentDate: new Date().toISOString().split('T')[0], note: '' });
        loadPayments(1);
        toastWithUndo('Payment recorded', async () => {
            const res = await fetch(`/api/payments?invoiceId=${savedForm.invoiceId}`);
            if (res.ok) {
                const data = await res.json();
                const match = data.payments.find(p => Math.abs(p.amount - parseFloat(savedForm.amount)) < 0.01);
                if (match) {
                    await fetch(`/api/payments?id=${match.id}`, { method: 'DELETE' });
                    loadPayments(1);
                    toast('Payment undone');
                }
            }
        });
    }
    async function handleDelete(id) {
        const payment = payments.find(p => p.id === id);
        setDeleting(id);
        await fetch(`/api/payments?id=${id}`, { method: 'DELETE' });
        setDeleting(null);
        setConfirmId(null);
        loadPayments(page);
        if (payment) {
            toastWithUndo(`Payment of ${formatCurrency(payment.amount)} deleted`, async () => {
                await fetch('/api/payments', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ invoiceId: payment.invoiceId || '', amount: payment.amount, paymentDate: payment.paymentDate.split('T')[0], note: payment.note || '' }),
                });
                loadPayments(page);
            });
        }
        else {
            toast('Payment deleted', 'info');
        }
    }
    async function handleBulkDelete() {
        setConfirmBulkDelete(false);
        const ids = [...selectedPaymentIds];
        setBulkDeleting({ total: ids.length, done: 0 });
        const res = await fetch('/api/payments', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids }),
        });
        setBulkDeleting(null);
        setSelectedPaymentIds(new Set());
        loadPayments(page);
        if (res.ok)
            toast(`Deleted ${ids.length} payment(s)`);
        else
            toast('Failed to delete some payments', 'error');
    }
    const displayPayments = localSourceFilter
        ? payments.filter(p => p.source === localSourceFilter)
        : payments;
    function handleSearch(val) {
        genRef.current++;
        setSearch(val);
        setPage(1);
        setPayments([]);
    }
    function handleSort(key) {
        const nextDir = sortKey === key ? (sortDir === 'asc' ? 'desc' : 'asc') : 'desc';
        setSortKey(key);
        setSortDir(nextDir);
        genRef.current++;
        setPage(1);
        setPayments([]);
    }
    function SortIcon({ col }) {
        if (sortKey !== col)
            return <span className="text-gray-300 ml-0.5 text-[10px]">↕</span>;
        return <span className="text-[#1b4f99] ml-0.5 font-bold text-[10px]">{sortDir === 'asc' ? '↑' : '↓'}</span>;
    }
    const inp = 'w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white';
    return (<div className="p-4 md:p-5 flex flex-col gap-3 h-full overflow-hidden bg-[#f4f3ef]">
      {/* Summary stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {[
            { label: 'Total Received', value: formatCurrency(summary.totalReceived), sub: `${total} records`, color: 'text-green-700', border: 'border-l-green-500', filter: '' },
            { label: 'Manual Payments', value: summary.manualCount.toString(), sub: 'recorded by team', color: 'text-blue-700', border: 'border-l-blue-500', filter: 'MANUAL' },
            { label: 'Inferred from Upload', value: summary.inferredCount.toString(), sub: 'auto-detected', color: 'text-amber-700', border: 'border-l-amber-400', filter: 'SNAPSHOT_INFERRED' },
            { label: 'Imported', value: summary.importedCount.toString(), sub: 'from payment file', color: 'text-purple-700', border: 'border-l-purple-500', filter: 'FILE_UPLOAD' },
        ].map((s) => {
            const isActive = localSourceFilter === s.filter && s.filter !== '';
            return (<div key={s.label} onClick={() => s.filter !== undefined ? setLocalSourceFilter(localSourceFilter === s.filter ? '' : s.filter) : undefined} className={`border border-[#e0ddd4] border-l-4 ${s.border} rounded-lg px-3 py-2.5 ${s.filter !== undefined ? 'cursor-pointer hover:shadow-sm' : ''} transition-all ${isActive ? 'bg-[#1b4f99] border-l-[#1b4f99] border-[#1b4f99]' : 'bg-white'}`}>
            <p className={`text-[9.5px] font-semibold uppercase tracking-[0.07em] mb-1 ${isActive ? 'text-white/80' : 'text-gray-400'}`}>{s.label}</p>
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
          <input type="text" placeholder="Search customer or invoice…" value={search} onChange={(e) => handleSearch(e.target.value)} className={`pl-8 pr-3 py-1.5 border rounded-full text-[12.5px] w-52 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-[#c5c2ae]'}`}/>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <span className="text-[12px] text-gray-400">{total} records</span>
          <button onClick={() => exportToExcel(displayPayments.map((p) => ({
            'Customer': p.invoice?.customer?.name || p.customerName || '—', 'Invoice No': p.invoice?.invoiceNumber || p.invoiceNumber || '—',
            'Amount': p.amount, 'Payment Date': formatDate(p.paymentDate) || '',
            'Source': SOURCE_CONFIG[p.source]?.label || p.source, 'Note': p.note || '',
        })), 'Payments', 'Payments')} className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-700 rounded-lg text-[12px] font-medium transition-colors">
            <svg className="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/>
            </svg>
            Export
          </button>
          <button onClick={() => fileRef.current?.click()} className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-700 rounded-lg text-[12px] font-medium transition-colors">
            <svg className="w-3.5 h-3.5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/>
            </svg>
            Import
          </button>
          <button onClick={() => setShowForm(true)} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] text-white rounded-lg text-[12px] font-medium transition-colors">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/>
            </svg>
            Record Payment
          </button>
        </div>
      </div>

      {/* Add Payment Form */}
      {showForm && (<div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-gray-900 text-[14px]">Record Payment</h3>
            <button onClick={() => { setShowForm(false); setDupWarning(false); }} title="Close form" className="text-gray-400 hover:text-gray-600 text-xl leading-none w-7 h-7 flex items-center justify-center rounded-md hover:bg-gray-100">&times;</button>
          </div>

          {dupWarning && (<div className="mb-4 bg-amber-50 border border-amber-300 rounded-lg px-4 py-3 text-[12.5px] text-amber-800">
              <p className="font-semibold mb-1">⚠ Possible duplicate payment detected</p>
              <p>A payment with the same invoice, amount, and date already exists. Do you still want to record it?</p>
              <div className="flex gap-2 mt-2">
                <button onClick={() => setDupWarning(false)} className="px-3 py-1.5 border border-amber-400 rounded-md text-[12px] hover:bg-amber-100">Cancel</button>
                <button onClick={() => handleSave(true)} className="px-3 py-1.5 bg-amber-600 text-white rounded-md text-[12px] hover:bg-amber-700">Record Anyway</button>
              </div>
            </div>)}

          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <CustomerCombobox customers={customers} value={selectedCustomerId} onChange={handleCustomerChange} label="Customer" placeholder="Type to search…"/>
            </div>

            <div className="col-span-2">
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Invoice</label>
              <select value={form.invoiceId} onChange={(e) => handleInvoiceChange(e.target.value)} disabled={!selectedCustomerId} className={inp + (!selectedCustomerId ? ' opacity-50 cursor-not-allowed' : '')}>
                <option value="">{selectedCustomerId ? '— Select Invoice (amount auto-fills) —' : '— Select a customer first —'}</option>
                {invoicesForCustomer.map((inv) => (<option key={inv.id} value={inv.id}>
                    {inv.invoiceNumber} — {formatCurrency(inv.outstandingAmount)} outstanding
                  </option>))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Amount (₹)</label>
              <input type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className={inp} placeholder="0.00"/>
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Payment Date</label>
              <input type="date" value={form.paymentDate} onChange={(e) => setForm({ ...form, paymentDate: e.target.value })} className={inp}/>
            </div>
            <div className="col-span-2">
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Note / Reference (optional)</label>
              <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} className={inp} placeholder="Transaction reference, cheque no., etc."/>
            </div>
          </div>
          <div className="flex gap-2 pt-3 flex-wrap">
            <button onClick={() => { setShowForm(false); setDupWarning(false); }} className="px-4 py-2 text-[12.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Cancel</button>
            {selectedCustomerId && !form.invoiceId && invoicesForCustomer.length > 1 && form.amount && (<button onClick={handleSaveFifo} disabled={saving} title="Allocate this amount across invoices oldest-first" className="px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-[12.5px] font-medium rounded-lg flex items-center gap-1.5">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7"/></svg>
                Apply FIFO
              </button>)}
            <button onClick={() => handleSave()} disabled={saving || !form.invoiceId} className="px-5 py-2 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[12.5px] font-medium rounded-lg">
              {saving ? 'Saving…' : 'Save Payment'}
            </button>
          </div>
        </div>)}

      {/* Inferred payments info */}
      {summary.inferredCount > 0 && (<div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-2.5 flex items-center gap-2 text-[12px] text-amber-700">
          <svg className="w-4 h-4 text-amber-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
          <span><strong>{summary.inferredCount} inferred payments</strong> were auto-detected when outstanding amounts decreased across uploads. Review and delete any that are incorrect.</span>
        </div>)}

      {/* Table */}
      <div className="bg-white border border-[#e0ddd4] rounded-xl overflow-hidden shadow-sm flex-1 min-h-0">
        <div className="overflow-x-auto overflow-y-auto h-full">
          <table className="w-full text-[13px] min-w-[800px]">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
                <th className="px-2 py-2.5 w-8">
                  <input type="checkbox" checked={selectedPaymentIds.size === payments.length && payments.length > 0} onChange={e => {
            if (e.target.checked)
                setSelectedPaymentIds(new Set(payments.map(p => p.id)));
            else
                setSelectedPaymentIds(new Set());
        }} className="cursor-pointer"/>
                </th>
                <th onClick={() => handleSort('customer')} className={`text-left px-4 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'customer' ? 'text-gray-800' : 'text-gray-500'}`}>Customer<SortIcon col="customer"/></th>
                <th onClick={() => handleSort('invoiceNumber')} className={`text-left px-4 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'invoiceNumber' ? 'text-gray-800' : 'text-gray-500'}`}>Invoice No<SortIcon col="invoiceNumber"/></th>
                <th onClick={() => handleSort('amount')} className={`text-right px-4 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'amount' ? 'text-gray-800' : 'text-gray-500'}`}>Amount<SortIcon col="amount"/></th>
                <th onClick={() => handleSort('paymentDate')} className={`text-center px-4 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'paymentDate' ? 'text-gray-800' : 'text-gray-500'}`}>Payment Date<SortIcon col="paymentDate"/></th>
                <th onClick={() => handleSort('source')} className={`text-center px-4 py-2.5 text-[10px] font-semibold uppercase tracking-[0.07em] cursor-pointer select-none hover:text-gray-800 transition-colors ${sortKey === 'source' ? 'text-gray-800' : 'text-gray-500'}`}>Source<SortIcon col="source"/></th>
                <th className="text-left px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Note</th>
                <th className="px-4 py-2.5"></th>
              </tr>
              {selectedPaymentIds.size > 0 && (<tr className="bg-red-50">
                  <td colSpan={8} className="px-4 py-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[12px] text-red-700">{selectedPaymentIds.size} selected</span>
                      <button onClick={() => setConfirmBulkDelete(true)} className="px-3 py-1 text-[11.5px] bg-red-600 text-white rounded-lg hover:bg-red-700">Delete Selected</button>
                      <button onClick={() => setSelectedPaymentIds(new Set())} className="px-3 py-1 text-[11.5px] border border-gray-300 text-gray-600 rounded-lg hover:bg-gray-100">Clear</button>
                    </div>
                  </td>
                </tr>)}
            </thead>
            <tbody className="divide-y divide-[#f0efe9]">
              {loading && payments.length === 0 ? (Array.from({ length: 6 }).map((_, i) => (<tr key={i} className="animate-pulse">
                    <td className="px-2 py-2.5"><div className="h-3 w-4 bg-gray-200 rounded"/></td>
                    <td className="px-4 py-2.5"><div className="h-3 bg-gray-200 rounded w-32"/></td>
                    <td className="px-4 py-2.5"><div className="h-3 bg-gray-200 rounded w-24"/></td>
                    <td className="px-4 py-2.5"><div className="h-3 bg-gray-200 rounded w-20 ml-auto"/></td>
                    <td className="px-4 py-2.5"><div className="h-3 bg-gray-200 rounded w-24 mx-auto"/></td>
                    <td className="px-4 py-2.5"><div className="h-5 bg-gray-200 rounded-full w-16 mx-auto"/></td>
                    <td className="px-4 py-2.5"><div className="h-3 bg-gray-200 rounded w-32"/></td>
                    <td className="px-4 py-2.5"><div className="h-6 bg-gray-200 rounded w-12 ml-auto"/></td>
                  </tr>))) : displayPayments.length === 0 ? (<tr>
                  <td colSpan={8} className="text-center py-16">
                    <div className="text-gray-400">
                      <svg className="w-10 h-10 mx-auto mb-3 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z"/>
                      </svg>
                      <p className="text-[13px] font-medium text-gray-600">No payments recorded yet</p>
                      <p className="text-[12px] mt-1">Payments are recorded when invoices are marked as paid, inferred from uploads, or entered manually.</p>
                    </div>
                  </td>
                </tr>) : displayPayments.map((p) => (<tr key={p.id} className={`hover:bg-[#fafaf7] transition-colors ${confirmId === p.id ? 'bg-red-50' : ''} ${selectedPaymentIds.has(p.id) ? 'bg-blue-50/40' : ''}`}>
                  <td className="px-2 py-2.5">
                    <input type="checkbox" checked={selectedPaymentIds.has(p.id)} onChange={() => {
                const next = new Set(selectedPaymentIds);
                next.has(p.id) ? next.delete(p.id) : next.add(p.id);
                setSelectedPaymentIds(next);
            }} className="cursor-pointer"/>
                  </td>
                  <td className="px-4 py-2.5 font-semibold text-gray-900">{p.invoice?.customer?.name || p.customerName || '—'}</td>
                  <td className="px-4 py-2.5 font-mono text-[11.5px] text-[#1b4f99] bg-blue-50/20">{p.invoice?.invoiceNumber || p.invoiceNumber || '—'}</td>
                  <td className="px-4 py-2.5 text-right font-semibold text-green-700 tabular-nums">{formatCurrency(p.amount)}</td>
                  <td className="px-4 py-2.5 text-center text-gray-600 text-[12.5px]">{formatDate(p.paymentDate)}</td>
                  <td className="px-4 py-2.5 text-center">
                    <span className={`text-[10.5px] px-2 py-0.5 rounded-full font-semibold ${SOURCE_CONFIG[p.source]?.cls || 'bg-gray-100 text-gray-600'}`}>
                      {SOURCE_CONFIG[p.source]?.label || p.source}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-gray-500 text-[12px] max-w-[200px] truncate">{p.note || <span className="text-gray-300">—</span>}</td>
                  <td className="px-4 py-2.5 text-right">
                    {confirmId === p.id ? (<div className="flex justify-end gap-1.5">
                        <button onClick={() => setConfirmId(null)} className="px-2 py-1 text-[11px] border border-gray-300 rounded hover:bg-gray-50 text-gray-600">Cancel</button>
                        <button onClick={() => handleDelete(p.id)} disabled={deleting === p.id} className="px-2 py-1 text-[11px] bg-red-600 text-white rounded disabled:opacity-60">
                          {deleting === p.id ? '…' : 'Delete'}
                        </button>
                      </div>) : (<button onClick={() => setConfirmId(p.id)} className="px-2.5 py-1 text-[11px] border border-red-200 text-red-600 rounded-md hover:bg-red-50 transition-colors">Delete</button>)}
                  </td>
                </tr>))}
            </tbody>
          </table>
          <div ref={sentinelRef} className="h-4"/>
          {loading && payments.length > 0 && (<div className="text-center py-4 text-gray-400 text-[12px]">Loading more…</div>)}
          {!loading && payments.length > 0 && payments.length < total && (<div className="text-center py-2 text-[11px] text-amber-600 font-medium">
              Showing {payments.length} of {total} records — scroll down or refine filters to see more
            </div>)}
        </div>
      </div>

      {/* Bulk delete confirmation modal */}
      {confirmBulkDelete && (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={() => setConfirmBulkDelete(false)}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm p-5" onClick={e => e.stopPropagation()}>
            <h3 className="font-semibold text-gray-900 text-[14px] mb-2">Delete {selectedPaymentIds.size} payment(s)?</h3>
            <p className="text-[12.5px] text-gray-500 mb-4">This action cannot be undone. The payments will be permanently removed and invoice outstanding amounts will be recalculated.</p>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setConfirmBulkDelete(false)} className="px-4 py-2 text-[12.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Cancel</button>
              <button onClick={handleBulkDelete} className="px-4 py-2 text-[12.5px] bg-red-600 hover:bg-red-700 text-white rounded-lg font-medium">Delete</button>
            </div>
          </div>
        </div>)}

      {/* Bulk delete progress overlay */}
      {bulkDeleting && (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm p-6 text-center">
            <svg className="w-10 h-10 mx-auto mb-3 animate-spin text-[#1b4f99]" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
            </svg>
            <h3 className="font-semibold text-gray-900 text-[14px] mb-1">Processing…</h3>
            <p className="text-[12.5px] text-gray-500">Deleting {bulkDeleting.total} payment{bulkDeleting.total > 1 ? 's' : ''}</p>
          </div>
        </div>)}

      <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) {
        handleFileUpload(f);
        e.target.value = '';
    } }}/>
    </div>);
}
