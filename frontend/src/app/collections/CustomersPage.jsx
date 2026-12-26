'use client';
import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { useDebounce } from '@/lib/collections/useDebounce';
import { formatCurrency, agingBadgeColor, formatDate, getCustomerEmails, getCustomerCcEmails, extractEmails } from '@/lib/shared/utils';
import { safeJson } from '@/lib/shared/http';
import { exportToExcel } from '@/lib/shared/excel';
import { useToast } from '@/lib/shared/toast';
import { SkeletonCard } from '@/app/shared/SkeletonTable';
export default function CustomersPage() {
    const searchParams = useSearchParams();
    const router = useRouter();
    const [customers, setCustomers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadingFull, setLoadingFull] = useState(false);
    const [page, setPage] = useState(1);
    const [total, setTotal] = useState(0);
    const [totalPages, setTotalPages] = useState(1);
    const [summary, setSummary] = useState({ totalCustomers: 0, activeCount: 0, totalOutstanding: 0, totalOverdue: 0, snoozedCount: 0 });
    const [search, setSearch] = useState('');
    const debouncedSearch = useDebounce(search, 400);
    const [showSnoozed, setShowSnoozed] = useState(false);
    const [customerFilter, setCustomerFilter] = useState('all');
    const [locationFilter, setLocationFilter] = useState('');
    const [editing, setEditing] = useState(null);
    const [editForm, setEditForm] = useState({ toMails: [], ccMails: [], phone: '', phone2: '', note: '', name: '' });
    const [saving, setSaving] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [customerStaff, setCustomerStaff] = useState([]);
    const [fuzzyGroups, setFuzzyGroups] = useState([]);
    const [existingMerges, setExistingMerges] = useState([]);
    const [showFuzzy, setShowFuzzy] = useState(false);
    const [fuzzyLoading, setFuzzyLoading] = useState(false);
    const [showExistingMerges, setShowExistingMerges] = useState(false);
    const [mergeKeepId, setMergeKeepId] = useState({});
    const [mergeSelected, setMergeSelected] = useState({});
    const [mergeManual, setMergeManual] = useState({});
    const [merging, setMerging] = useState(null);
    const { toast } = useToast();
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [manualMergeOpen, setManualMergeOpen] = useState(false);
    const [manualMergeAll, setManualMergeAll] = useState([]);
    const [manualMergeSearchKeep, setManualMergeSearchKeep] = useState('');
    const [manualMergeSearchMerge, setManualMergeSearchMerge] = useState('');
    const [manualMergeKeepId, setManualMergeKeepId] = useState(null);
    const [manualMergeIds, setManualMergeIds] = useState(new Set());
    const [manualMerging, setManualMerging] = useState(false);
    const [sortCol, setSortCol] = useState('name');
    const [sortDir, setSortDir] = useState('asc');
    const loadingRef = useRef(false);
    const loadingFullRef = useRef(false);
    const pageRef = useRef(1);
    const totalPagesRef = useRef(1);
    const bgLoadIdRef = useRef(0);
    async function loadFuzzy() {
        setFuzzyLoading(true);
        const res = await fetch('/api/customers/merge');
        if (res.ok) {
            const data = await res.json();
            const groups = data.groups || data;
            const merges = data.existingMerges || [];
            setFuzzyGroups(Array.isArray(groups) ? groups : []);
            setExistingMerges(merges);
            const gs = Array.isArray(groups) ? groups : [];
            setMergeSelected(Object.fromEntries(gs.map((g, i) => [i, new Set(g.ids.slice(1))])));
            setMergeKeepId(Object.fromEntries(gs.map((g, i) => [i, g.ids[0]])));
        }
        setFuzzyLoading(false);
        setShowFuzzy(true);
    }
    async function executeMerge(groupIdx) {
        const keepId = mergeKeepId[groupIdx];
        const mergeIds = [...(mergeSelected[groupIdx] || [])].filter(id => id !== keepId);
        if (!keepId || !mergeIds.length)
            return;
        setMerging(groupIdx);
        const res = await fetch('/api/customers/merge', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keepId, mergeIds }),
        });
        setMerging(null);
        if (!res.ok) {
            const d = await safeJson(res, {});
            toast(d.error || 'Merge failed', 'error');
            return;
        }
        toast('Customers merged successfully');
        setFuzzyGroups(prev => prev.filter((_, i) => i !== groupIdx));
        load();
        loadFuzzy();
    }
    async function loadManualMerge() {
        setManualMergeAll([]);
        setManualMergeKeepId(null);
        setManualMergeIds(new Set());
        setManualMergeSearchKeep('');
        setManualMergeSearchMerge('');
        const res = await fetch('/api/customers?pageSize=1000&showPaid=true');
        if (res.ok) {
            const data = await res.json();
            const custs = Array.isArray(data.customers) ? data.customers : Array.isArray(data) ? data : [];
            setManualMergeAll(custs.sort((a, b) => a.name.localeCompare(b.name)));
        }
    }
    async function executeManualMerge() {
        const keepId = manualMergeKeepId;
        const mergeIds = [...manualMergeIds].filter(id => id !== keepId);
        if (!keepId || !mergeIds.length) {
            toast('Select a customer to keep and at least one to merge', 'error');
            return;
        }
        setManualMerging(true);
        const res = await fetch('/api/customers/merge', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keepId, mergeIds }),
        });
        setManualMerging(false);
        if (!res.ok) {
            const d = await safeJson(res, {});
            toast(d.error || 'Merge failed', 'error');
            return;
        }
        toast('Customers merged successfully');
        setManualMergeAll(prev => prev.filter(c => !mergeIds.includes(c.id) && c.id !== keepId));
        setManualMergeIds(new Set());
        load();
        loadFuzzy();
    }
    async function unmergeCustomer(mergedId) {
        if (!confirm('Unmerge this customer? All invoices and data will move back to the separate customer.'))
            return;
        const res = await fetch('/api/customers/merge', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mergedId }),
        });
        if (!res.ok) {
            toast('Unmerge failed', 'error');
            return;
        }
        toast('Customer unmerged');
        load();
        loadFuzzy();
    }
    const load = useCallback(async (p = 1, append = false, bgLoadId = 0) => {
        if (p <= 1) {
            setLoading(true);
            setCustomers([]);
            bgLoadIdRef.current++;
        }
        else if (!bgLoadId)
            bgLoadId = bgLoadIdRef.current;
        loadingRef.current = true;
        const params = new URLSearchParams();
        if (debouncedSearch)
            params.set('search', debouncedSearch);
        if (showSnoozed)
            params.set('snoozed', 'true');
        params.set('page', String(p));
        params.set('sortKey', sortCol);
        params.set('sortDir', sortDir);
        try {
        const res = await fetch(`/api/customers?${params}`);
        if (bgLoadId && bgLoadId !== bgLoadIdRef.current)
            return; // cancelled
        if (res.ok) {
            const data = await res.json();
            const custs = Array.isArray(data.customers) ? data.customers : [];
            setCustomers(prev => append ? [...prev, ...custs] : custs);
            setTotal(Number(data.total ?? custs.length));
            setTotalPages(Math.max(1, Number(data.totalPages ?? 1)));
            totalPagesRef.current = Math.max(1, Number(data.totalPages ?? 1));
            setPage(Number(data.page ?? p));
            pageRef.current = Number(data.page ?? p);
            setSummary({ totalCustomers: Number(data.summary?.totalCustomers ?? data.total ?? custs.length), activeCount: Number(data.summary?.activeCount ?? 0), totalOutstanding: Number(data.summary?.totalOutstanding ?? 0), totalOverdue: Number(data.summary?.totalOverdue ?? 0), snoozedCount: Number(data.summary?.snoozedCount ?? 0) });
            // Start background loading for remaining pages
            if (data.totalPages > 1 && data.page === 1 && !append && bgLoadId === bgLoadIdRef.current) {
                loadRemainingPages(data.totalPages, bgLoadIdRef.current, debouncedSearch);
            }
        }
        const [sr, csr] = await Promise.all([
            fetch('/api/staff').then(r => r.ok ? r.json() : []),
            fetch('/api/customers/staff').then(r => r.ok ? r.json() : []),
        ]);
        setCustomerStaff(Array.isArray(csr) ? csr : []);
        } catch (error) {
            console.error('Customers load failed:', error);
            toast('Unable to load customers. Check the API connection and retry.', 'error');
        } finally {
            setLoading(false);
            loadingRef.current = false;
        }
    }, [debouncedSearch, showSnoozed, sortCol, sortDir, toast]);
    async function loadRemainingPages(totalPages, bgLoadId, searchTerm = '') {
        setLoadingFull(true);
        loadingFullRef.current = true;
        for (let p = 2; p <= totalPages; p++) {
            if (bgLoadId !== bgLoadIdRef.current) {
                setLoadingFull(false);
                loadingFullRef.current = false;
                return;
            }
            const params = new URLSearchParams();
            if (searchTerm)
                params.set('search', searchTerm);
            if (showSnoozed)
                params.set('snoozed', 'true');
            params.set('page', String(p));
            params.set('sortKey', sortCol);
            params.set('sortDir', sortDir);
            const res = await fetch(`/api/customers?${params}`);
            if (bgLoadId !== bgLoadIdRef.current) {
                setLoadingFull(false);
                loadingFullRef.current = false;
                return;
            }
            if (res.ok) {
                const data = await res.json();
                const pageCustomers = Array.isArray(data.customers) ? data.customers : [];
                setCustomers(prev => {
                    const existing = new Set(prev.map(c => c.id));
                    const newOnes = pageCustomers.filter((c) => !existing.has(c.id));
                    return [...prev, ...newOnes];
                });
            }
        }
        setLoadingFull(false);
        loadingFullRef.current = false;
    }
    useEffect(() => { load(1); }, [load]);
    useEffect(() => { pageRef.current = page; }, [page]);
    function openEdit(c) {
        setEditing(c);
        const cs = customerStaff.filter(s => s.customerId === c.id);
        setEditForm({
            name: c.name || '',
            toMails: getCustomerEmails(c),
            ccMails: getCustomerCcEmails(c),
            phone: c.phone || '', phone2: c.phone2 || '', note: c.note || '',
        });
    }
    async function saveEdit() {
        if (!editing)
            return;
        setSaving(true);
        await fetch(`/api/customers/${editing.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ...editForm,
                toMails: extractEmails(editForm.toMails.join(', ')).slice(0, 100),
                ccMails: extractEmails(editForm.ccMails.join(', ')).slice(0, 100),
            }),
        });
        setSaving(false);
        setEditing(null);
        load();
    }
    async function handleDelete() {
        if (!editing)
            return;
        setDeleting(true);
        await fetch(`/api/customers/${editing.id}`, { method: 'DELETE' });
        setDeleting(false);
        setConfirmDelete(false);
        setEditing(null);
        load();
    }
    async function handleUnsnooze(id) {
        await fetch(`/api/customers/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isSnoozed: false, snoozedUntil: null }),
        });
        load();
    }
    async function handleExport() {
        const params = new URLSearchParams();
        if (search)
            params.set('search', search);
        if (showSnoozed)
            params.set('snoozed', 'true');
        params.set('pageSize', '5000');
        const res = await fetch(`/api/customers?${params}`);
        const all = res.ok ? (await res.json()).customers : customers;
        exportToExcel(all.map((c) => ({
            'Customer Name': c.name,
            'Emails': getCustomerEmails(c).join(', '),
            'CC Mails': getCustomerCcEmails(c).join(', '),
            'Email 1': c.email1 || '',
            'Email 2': c.email2 || '',
            'Phone': c.phone || '',
            'Total Outstanding': c.totalOutstanding,
            'Total Overdue': c.totalOverdue,
            'Max Days Overdue': c.maxDaysOverdue,
            'Invoice Count': c.invoiceCount,
            'Status': c.isSnoozed ? `Snoozed until ${formatDate(c.snoozedUntil)}` : 'Active',
            'Note': c.note || '',
        })), 'Customers', 'Customers');
    }
    const { activeCount, snoozedCount: apiSnoozedCount, totalOutstanding, totalOverdue } = summary;
    // Detect locations: customers whose names match "BaseName - Location" pattern
    const locationRegex = /^(.+?)\s*[-–]\s*(.+)$/;
    const locationMap = new Map(); // baseName -> [locations]
    customers.forEach(c => {
        const m = c.name.match(locationRegex);
        if (m) {
            const base = m[1].trim();
            if (!locationMap.has(base))
                locationMap.set(base, []);
            const loc = m[2].trim();
            if (!locationMap.get(base).includes(loc))
                locationMap.get(base).push(loc);
        }
    });
    const multiLocationBases = new Set([...locationMap.entries()].filter(([, locs]) => locs.length > 1).map(([base]) => base));
    const allLocations = [...new Set(customers.flatMap(c => { const m = c.name.match(locationRegex); return multiLocationBases.has(m?.[1]?.trim() || '') ? [m[2].trim()] : []; }))].sort();
    const filteredCustomers = customers.filter(c => {
        if (locationFilter) {
            const m = c.name.match(locationRegex);
            if (!m || m[2].trim() !== locationFilter)
                return false;
        }
        if (customerFilter === 'outstanding')
            return c.totalOutstanding > 0;
        if (customerFilter === 'overdue')
            return c.totalOverdue > 0;
        return true;
    });
    const sortedCustomers = useMemo(() => {
        const list = [...filteredCustomers];
        list.sort((a, b) => {
            let va, vb;
            if (sortCol === 'name') {
                va = a.name.toLowerCase();
                vb = b.name.toLowerCase();
            }
            else if (sortCol === 'outstanding') {
                va = a.totalOutstanding;
                vb = b.totalOutstanding;
            }
            else if (sortCol === 'overdue') {
                va = a.totalOverdue;
                vb = b.totalOverdue;
            }
            else if (sortCol === 'days') {
                va = a.maxDaysOverdue;
                vb = b.maxDaysOverdue;
            }
            else if (sortCol === 'invoices') {
                va = a.invoiceCount;
                vb = b.invoiceCount;
            }
            else {
                va = a.name.toLowerCase();
                vb = b.name.toLowerCase();
            }
            if (va < vb)
                return sortDir === 'asc' ? -1 : 1;
            if (va > vb)
                return sortDir === 'asc' ? 1 : -1;
            return 0;
        });
        return list;
    }, [filteredCustomers, sortCol, sortDir]);
    function toggleSort(col) {
        if (sortCol === col)
            setSortDir(d => d === 'asc' ? 'desc' : 'asc');
        else {
            setSortCol(col);
            setSortDir('asc');
        }
        // useEffect will pick up the sort change and trigger load(1)
    }
    const inp = 'w-full border border-[#c5c2ae] rounded-lg px-3 py-1.5 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white';
    return (<>
    <div className="p-4 md:p-5 flex flex-col gap-3 h-full overflow-hidden bg-[#f4f3ef]">
      {/* Summary stats */}
      <div className="kpi-scroll-row grid grid-cols-4 gap-2">
        {loading && customers.length === 0 ? <SkeletonCard cols={4}/> : [
            { label: 'Total Customers', value: total.toString(), sub: `${activeCount} active`, color: 'text-[#1b4f99]', border: 'border-l-[#1b4f99]', filter: 'all' },
            { label: 'Total Outstanding', value: formatCurrency(totalOutstanding), sub: 'all invoices', color: 'text-gray-800', border: 'border-l-gray-400', filter: 'outstanding' },
            { label: 'Total Overdue', value: formatCurrency(totalOverdue), sub: 'past due date', color: 'text-red-600', border: 'border-l-red-500', filter: 'overdue' },
            { label: 'Snoozed', value: String(Number(apiSnoozedCount ?? 0)), sub: `show snoozed`, color: 'text-amber-700', border: 'border-l-amber-400', filter: 'snoozed' },
        ].map((s) => {
            const isSnoozedActive = s.filter === 'snoozed' && showSnoozed;
            const isFilterActive = s.filter !== 'snoozed' && customerFilter === s.filter;
            const isActive = isSnoozedActive || isFilterActive;
            return (<div key={s.label} onClick={() => {
                    if (s.filter === 'snoozed') {
                        setShowSnoozed(!showSnoozed);
                        setCustomers([]);
                        load(1);
                    }
                    else if (s.filter === 'all') {
                        setCustomerFilter('all');
                        if (showSnoozed) {
                            setShowSnoozed(false);
                            setCustomers([]);
                            load(1);
                        }
                    }
                    else {
                        setCustomerFilter(customerFilter === s.filter ? 'all' : s.filter);
                    }
                }} className={`border border-[#e0ddd4] border-l-4 ${s.border} rounded-lg px-3 py-2.5 cursor-pointer hover:shadow-sm transition-all ${isActive ? 'bg-[#1b4f99] border-l-[#1b4f99] border-[#1b4f99]' : 'bg-white'}`}>
            <p className={`text-[9.5px] font-semibold uppercase tracking-[0.07em] mb-1 ${isActive ? 'text-white/80' : 'text-gray-400'}`}>{s.label}</p>
            <p className={`text-[15px] font-semibold tabular-nums ${isActive ? 'text-white' : s.color}`}>{s.value}</p>
            <p className={`text-[10.5px] mt-0.5 ${isActive ? 'text-white/70' : 'text-gray-400'}`}>{s.sub}</p>
          </div>);
        })}
      </div>

      {loadingFull && (<div className="flex items-center justify-center gap-2 py-1.5 text-[11px] text-gray-400 bg-white border border-dashed border-gray-300 rounded-lg">
          <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
          Loading full data…
        </div>)}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 bg-white border border-[#e0ddd4] rounded-lg px-3 py-2 shadow-sm">
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/>
          </svg>
          <input type="text" placeholder="Search customers…" value={search} onChange={(e) => setSearch(e.target.value)} className={`pl-8 pr-3 py-1.5 border rounded-full text-[12.5px] w-52 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-[#c5c2ae]'}`}/>
        </div>

        <label className="flex items-center gap-2 cursor-pointer text-[12.5px] text-gray-600 select-none">
          <input type="checkbox" checked={showSnoozed} onChange={(e) => setShowSnoozed(e.target.checked)} className="w-3.5 h-3.5 rounded accent-[#18181b]"/>
          Show snoozed
        </label>

        {allLocations.length > 0 && (<select value={locationFilter} onChange={e => setLocationFilter(e.target.value)} className="border border-[#c5c2ae] rounded-full px-2.5 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] bg-white">
            <option value="">All locations</option>
            {allLocations.map(l => <option key={l} value={l}>{l}</option>)}
          </select>)}

        <div className="ml-auto flex items-center gap-2">
          <span className="text-[12px] text-gray-400">{total} customers</span>
          <button onClick={loadFuzzy} disabled={fuzzyLoading} className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-700 rounded-lg text-[12px] font-medium transition-colors disabled:opacity-60">
            <svg className="w-3.5 h-3.5 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"/></svg>
            {fuzzyLoading ? 'Scanning…' : 'Fuzzy Merge'}
          </button>
          <button onClick={handleExport} className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-700 rounded-lg text-[12px] font-medium transition-colors">
            <svg className="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/>
            </svg>
            Export Excel
          </button>
          {customers.filter(c => c.isPaid).length > 0 && (<button onClick={async () => {
                if (!confirm(`Delete ${customers.filter(c => c.isPaid).length} inactive customers permanently?`))
                    return;
                const paid = customers.filter(c => c.isPaid);
                for (const c of paid) {
                    await fetch(`/api/customers/${c.id}`, { method: 'DELETE' });
                }
                load();
            }} className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-red-200 hover:bg-red-50 text-red-600 rounded-lg text-[12px] font-medium transition-colors">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
              Purge Inactive ({customers.filter(c => c.isPaid).length})
            </button>)}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-[#e0ddd4] rounded-xl overflow-hidden shadow-sm flex-1 min-h-0">
        <div className="overflow-x-auto overflow-y-auto h-full">
          <table className="w-full text-[13px] min-w-[960px]">
              <thead className="sticky top-0 z-10">
                <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
                  <th className="text-left px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] cursor-pointer hover:text-gray-800" onClick={() => toggleSort('name')}>
                    Customer <span className={`ml-0.5 ${sortCol === 'name' ? 'text-[#1b4f99] font-bold' : 'text-gray-300'}`}>{sortCol === 'name' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span></th>
                  <th className="text-left px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Contact Details</th>
                  <th className="text-right px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] cursor-pointer hover:text-gray-800" onClick={() => toggleSort('outstanding')}>
                    Outstanding <span className={`ml-0.5 ${sortCol === 'outstanding' ? 'text-[#1b4f99] font-bold' : 'text-gray-300'}`}>{sortCol === 'outstanding' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span></th>
                  <th className="text-right px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] cursor-pointer hover:text-gray-800" onClick={() => toggleSort('overdue')}>
                    Overdue <span className={`ml-0.5 ${sortCol === 'overdue' ? 'text-[#1b4f99] font-bold' : 'text-gray-300'}`}>{sortCol === 'overdue' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span></th>
                  <th className="text-center px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] cursor-pointer hover:text-gray-800" onClick={() => toggleSort('days')}>
                    Max Days <span className={`ml-0.5 ${sortCol === 'days' ? 'text-[#1b4f99] font-bold' : 'text-gray-300'}`}>{sortCol === 'days' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span></th>
                  <th className="text-center px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] cursor-pointer hover:text-gray-800" onClick={() => toggleSort('invoices')}>
                    Inv Count <span className={`ml-0.5 ${sortCol === 'invoices' ? 'text-[#1b4f99] font-bold' : 'text-gray-300'}`}>{sortCol === 'invoices' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span></th>
                  <th className="text-center px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Status</th>
                  <th className="text-right px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f0efe9]">
                {loading && customers.length === 0 ? Array.from({ length: 5 }).map((_, i) => (<tr key={i} className="animate-pulse"><td colSpan={9} className="px-4 py-3"><div className="h-4 bg-gray-200 rounded w-full"/></td></tr>)) : customers.length === 0 ? (<tr><td colSpan={9} className="text-center py-16">
                    <div className="text-gray-400">
                      <svg className="w-10 h-10 mx-auto mb-3 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/>
                      </svg>
                      <p className="text-[13px] font-medium text-gray-600">No customers found</p>
                    </div>
                  </td></tr>) : sortedCustomers.map((c) => (<tr key={c.id} className={`transition-colors ${c.isPaid ? 'bg-gray-50/50 hover:bg-gray-100/50' : 'hover:bg-[#fafaf7]'}`}>          
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-gray-900">
                        {c.name}
                        {multiLocationBases.has(c.name.match(locationRegex)?.[1]?.trim() || '') && c.name.match(locationRegex) && (<span className="ml-1.5 text-[10px] bg-blue-50 text-blue-600 border border-blue-200 px-1.5 py-0.5 rounded">📍 {c.name.match(locationRegex)[2].trim()}</span>)}
                      </div>
                      {c.note && <div className="text-[10.5px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-100 mt-0.5 inline-block max-w-[220px] truncate">{c.note}</div>}
                      {c.isPaid && <div className="text-[10px] text-gray-400 mt-0.5 italic">Inactive — no outstanding</div>}
                    </td>
                    <td className="px-4 py-2.5">
                      {getCustomerEmails(c).map((em) => (<div key={em} className="flex items-center gap-1 text-[12px] text-gray-600">
                          <svg className="w-3 h-3 text-gray-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                          <a href={`mailto:${em}`} className="hover:text-[#1b4f99] hover:underline truncate max-w-[200px]">{em}</a>
                        </div>))}
                      {c.phone && (<div className="flex items-center gap-1 text-[12px] text-gray-500 mt-0.5">
                          <svg className="w-3 h-3 text-gray-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"/></svg>
                          {c.phone}
                        </div>)}
                      {getCustomerEmails(c).length === 0 && !c.phone && <span className="text-gray-300 text-[12px]">No contact info</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold text-gray-800 tabular-nums">{formatCurrency(c.totalOutstanding)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {c.totalOverdue > 0
                ? <span className="font-semibold text-red-600">{formatCurrency(c.totalOverdue)}</span>
                : <span className="text-gray-300">—</span>}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      {c.maxDaysOverdue > 0
                ? <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${agingBadgeColor(c.maxDaysOverdue)}`}>{c.maxDaysOverdue}d</span>
                : <span className="text-[11px] text-green-600 font-medium">Current</span>}
                    </td>
                    <td className="px-4 py-2.5 text-center text-gray-700 font-medium">{c.invoiceCount}</td>
                    <td className="px-4 py-2.5 text-center">
                      {c.isSnoozed ? (<span className="text-[10.5px] bg-amber-50 text-amber-700 px-2 py-0.5 rounded-full border border-amber-200 font-medium whitespace-nowrap">
                          Snoozed · {formatDate(c.snoozedUntil)}
                        </span>) : (<span className="text-[10.5px] bg-green-50 text-green-700 px-2 py-0.5 rounded-full border border-green-200 font-medium">Active</span>)}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex justify-end gap-1">
                        <button onClick={() => openEdit(c)} className="px-2.5 py-1 text-[11.5px] border border-[#c5c2ae] rounded-md hover:bg-[#f4f3ef] hover:border-[#1b4f99] text-gray-600 transition-colors flex items-center gap-1">
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
                          Edit
                        </button>
                        {c.isSnoozed && (<button onClick={() => handleUnsnooze(c.id)} className="px-2.5 py-1 text-[11.5px] border border-amber-200 text-amber-700 rounded-md hover:bg-amber-50 transition-colors">
                            Unsnooze
                          </button>)}
                      </div>
                    </td>
                  </tr>))}
              </tbody>
            </table>
        </div>
      </div>

      {/* Edit Modal */}
      {editing && (<div className="fixed inset-0 bg-black/45 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-6">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h2 className="font-semibold text-gray-900 text-[15px]">{editing.name}</h2>
                <p className="text-[12px] text-gray-400 mt-0.5">Edit contact & account details</p>
              </div>
              <button onClick={() => setEditing(null)} className="text-gray-400 hover:text-gray-600 text-xl leading-none w-8 h-8 flex items-center justify-center hover:bg-gray-100 rounded-md">&times;</button>
            </div>

            <div className="space-y-3">
              {([
                { field: 'toMails', label: 'TO Mails', ph: 'email@company.com' },
                { field: 'ccMails', label: 'CC Mails', ph: 'cc@company.com' },
            ]).map(({ field, label, ph }) => (<div key={field}>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400">{label} ({editForm[field].length}/100)</label>
                  {editForm[field].length < 100 && (<button onClick={() => setEditForm({ ...editForm, [field]: [...editForm[field], ''] })} className="text-[11px] text-[#1b4f99] hover:underline font-medium">+ Add email</button>)}
                </div>
                <div className="space-y-1.5">
                  {editForm[field].map((em, i) => (<div key={i} className="flex items-center gap-1.5">
                      <span className="text-[10px] text-gray-400 font-mono w-4 text-right shrink-0">{i + 1}.</span>
                      <input value={em} onChange={(e) => {
                        const list = [...editForm[field]];
                        list[i] = e.target.value;
                        setEditForm({ ...editForm, [field]: list });
                    }} className="flex-1 border border-[#c5c2ae] rounded-md px-3 py-1.5 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:bg-white" placeholder={ph}/>
                      <button onClick={() => setEditForm({ ...editForm, [field]: editForm[field].filter((_, j) => j !== i) })} className="text-gray-300 hover:text-red-500 text-[15px] leading-none px-1" title="Remove email">&times;</button>
                    </div>))}
                  {editForm[field].length === 0 && (<p className="text-[11.5px] text-gray-400 italic">No {label.toLowerCase()} added yet.</p>)}
                </div>
              </div>))}
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1">Phone</label>
                <input value={editForm.phone} onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })} className="w-full border border-[#c5c2ae] rounded-md px-3 py-1.5 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:bg-white" placeholder="+91 98765 43210"/>
              </div>
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1">Account Note</label>
                <input value={editForm.note} onChange={(e) => setEditForm({ ...editForm, note: e.target.value })} className="w-full border border-[#c5c2ae] rounded-md px-3 py-1.5 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:bg-white" placeholder="Internal note visible on dashboard"/>
              </div>
              <p className="text-[11px] text-gray-400 italic">Salesman assignments managed in Master Data &gt; Customer Directory</p>
            </div>

            {confirmDelete ? (<div className="mt-5 bg-red-50 border border-red-200 rounded-lg p-4">
                <p className="text-[13px] font-semibold text-red-800 mb-1">Delete {editing.name}?</p>
                <p className="text-[12px] text-red-600 mb-3">Permanently deletes the customer and all linked invoices, payments, and commitments. Cannot be undone.</p>
                <div className="flex gap-2">
                  <button onClick={() => setConfirmDelete(false)} className="px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-md hover:bg-gray-50 text-gray-600">Cancel</button>
                  <button onClick={handleDelete} disabled={deleting} className="px-3 py-1.5 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-[12px] font-medium rounded-md">
                    {deleting ? 'Deleting…' : 'Yes, Delete'}
                  </button>
                </div>
              </div>) : (<div className="flex items-center justify-between mt-5 pt-4 border-t border-[#f0efe9]">
                <button onClick={() => setConfirmDelete(true)} className="px-3 py-1.5 text-[12px] text-red-600 border border-red-200 rounded-lg hover:bg-red-50 transition-colors flex items-center gap-1">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                  Delete
                </button>
                <div className="flex gap-2">
                  <button onClick={() => setEditing(null)} className="px-4 py-1.5 text-[12.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Cancel</button>
                  <button onClick={saveEdit} disabled={saving} className="px-4 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[12.5px] font-medium rounded-lg">
                    {saving ? 'Saving…' : 'Save Changes'}
                  </button>
                </div>
              </div>)}
          </div>
        </div>)}
    </div>
    {/* Fuzzy Merge Modal */}
    {showFuzzy && (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={e => { if (e.target === e.currentTarget)
            setShowFuzzy(false); }}>
        <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col">
          <div className="px-5 py-4 border-b border-[#e0ddd4] flex items-center justify-between">
            <div>
              <h3 className="font-semibold text-gray-900">Fuzzy Merge Duplicates</h3>
              <p className="text-[12px] text-gray-500 mt-0.5">
                {fuzzyGroups.length === 0 ? 'No duplicate customers detected' : `${fuzzyGroups.length} potential duplicate group${fuzzyGroups.length > 1 ? 's' : ''} found`}
              </p>
            </div>
            <button onClick={() => setShowFuzzy(false)} className="text-gray-400 hover:text-gray-600 text-xl">&times;</button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {fuzzyGroups.length === 0 ? (<div className="text-center py-10">
                <div className="text-3xl mb-3">✓</div>
                <p className="text-[13px] text-gray-600 font-medium">No fuzzy duplicates found</p>
                <p className="text-[12px] text-gray-400 mt-1">All customer names appear to be unique</p>
              </div>) : fuzzyGroups.map((g, gi) => (<div key={gi} className="border border-[#e0ddd4] rounded-xl p-4">
                <div className="flex items-center justify-between mb-3">
                  <p className="text-[10.5px] font-semibold uppercase tracking-wide text-gray-400">Group {gi + 1} — select which to keep, tick which to merge in</p>
                  <button onClick={() => setMergeManual(prev => {
                    const isManual = !prev[gi];
                    if (isManual) {
                        // Clear all merge selections when entering manual mode
                        setMergeSelected(p => { const n = { ...p }; n[gi] = new Set(); return n; });
                    }
                    else {
                        // Re-auto-select all except keep when leaving manual mode
                        setMergeSelected(p => { const s = new Set(g.ids.filter(id => id !== mergeKeepId[gi])); return { ...p, [gi]: s }; });
                    }
                    return { ...prev, [gi]: isManual };
                })} className={`text-[11px] px-2.5 py-1 rounded-md border font-medium transition-colors ${mergeManual[gi] ? 'bg-amber-50 border-amber-300 text-amber-700' : 'bg-white border-[#c5c2ae] text-gray-500 hover:border-[#1b4f99]'}`}>
                    {mergeManual[gi] ? '🖐 Manual' : 'Auto'}
                  </button>
                </div>
                <div className="space-y-2 mb-3">
                  {g.ids.map((id, ii) => (<div key={id} className="flex items-center gap-3">
                      <input type="radio" name={`keep-${gi}`} checked={mergeKeepId[gi] === id} onChange={() => {
                        const prevKeep = mergeKeepId[gi];
                        setMergeKeepId(prev => ({ ...prev, [gi]: id }));
                        if (prevKeep && prevKeep !== id) {
                            setMergeSelected(prev => {
                                const s = new Set(prev[gi] || []);
                                if (mergeManual[gi]) {
                                    // Manual mode: only tick previous keep, leave others
                                    s.add(prevKeep);
                                }
                                else {
                                    // Auto mode: tick previous keep and all others except new keep
                                    s.add(prevKeep);
                                    g.ids.forEach(gid => { if (gid !== id)
                                        s.add(gid); });
                                }
                                return { ...prev, [gi]: s };
                            });
                        }
                    }} className="accent-[#1b4f99]"/>
                      <label className={`flex-1 flex items-center gap-2 text-[13px] ${mergeKeepId[gi] === id ? 'font-semibold text-[#1b4f99]' : 'text-gray-700'}`}>
                        {mergeKeepId[gi] === id ? '🏆 Keep: ' : ''}
                        {g.names[ii]}
                      </label>
                      {mergeKeepId[gi] !== id && (<label className="flex items-center gap-1.5 text-[12px] text-gray-500 cursor-pointer">
                          <input type="checkbox" checked={(mergeSelected[gi] || new Set()).has(id)} onChange={e => setMergeSelected(prev => {
                            const s = new Set(prev[gi] || []);
                            e.target.checked ? s.add(id) : s.delete(id);
                            return { ...prev, [gi]: s };
                        })} className="accent-[#1b4f99]"/>
                          merge in
                        </label>)}
                    </div>))}
                </div>
                <div className="flex items-center gap-2 pt-2 border-t border-[#f0efe9]">
                  <p className="text-[11.5px] text-amber-700 bg-amber-50 border border-amber-100 px-2 py-1 rounded flex-1">
                    Merging will move all invoices, commitments, payments, and activity from ticked customers into the kept one.
                  </p>
                  <button disabled={!mergeKeepId[gi] || !(mergeSelected[gi]?.size > 0) || merging === gi} onClick={() => executeMerge(gi)} className="px-3 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-50 text-white text-[12px] font-medium rounded-lg shrink-0">
                    {merging === gi ? 'Merging…' : 'Merge'}
                  </button>
                </div>
              </div>))}
            {/* Manual merge section */}
            <div className="border-t border-[#e0ddd4] pt-4">
              <button onClick={() => { setManualMergeOpen(!manualMergeOpen); if (!manualMergeOpen)
            loadManualMerge(); }} className="flex items-center gap-2 text-[12px] text-gray-600 hover:text-gray-900 font-medium">
                <svg className={`w-3.5 h-3.5 transition-transform ${manualMergeOpen ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/></svg>
                Manual Merge
              </button>
              {manualMergeOpen && (<div className="mt-3 space-y-4">
                  {/* Keep customer picker */}
                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Customer to Keep</label>
                    {manualMergeKeepId ? (<div className="flex items-center gap-2 px-3 py-2 bg-blue-50 border border-blue-200 rounded-lg text-[13px]">
                        <span>🏆</span>
                        <span className="font-semibold text-[#1b4f99] flex-1">{manualMergeAll.find(c => c.id === manualMergeKeepId)?.name}</span>
                        <button onClick={() => { setManualMergeKeepId(null); setManualMergeSearchKeep(''); }} className="text-gray-400 hover:text-red-500 text-[15px] leading-none">&times;</button>
                      </div>) : (<div className="relative">
                        <input type="text" placeholder="Type to search customers…" value={manualMergeSearchKeep} onChange={e => setManualMergeSearchKeep(e.target.value)} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
                        {manualMergeSearchKeep && (<div className="absolute z-10 top-full mt-1 left-0 right-0 bg-white border border-[#c5c2ae] rounded-lg shadow-lg max-h-48 overflow-y-auto">
                            {manualMergeAll.filter(c => c.name.toLowerCase().includes(manualMergeSearchKeep.toLowerCase())).slice(0, 20).map(c => (<button key={c.id} type="button" onClick={() => { setManualMergeKeepId(c.id); setManualMergeSearchKeep(''); }} className="w-full text-left px-3 py-2 text-[13px] hover:bg-[#f4f3ef] border-b border-[#f0efe9] last:border-0">
                                {c.name}
                              </button>))}
                            {manualMergeAll.filter(c => c.name.toLowerCase().includes(manualMergeSearchKeep.toLowerCase())).length === 0 && (<p className="px-3 py-2 text-[12px] text-gray-400">No customers found</p>)}
                          </div>)}
                      </div>)}
                  </div>

                  {/* Merge customers picker */}
                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Customers to Merge In</label>
                    <div className="relative mb-2">
                      <input type="text" placeholder="Type to search and add customers…" value={manualMergeSearchMerge} onChange={e => setManualMergeSearchMerge(e.target.value)} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
                      {manualMergeSearchMerge && (<div className="absolute z-10 top-full mt-1 left-0 right-0 bg-white border border-[#c5c2ae] rounded-lg shadow-lg max-h-48 overflow-y-auto">
                          {manualMergeAll.filter(c => c.id !== manualMergeKeepId && !manualMergeIds.has(c.id) && c.name.toLowerCase().includes(manualMergeSearchMerge.toLowerCase())).slice(0, 20).map(c => (<button key={c.id} type="button" onClick={() => { setManualMergeIds(prev => new Set(prev).add(c.id)); setManualMergeSearchMerge(''); }} className="w-full text-left px-3 py-2 text-[13px] hover:bg-[#f4f3ef] border-b border-[#f0efe9] last:border-0">
                              {c.name}
                            </button>))}
                          {manualMergeAll.filter(c => c.id !== manualMergeKeepId && !manualMergeIds.has(c.id) && c.name.toLowerCase().includes(manualMergeSearchMerge.toLowerCase())).length === 0 && (<p className="px-3 py-2 text-[12px] text-gray-400">No customers found</p>)}
                        </div>)}
                    </div>
                    {manualMergeIds.size > 0 && (<div className="flex flex-wrap gap-1.5">
                        {[...manualMergeIds].map(id => {
                        const c = manualMergeAll.find(c => c.id === id);
                        return (<span key={id} className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-50 border border-amber-200 rounded-full text-[12px] text-amber-800">
                              {c?.name || id}
                              <button onClick={() => setManualMergeIds(prev => { const s = new Set(prev); s.delete(id); return s; })} className="text-amber-400 hover:text-red-500 text-[14px] leading-none">&times;</button>
                            </span>);
                    })}
                      </div>)}
                  </div>

                  <div className="flex items-center gap-2 pt-2 border-t border-[#f0efe9]">
                    <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-100 px-2 py-1 rounded flex-1">
                      {manualMergeKeepId && manualMergeIds.size > 0
                    ? `Merge ${manualMergeIds.size} customer(s) into ${manualMergeAll.find(c => c.id === manualMergeKeepId)?.name}`
                    : 'Pick a customer to keep, then search and add customers to merge in'}
                    </p>
                    <button disabled={!manualMergeKeepId || manualMergeIds.size === 0 || manualMerging} onClick={executeManualMerge} className="px-3 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-50 text-white text-[12px] font-medium rounded-lg shrink-0">
                      {manualMerging ? 'Merging…' : 'Merge Selected'}
                    </button>
                  </div>
                </div>)}
            </div>

            {existingMerges.length > 0 && (<div className="border-t border-[#e0ddd4] pt-4">
                <button onClick={() => setShowExistingMerges(!showExistingMerges)} className="flex items-center gap-2 text-[12px] text-gray-600 hover:text-gray-900 font-medium">
                  <svg className={`w-3.5 h-3.5 transition-transform ${showExistingMerges ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/></svg>
                  {existingMerges.length} Previously Merged Customer{existingMerges.length > 1 ? 's' : ''}
                </button>
                {showExistingMerges && (<div className="mt-3 space-y-2">
                    {existingMerges.map(em => {
                        const targetId = em.note?.replace('Merged into: ', '') || '';
                        return (<div key={em.id} className="flex items-center justify-between bg-amber-50 border border-amber-200 rounded-lg px-4 py-2.5">
                          <div>
                            <p className="text-[12.5px] font-medium text-gray-800">{em.name}</p>
                            <p className="text-[11px] text-gray-500">Merged into another customer</p>
                          </div>
                          <button onClick={() => unmergeCustomer(em.id)} disabled={merging !== null} className="px-3 py-1.5 text-[11.5px] border border-amber-300 text-amber-700 rounded-lg hover:bg-amber-100 disabled:opacity-50">
                            Unmerge
                          </button>
                        </div>);
                    })}
                  </div>)}
              </div>)}
          </div>
          <div className="px-5 py-3 border-t border-[#e0ddd4] flex justify-end">
            <button onClick={() => setShowFuzzy(false)} className="px-4 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-50">Close</button>
          </div>
        </div>
      </div>)}
    </>);
}
