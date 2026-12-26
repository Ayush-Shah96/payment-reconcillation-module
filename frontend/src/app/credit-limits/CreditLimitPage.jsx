'use client';
import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useToast } from '@/lib/shared/toast';
import { useCanUpload } from '@/lib/shared/useCanUpload';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/app/shared/ColumnFilters';
function toFiniteNumber(value) {
    if (value === null || value === undefined || value === '') return 0;
    const parsed = Number(String(value).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(parsed) ? parsed : 0;
}
const formatAmount = (value) => Math.round(toFiniteNumber(value)).toLocaleString('en-IN');
function getExposure(customer) { return toFiniteNumber(customer.chaseableOutstanding ?? customer.totalOutstanding ?? customer.outstanding); }
/* The limit usage is measured against. On "original", a customer with no original limit falls back to the credit limit. */
function effectiveLimit(c, basis) {
    return basis === 'original' ? c.originalCreditLimit ?? c.creditLimit : c.creditLimit;
}
function determineDefaultBasis(customers) {
    const hasAnyOriginal = customers.some(c => c.originalCreditLimit !== null && c.originalCreditLimit > 0);
    return hasAnyOriginal ? 'original' : 'credit';
}
export default function CreditLimitPage() {
    const [customers, setCustomers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [editing, setEditing] = useState({});
    const [selected, setSelected] = useState({});

    const [saving, setSaving] = useState(null);
    const [filterMode, setFilterMode] = useState('all');

    const [search, setSearch] = useState('');
    const [usageBasis, setUsageBasis] = useState('original');
    const basisSetByUser = useRef(false);
    const uploadRef = useRef(null);
    const canUpload = useCanUpload();
    const { toast } = useToast();
    async function handleUpload(file) {
        const XLSX = await import('xlsx');
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
        let updated = 0;
        for (const row of rows) {
            const name = String(row['Customer'] || row['customer'] || row['Name'] || row['name'] || '').trim();
            const limit = parseFloat(String(row['Credit Limit'] || row['credit_limit'] || row['Limit'] || row['limit'] || ''));
            const origLimit = parseFloat(String(row['Original Credit Limit'] || row['original_credit_limit'] || row['Orig Credit Limit'] || ''));
            if (!name)
                continue;
            const match = customers.find(c => c.name.toLowerCase() === name.toLowerCase());
            if (match) {
                const body = {};
                if (!isNaN(limit))
                    body.creditLimit = limit;
                if (!isNaN(origLimit))
                    body.originalCreditLimit = origLimit;
                if (Object.keys(body).length) {
                    await fetch(`/api/customers/${match.id}`, {
                        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(body),
                    });
                    updated++;
                }
            }
        }
        toast(`Updated ${updated} credit limit${updated !== 1 ? 's' : ''}`);
        load();
    }
    const load = useCallback(async () => {
        setLoading(true);
        const res = await fetch('/api/customers/credit-limits');
        if (res.ok) {
            const raw = await res.json();
            const data = Array.isArray(raw) ? raw.map(c => ({
                ...c,
                totalOutstanding: toFiniteNumber(c.totalOutstanding ?? c.outstanding ?? c.total_outstanding),
                creditLimit: c.creditLimit == null || c.creditLimit === '' ? null : toFiniteNumber(c.creditLimit),
                originalCreditLimit: c.originalCreditLimit == null || c.originalCreditLimit === '' ? null : toFiniteNumber(c.originalCreditLimit),
            })) : [];
            setCustomers(data);
            if (!basisSetByUser.current)
                setUsageBasis(determineDefaultBasis(data));
        }
        setLoading(false);
    }, []);
    useEffect(() => { load(); }, [load]);
    async function saveLimit(id) {
        const val = editing[id];
        if (val === undefined)
            return;
        setSaving(id);
        await fetch(`/api/customers/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ creditLimit: val === '' ? null : parseFloat(val) }),
        });
        setSaving(null);
        setEditing(prev => { const n = { ...prev }; delete n[id]; return n; });
        toast('Credit limit saved');
        load();
    }
    const getEffectiveLimit = (c) => effectiveLimit(c, usageBasis);
    // Search box and the summary cards narrow the list first; the column headers then filter and sort what is left.
    const filtered = useMemo(() => customers.filter(c => {
        if (search && !c.name.toLowerCase().includes(search.trim().toLowerCase()))
            return false;
        const eff = effectiveLimit(c, usageBasis);
        if (filterMode === 'exceeded')
            return eff !== null && getExposure(c) > eff;
        if (filterMode === 'nearing')
            return eff !== null && getExposure(c) >= eff * 0.8 && getExposure(c) <= eff;
        if (filterMode === 'unset')
            return c.creditLimit === null && c.originalCreditLimit === null;
        return true;
    }), [customers, search, filterMode, usageBasis]);
    const columns = useMemo(() => [
        { key: 'name', label: 'Customer', type: 'text', value: c => c.name },
        { key: 'outstanding', label: 'Outstanding', type: 'number', value: c => c.totalOutstanding },
        { key: 'creditLimit', label: 'Credit Limit', type: 'number', value: c => c.creditLimit },
        { key: 'originalCreditLimit', label: 'Orig. Credit Limit', type: 'number', value: c => c.originalCreditLimit },
        { key: 'usage', label: 'Usage %', type: 'number', value: c => { const e = effectiveLimit(c, usageBasis); return e ? Math.round(getExposure(c) / e * 100) : null; } },
    ], [usageBasis]);
    const table = useColumnTable(filtered, columns, { sort: { key: 'name', dir: 'asc' } });
    const exceededCount = customers.filter(c => { const e = getEffectiveLimit(c); return e !== null && getExposure(c) > e; }).length;
    const nearingCount = customers.filter(c => { const e = getEffectiveLimit(c); return e !== null && getExposure(c) >= e * 0.8 && getExposure(c) <= e; }).length;
    const unsetCount = customers.filter(c => c.creditLimit === null && c.originalCreditLimit === null).length;
    const basisLabel = usageBasis === 'original' ? 'Original Credit Limit' : 'Credit Limit';
    return (<div className="p-4 md:p-5 flex flex-col gap-3 h-full overflow-hidden bg-[#f4f3ef]">

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-[15px] font-semibold text-gray-900">Credit Limits</h1>
          <p className="text-[12px] text-gray-500">Monitor outstanding vs credit limit. Set limits inline.</p>
        </div>
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/>
          </svg>
          <input type="text" placeholder="Search customers…" aria-label="Search customers" value={search} onChange={e => setSearch(e.target.value)} className={`pl-8 pr-3 py-1.5 border rounded-full text-[12.5px] w-56 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-[#c5c2ae]'}`}/>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 rounded-lg border border-[#c5c2ae] bg-white px-2 py-1" role="group" aria-label="Usage on">
            <span className="mr-1 text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400">Usage on:</span>
            {[['original', 'Orig. Limit'], ['credit', 'Credit Limit']].map(([key, label]) => (
              <button key={key} type="button" aria-pressed={usageBasis === key} onClick={() => { setUsageBasis(key); basisSetByUser.current = true; }}
                className={`rounded-md px-2 py-1 text-[11.5px] font-semibold ${usageBasis === key ? 'bg-[#1b4f99] text-white' : 'text-gray-600 hover:bg-[#f4f3ef]'}`}>{label}</button>))}
          </div>
          <button onClick={async () => {
            const { exportToExcel } = await import('@/lib/shared/excel');
            exportToExcel(table.rows.map(c => {
                const eff = getEffectiveLimit(c);
                const pct = eff ? ((getExposure(c) / eff) * 100) : null;
                return {
                    Customer: c.name,
                    'OS Outstanding': c.totalOutstanding,
                    'Payment Hold': c.activeHold || 0,
                    'Chaseable Outstanding': getExposure(c),
                    'Credit Limit': c.creditLimit ?? '',
                    'Original Credit Limit': c.originalCreditLimit ?? '',
                    [`Usage % (${basisLabel})`]: pct !== null ? pct.toFixed(1) + '%' : '',
                };
            }), 'Credit_Limits', 'Credit Limits');
            toast('Exported');
        }} className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-700 rounded-lg text-[12px] font-medium transition-colors">
            <svg className="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
            Export
          </button>
          {canUpload && <>
          <button onClick={() => uploadRef.current?.click()} className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-700 rounded-lg text-[12px] font-medium transition-colors" title="Upload Excel with Customer, Credit Limit, Original Credit Limit columns">
            <svg className="w-3.5 h-3.5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
            Upload Limits
          </button>
          <input ref={uploadRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) {
        handleUpload(f);
        e.target.value = '';
    } }}/>
          </>}
        </div>
      </div>

      {/* Summary cards */}
      <div className="kpi-scroll-row grid grid-cols-2 md:grid-cols-4 gap-2">
        {[
            { label: 'Total Customers', value: customers.length.toString(), color: 'text-gray-700', border: 'border-l-gray-400', f: 'all' },
            { label: 'Limit Exceeded', value: exceededCount.toString(), color: 'text-red-700', border: 'border-l-red-500', f: 'exceeded' },
            { label: 'Nearing Limit (80%+)', value: nearingCount.toString(), color: 'text-amber-700', border: 'border-l-amber-400', f: 'nearing' },
            { label: 'No Limit Set', value: unsetCount.toString(), color: 'text-gray-500', border: 'border-l-gray-300', f: 'unset' },
        ].map(s => (<div key={s.label} onClick={() => setFilterMode(filterMode === s.f ? 'all' : s.f)} className={`border border-[#e0ddd4] border-l-4 ${s.border} rounded-lg px-3 py-2.5 cursor-pointer hover:shadow-sm transition-all ${filterMode === s.f ? 'bg-[#1b4f99] border-l-[#1b4f99] border-[#1b4f99]' : 'bg-white'}`}>
            <p className={`text-[9.5px] font-semibold uppercase tracking-[0.07em] mb-1 ${filterMode === s.f ? 'text-white/80' : 'text-gray-400'}`}>{s.label}</p>
            <p className={`text-[15px] font-semibold tabular-nums ${filterMode === s.f ? 'text-white' : s.color}`}>{s.value}</p>
          </div>))}
      </div>

      <ActiveFilters table={table}/>

      {/* Table */}
      <div className="bg-white border border-[#e0ddd4] rounded-xl overflow-hidden shadow-sm flex-1 min-h-0">
        <div className="overflow-x-auto overflow-y-auto h-full">
          <table className="credit-table w-full min-w-[760px] text-[13px]">
            <thead className="sticky top-0 z-10 bg-[#f0efe9] text-[10px] uppercase tracking-[0.07em] text-gray-500">
              <tr className="border-b border-[#e0ddd4]">
                {columns.map(col => <ColumnHeader key={col.key} table={table} column={col.key} className={`px-4 py-2.5 font-semibold ${col.key === 'name' ? 'text-left' : col.key === 'usage' ? 'credit-center' : 'text-right'}`}/>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0efe9]">
              {loading ? (Array.from({ length: 6 }).map((_, i) => (<tr key={i} className="animate-pulse">
                    {Array.from({ length: 5 }).map((_, j) => (<td key={j} className="px-4 py-2.5"><div className="h-3 bg-gray-200 rounded"/></td>))}
                  </tr>))) : table.rows.length === 0 ? (<tr><td colSpan={5} className="text-center py-12">
                  <div className="text-gray-400">
                    <svg className="w-10 h-10 mx-auto mb-3 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z"/>
                    </svg>
                    <p className="text-[13px] font-medium text-gray-600">No customers match this filter</p>
                  </div>
                </td></tr>) : table.rows.map(c => {
            const eff = getEffectiveLimit(c);
            const pct = eff ? Math.min(200, (getExposure(c) / eff) * 100) : null;
            const exceeded = pct !== null && pct > 100;
            const nearing = pct !== null && pct >= 80 && !exceeded;
            const isEditing = editing[c.id] !== undefined;
            return (<tr key={c.id} className={`hover:bg-[#fafaf7] transition-colors ${exceeded ? 'bg-red-50/30' : nearing ? 'bg-amber-50/30' : ''}`}>
                    
                    <td className="px-4 py-2.5 font-semibold text-gray-900">{c.name}</td>

                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{formatAmount(c.totalOutstanding)}
                      {c.activeHold > 0 && <span className="block text-[10.5px] font-normal text-emerald-700" title="Usage is measured without the amount on payment hold">{formatAmount(c.activeHold)} on hold</span>}
                    </td>
                    {/* Credit Limit – editable */}
                    <td className="px-4 py-2.5 text-right">
                      {isEditing ? (<div className="flex items-center justify-end gap-1">
                          <input type="number" value={editing[c.id]} onChange={e => setEditing(prev => ({ ...prev, [c.id]: e.target.value }))} className="w-28 border border-[#c5c2ae] rounded px-2 py-1 text-[12px] text-right focus:outline-none focus:border-[#1b4f99]" placeholder="0" autoFocus onKeyDown={e => { if (e.key === 'Enter')
                    saveLimit(c.id); if (e.key === 'Escape')
                    setEditing(prev => { const n = { ...prev }; delete n[c.id]; return n; }); }}/>
                          <button onClick={() => saveLimit(c.id)} disabled={saving === c.id} className="px-2 py-1 bg-[#1b4f99] text-white text-[11px] rounded disabled:opacity-60">
                            {saving === c.id ? '…' : '✓'}
                          </button>
                        </div>) : (<button onClick={() => setEditing(prev => ({ ...prev, [c.id]: c.creditLimit?.toString() || '' }))} className="tabular-nums hover:text-[#1b4f99] hover:underline text-right w-full">
                          {c.creditLimit ? formatAmount(c.creditLimit) : <span className="text-gray-300 text-[12px]">— set</span>}
                        </button>)}
                    </td>
                    {/* Original Credit Limit – read-only (flows from ERP upload) */}
                    <td className="px-4 py-2.5 text-right tabular-nums text-gray-600">
                      {c.originalCreditLimit ? formatAmount(c.originalCreditLimit) : <span className="text-gray-300 text-[12px]">—</span>}
                    </td>
                    {/* Usage */}
                    <td className="px-4 py-2.5 text-center">
                      {pct !== null ? (<div className="flex items-center gap-2 justify-center">
                          <div className="w-20 bg-gray-200 rounded-full h-1.5">
                            <div className={`h-1.5 rounded-full transition-all ${exceeded ? 'bg-red-500' : nearing ? 'bg-amber-400' : 'bg-green-500'}`} style={{ width: `${Math.min(100, pct)}%` }}/>
                          </div>
                          <span className={`text-[11px] font-semibold tabular-nums ${exceeded ? 'text-red-600' : nearing ? 'text-amber-600' : 'text-green-600'}`}>
                            {pct.toFixed(0)}%
                          </span>
                        </div>) : <span className="text-gray-300 text-[12px]">—</span>}
                    </td>

                  </tr>);
        })}
            </tbody>
          </table>
        </div>
      </div>

    </div>);
}
