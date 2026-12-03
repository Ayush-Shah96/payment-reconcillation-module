'use client';
import { useEffect, useState, useRef } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { formatCurrency } from '@/lib/utils';
import { useToast } from '@/lib/toast';
const FORMULA_META = {
    per_customer: { label: 'Smart Per-Customer', desc: 'Invoice dueDate + customer pay pattern days = expected payment date. If it falls in this month → counted at full outstanding. Explicit commitments for the month also counted. Portfolio avg used for customers with no own history.', color: '#1b4f99' },
    hist_blend: { label: 'Historical Blend', desc: 'Blends weighted historical average (by outstanding) into the smart forecast. Weight% controls the blend fraction.', color: '#7c3aed' },
    due_flat: { label: 'Due This Month (Flat)', desc: 'All invoices with dueDate in this month × flat weight. Simple fallback — disable when Smart Per-Customer is ON to avoid double-counting.', color: '#f59e0b' },
    overdue_flat: { label: 'Overdue Balance (Flat)', desc: 'All currently overdue invoices × flat weight. Disable when Smart is ON.', color: '#dc2626' },
    commitments_flat: { label: 'Commitments (Flat)', desc: 'Total committed payment amounts for this month × flat weight. Replaces base if larger.', color: '#16a34a' },
};
export default function AnalyticsPage() {
    const searchParams = useSearchParams();
    const router = useRouter();
    const [tab, setTab] = useState(() => searchParams.get('tab') || 'dso');
    const [snapshots, setSnapshots] = useState([]);
    const [aging, setAging] = useState([]);
    const [loading, setLoading] = useState(true);
    const load = () => {
        setLoading(true);
        Promise.all([
            fetch('/api/analytics/snapshots').then(r => r.ok ? r.json() : []).catch(() => []),
            fetch('/api/analytics/aging').then(r => r.ok ? r.json() : []).catch(() => []),
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ]).then(([s, a]) => {
            setSnapshots(s ?? []);
            setAging(a ?? []);
            setLoading(false);
        }).catch(() => setLoading(false));
    };
    useEffect(() => { load(); }, []);
    return (<div className="p-4 md:p-5 flex flex-col gap-4 h-full overflow-hidden bg-[#f4f3ef]">
      <div>
        <h2 className="text-[15px] font-semibold text-gray-900">Analytics</h2>
        <p className="text-[12px] text-gray-500 mt-0.5">Trends based on upload snapshots and payment history</p>
      </div>

      <div className="flex gap-1 p-1 bg-white border border-[#e0ddd4] rounded-lg w-fit shadow-sm">
        {[['dso', 'DSO Trend'], ['aging', 'Aging Trend']].map(([k, l]) => (<button key={k} onClick={() => { setTab(k); router.replace(`/analytics?tab=${k}`, { scroll: false }); }} className={`px-4 py-1.5 rounded-md text-[12.5px] font-medium transition-all ${tab === k ? 'bg-[#18181b] text-white shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
            {l}
          </button>))}
      </div>

      {loading ? (<div className="bg-white border border-[#e0ddd4] rounded-xl p-12 text-center">
          <svg className="w-6 h-6 animate-spin mx-auto text-gray-300" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
          </svg>
          <p className="text-[12px] text-gray-400 mt-3">Loading…</p>
        </div>) : (<>
          {tab === 'dso' && <DsoChart data={snapshots}/>}
          {tab === 'aging' && <AgingChart data={aging}/>}
        </>)}
    </div>);
}
// ── Month Picker ───────────────────────────────────────────────────────────────
function MonthPicker({ data, selectedMonths, toggleMonth, setSelectedMonths }) {
    const scrollRef = useRef(null);
    const currentMonthRef = useRef(null);
    // Scroll current month to centre on mount / when data changes
    useEffect(() => {
        const el = scrollRef.current;
        const btn = currentMonthRef.current;
        if (!el || !btn)
            return;
        const btnLeft = btn.offsetLeft;
        const btnWidth = btn.offsetWidth;
        const containerWidth = el.offsetWidth;
        el.scrollLeft = btnLeft - containerWidth / 2 + btnWidth / 2;
    }, [data]);
    function scroll(dir) {
        const el = scrollRef.current;
        if (!el)
            return;
        el.scrollBy({ left: dir === 'right' ? 200 : -200, behavior: 'smooth' });
    }
    return (<div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm px-3 py-2.5 flex items-center gap-2">
      {/* Prev arrow */}
      <button onClick={() => scroll('left')} className="shrink-0 w-7 h-7 flex items-center justify-center rounded-md border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-500 transition-colors">
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7"/>
        </svg>
      </button>

      {/* Scrollable month buttons */}
      <div ref={scrollRef} className="flex gap-1.5 overflow-x-hidden flex-1" style={{ scrollbarWidth: 'none' }}>
        {data.map(d => {
            const checked = selectedMonths.has(d.month);
            const atMax = selectedMonths.size >= 6 && !checked;
            const isCurrent = !d.isFuture && data.findIndex(x => x.isFuture) === data.indexOf(d) + 1;
            return (<button key={d.month} ref={isCurrent ? currentMonthRef : undefined} onClick={() => !atMax && toggleMonth(d.month)} title={atMax ? 'Max 6 months selected' : d.isFuture ? 'Future month' : 'Past month'} className={`flex flex-col items-center px-2.5 py-1.5 rounded-lg border text-[11.5px] font-medium shrink-0 transition-all select-none
                ${isCurrent ? 'ring-2 ring-[#1b4f99] ring-offset-1' : ''}
                ${checked
                    ? 'bg-[#18181b] border-[#18181b] text-white'
                    : atMax
                        ? 'bg-[#f4f3ef] border-[#e0ddd4] text-gray-300 cursor-not-allowed'
                        : d.isFuture
                            ? 'bg-blue-50 border-blue-200 text-blue-700 hover:border-blue-400 cursor-pointer'
                            : 'bg-[#f4f3ef] border-[#e0ddd4] text-gray-600 hover:border-[#1b4f99] hover:bg-white cursor-pointer'}`}>
              <span>{d.month.slice(0, -3)}</span>
              <span className={`text-[8.5px] leading-tight ${checked ? 'text-white/60' : d.isFuture ? 'text-blue-400' : 'text-gray-400'}`}>
                {d.month.slice(-2)}
              </span>
            </button>);
        })}
      </div>

      {/* Next arrow */}
      <button onClick={() => scroll('right')} className="shrink-0 w-7 h-7 flex items-center justify-center rounded-md border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-500 transition-colors">
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7"/>
        </svg>
      </button>

      {/* Selection count + clear */}
      <div className="shrink-0 flex items-center gap-2 pl-1 border-l border-[#e0ddd4]">
        <span className="text-[11px] text-gray-500 whitespace-nowrap">{selectedMonths.size}/6</span>
        {selectedMonths.size > 0 && (<button onClick={() => setSelectedMonths(new Set())} className="text-[11px] text-gray-400 hover:text-red-500 transition-colors" title="Clear selection">✕</button>)}
      </div>
    </div>);
}
// ── Collections Forecast (chart + table combined) ──────────────────────────────
function ForecastSection({ data, formula, formulaCfg: initialFormulaCfg, onRefresh }) {
    const [projections, setProjections] = useState({});
    const [saving, setSaving] = useState(false);
    const [dirty, setDirty] = useState(false);
    // Selected months as checkboxes — default first 6
    const [selectedMonths, setSelectedMonths] = useState(new Set());
    const fileRef = useRef(null);
    const { toast } = useToast();
    // Init selected months: 3 past + current + 2 future (centred on now)
    useEffect(() => {
        if (data.length > 0 && selectedMonths.size === 0) {
            // Find the current month in the data array
            const now = new Date();
            const currentLabel = now.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
            const curIdx = data.findIndex(d => d.month === currentLabel);
            const startIdx = curIdx >= 0 ? Math.max(0, curIdx - 3) : Math.max(0, data.length - 6);
            setSelectedMonths(new Set(data.slice(startIdx, startIdx + 6).map(d => d.month)));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [data]);
    // Init projections from API data
    useEffect(() => {
        const init = {};
        data.forEach(d => { if (d.projection !== null)
            init[d.month] = String(d.projection); });
        setProjections(init);
        setDirty(false);
    }, [data]);
    function setProjection(month, val) {
        setProjections(p => ({ ...p, [month]: val }));
        setDirty(true);
    }
    async function saveProjections() {
        setSaving(true);
        const nums = {};
        Object.entries(projections).forEach(([k, v]) => { if (v)
            nums[k] = parseFloat(v) || 0; });
        await fetch('/api/analytics/forecast', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projections: nums }),
        });
        setSaving(false);
        setDirty(false);
        toast('Projections saved');
        onRefresh();
    }
    async function handleProjectionUpload(file) {
        const XLSX = await import('xlsx');
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(ws);
        const updated = { ...projections };
        rows.forEach(row => {
            const month = String(row['Month'] || row['month'] || '');
            const proj = row['Projection'] || row['projection'] || row['Amount'] || row['amount'];
            if (month && proj)
                updated[month] = String(parseFloat(String(proj)) || 0);
        });
        setProjections(updated);
        setDirty(true);
        toast(`Loaded ${rows.length} projection rows — click Save to apply`);
    }
    function toggleMonth(month) {
        setSelectedMonths(prev => {
            const next = new Set(prev);
            if (next.has(month)) {
                next.delete(month);
            }
            else if (next.size < 6) {
                next.add(month);
            }
            else {
                toast('Maximum 6 months can be selected', 'warning');
            }
            return next;
        });
    }
    // Filter to selected months — fall back to centred-on-now 6 months if none selected yet
    const filtered = selectedMonths.size > 0
        ? data.filter(d => selectedMonths.has(d.month))
        : (() => {
            const now = new Date();
            const cur = now.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
            const idx = data.findIndex(d => d.month === cur);
            const start = idx >= 0 ? Math.max(0, idx - 3) : Math.max(0, data.length - 6);
            return data.slice(start, start + 6);
        })();
    // Chart data
    const BARS = [
        { key: 'outstanding', label: 'Outstanding', color: '#dc2626' },
        { key: 'collected', label: 'Collected', color: '#16a34a' },
        { key: 'forecast', label: 'Forecast', color: '#1b4f99' },
        { key: 'projection', label: 'Projection', color: '#7c3aed' },
    ];
    const maxVal = Math.max(...filtered.flatMap(d => [
        d.outstanding, d.collected,
        d.isFuture ? d.forecast : 0,
        parseFloat(projections[d.month] || '0') || 0,
    ]), 1);
    return (<div className="flex flex-col gap-4">

      {/* ── Month selector — single scrollable row with prev/next arrows ── */}
      <MonthPicker data={data} selectedMonths={selectedMonths} toggleMonth={toggleMonth} setSelectedMonths={setSelectedMonths}/>

      {/* ── Chart ── */}
      <div className="bg-white border border-[#e0ddd4] rounded-xl p-5 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="font-semibold text-[13px] text-gray-900">Monthly Overview</h3>
            <p className="text-[11.5px] text-gray-400 mt-0.5">Outstanding exposure, actual collections, forecast & your projections</p>
          </div>
          <div className="flex gap-3 flex-wrap justify-end">
            {BARS.map(b => (<div key={b.key} className="flex items-center gap-1.5 text-[11px] text-gray-600">
                <div className="w-3 h-3 rounded-sm shrink-0" style={{ background: b.color }}/>
                {b.label}
              </div>))}
          </div>
        </div>

        <div className="flex items-end gap-2 pb-2 w-full" style={{ minHeight: 180 }}>
          {filtered.map(d => {
            const proj = parseFloat(projections[d.month] || '0') || 0;
            const vals = [d.outstanding, d.collected, d.isFuture ? d.forecast : 0, proj];
            const colors = BARS.map(b => b.color);
            return (<div key={d.month} className="flex flex-col items-center gap-1 flex-1 min-w-0">
                <div className="flex items-end gap-px w-full justify-center" style={{ height: 144 }}>
                  {vals.map((v, i) => (<div key={i} style={{
                        height: v > 0 ? `${Math.max((v / maxVal) * 144, 3)}px` : '0px',
                        background: colors[i],
                        opacity: i === 2 && !d.isFuture ? 0 : 1, // hide forecast bar for past months
                    }} title={`${BARS[i].label}: ${formatCurrency(v)}`} className="flex-1 rounded-t-sm transition-all min-w-[4px] max-w-[18px]"/>))}
                </div>
                <span className={`text-[9.5px] text-center whitespace-nowrap ${d.isFuture ? 'text-blue-500 font-medium' : 'text-gray-500'}`}>
                  {d.month}{d.isFuture ? ' ▸' : ''}
                </span>
              </div>);
        })}
        </div>
      </div>

      {/* ── Table + projection inputs ── */}
      <div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm overflow-hidden">
        <div className="px-4 py-3 bg-[#f0efe9] border-b border-[#e0ddd4] flex items-center gap-3">
          <h3 className="font-semibold text-[13px] text-gray-900">Monthly Data</h3>
          <span className="text-[11.5px] text-gray-500">Enter projections directly or upload Excel</span>
          <div className="ml-auto flex gap-2 items-center">
            {dirty && <span className="text-[11px] text-amber-600 font-medium">Unsaved changes</span>}
            <button onClick={() => fileRef.current?.click()} className="flex items-center gap-1.5 px-3 py-1.5 border border-[#c5c2ae] bg-white hover:bg-[#f4f3ef] text-gray-600 text-[12px] font-medium rounded-lg transition-colors">
              <svg className="w-3.5 h-3.5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
              Upload Excel
            </button>
            <button onClick={saveProjections} disabled={saving || !dirty} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-40 text-white text-[12px] font-medium rounded-lg transition-colors">
              {saving ? 'Saving…' : 'Save Projections'}
            </button>
          </div>
          <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) {
        handleProjectionUpload(f);
        e.target.value = '';
    } }}/>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="border-b border-[#e0ddd4]">
                <th className="text-left px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Month</th>
                <th className="text-right px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">
                  <span className="flex items-center justify-end gap-1.5" title="Past months: cumulative incl. overdues. Future months: due in that month only.">
                    <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: '#dc2626' }}/>
                    Outstanding
                    <span className="text-gray-400 font-normal normal-case">(past: incl. overdue · future: month only)</span>
                  </span>
                </th>
                <th className="text-right px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">
                  <span className="flex items-center justify-end gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: '#16a34a' }}/>
                    Collected (Actual)
                  </span>
                </th>
                <th className="text-right px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">
                  <span className="flex items-center justify-end gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: '#1b4f99' }}/>
                    Forecast
                  </span>
                </th>
                <th className="text-right px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">
                  <span className="flex items-center justify-end gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: '#7c3aed' }}/>
                    Your Projection
                  </span>
                </th>
                <th className="px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] text-center">vs Forecast</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0efe9]">
              {filtered.map((d, i) => {
            const proj = projections[d.month];
            const projNum = proj ? parseFloat(proj) || 0 : null;
            const vs = projNum !== null ? projNum - d.forecast : null;
            return (<tr key={i} className={`${d.isFuture ? 'bg-blue-50/20' : 'hover:bg-[#fafaf7]'} transition-colors`}>
                    <td className="px-4 py-2.5 font-semibold text-gray-900">
                      {d.month}
                      {d.isFuture && <span className="ml-2 text-[10px] bg-blue-100 text-blue-600 px-1.5 py-0.5 rounded font-medium">Future</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-red-600 font-medium">
                      {d.outstanding > 0 ? formatCurrency(d.outstanding) : <span className="text-gray-300">—</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-green-700 font-semibold">
                      {!d.isFuture && d.collected > 0 ? formatCurrency(d.collected) : <span className="text-gray-300">—</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-blue-700">
                      {formatCurrency(d.forecast)}
                    </td>
                    <td className="px-4 py-2">
                      <div className="flex justify-end">
                        <input type="number" value={proj ?? ''} onChange={e => setProjection(d.month, e.target.value)} placeholder="Enter ₹" className="w-32 border border-[#c5c2ae] rounded px-2 py-1 text-[12px] text-right tabular-nums text-purple-700 bg-[#f4f3ef] focus:outline-none focus:border-purple-400 focus:ring-1 focus:ring-purple-200 focus:bg-white placeholder:text-gray-300"/>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-center text-[12px]">
                      {vs !== null ? (<span className={`font-semibold tabular-nums ${vs >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                          {vs >= 0 ? '+' : ''}{formatCurrency(vs)}
                        </span>) : <span className="text-gray-300">—</span>}
                    </td>
                  </tr>);
        })}
            </tbody>
          </table>
        </div>
        <div className="px-4 py-2.5 bg-[#f9f9f7] border-t border-[#f0efe9] text-[11px] text-gray-400">
          Outstanding = all unpaid invoices due up to end of that month (overdue + current due) ·
          Forecast = smart formula (see below) · Projection = your manual target
        </div>
      </div>

      {/* ── Formula Editor ── */}
      <FormulaEditor initialCfg={initialFormulaCfg} onSaved={onRefresh}/>
    </div>);
}
// ── Formula Editor ────────────────────────────────────────────────────────────
const DEFAULT_CFG = {
    components: [
        { key: 'per_customer', enabled: true, weight: 1.00 },
        { key: 'hist_blend', enabled: true, weight: 0.25 },
        { key: 'due_flat', enabled: false, weight: 0.70 },
        { key: 'overdue_flat', enabled: false, weight: 0.25 },
        { key: 'commitments_flat', enabled: false, weight: 0.85 },
    ],
};
function FormulaEditor({ initialCfg, onSaved }) {
    const [cfg, setCfg] = useState(initialCfg ?? DEFAULT_CFG);
    const [saving, setSaving] = useState(false);
    const [dirty, setDirty] = useState(false);
    const { toast } = useToast();
    useEffect(() => { if (initialCfg) {
        setCfg(initialCfg);
        setDirty(false);
    } }, [initialCfg]);
    function toggleComponent(key) {
        setCfg(prev => ({ components: prev.components.map(c => c.key === key ? { ...c, enabled: !c.enabled } : c) }));
        setDirty(true);
    }
    function setWeight(key, val) {
        const n = Math.min(1, Math.max(0, parseFloat(val) / 100 || 0));
        setCfg(prev => ({ components: prev.components.map(c => c.key === key ? { ...c, weight: n } : c) }));
        setDirty(true);
    }
    const previewStr = (() => {
        const parts = cfg.components.filter(c => c.enabled).map(c => {
            const meta = FORMULA_META[c.key];
            return `(${meta?.label} × ${Math.round(c.weight * 100)}%)`;
        });
        return parts.length ? `Forecast = ${parts.join(' + ')}` : 'No components selected — forecast will be 0';
    })();
    async function save() {
        setSaving(true);
        await fetch('/api/analytics/forecast', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ formulaCfg: cfg }),
        });
        setSaving(false);
        setDirty(false);
        toast('Formula saved — recalculating…');
        onSaved();
    }
    return (<div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 bg-[#f0efe9] border-b border-[#e0ddd4] flex items-center gap-3">
        <div className="w-6 h-6 rounded-full bg-[#1b4f99]/15 flex items-center justify-center shrink-0">
          <span className="text-[#1b4f99] text-[13px] font-bold">ƒ</span>
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-[13px] font-semibold text-gray-900">Forecast Formula</p>
          <p className="text-[11px] text-gray-400">Click chips to include/exclude · edit weight % per component</p>
        </div>
        {dirty && (<button onClick={save} disabled={saving} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[12px] font-medium rounded-lg transition-colors">
            {saving ? 'Saving…' : 'Apply & Save'}
          </button>)}
      </div>

      <div className="p-4 space-y-4">
        {/* Component chips */}
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-2.5">Data Components — click to toggle</p>
          <div className="flex gap-2 flex-wrap">
            {cfg.components.map(comp => {
            const meta = FORMULA_META[comp.key];
            return (<div key={comp.key} className={`flex items-center gap-0 rounded-lg border overflow-hidden transition-all ${comp.enabled ? 'border-transparent shadow-sm' : 'border-[#e0ddd4] opacity-60'}`} style={comp.enabled ? { borderColor: meta.color + '60' } : {}}>
                  {/* Chip toggle */}
                  <button onClick={() => toggleComponent(comp.key)} title={meta.desc} className="flex items-center gap-2 px-3 py-2 text-[12px] font-medium transition-colors" style={comp.enabled ? { background: meta.color + '15', color: meta.color } : { background: '#f4f3ef', color: '#9ca3af' }}>
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: comp.enabled ? meta.color : '#d1d5db' }}/>
                    {meta.label}
                    <span className="text-[10px]">{comp.enabled ? '✓' : '+'}</span>
                  </button>
                  {/* Weight input — only when enabled */}
                  {comp.enabled && (<div className="flex items-center border-l px-2 py-1.5 gap-1" style={{ borderColor: meta.color + '40', background: meta.color + '08' }}>
                      <input type="number" min="0" max="100" step="5" value={Math.round(comp.weight * 100)} onChange={e => setWeight(comp.key, e.target.value)} className="w-10 text-center text-[12px] font-semibold bg-transparent border-0 focus:outline-none focus:ring-1 focus:ring-current rounded" style={{ color: meta.color }}/>
                      <span className="text-[11px] font-semibold" style={{ color: meta.color + 'aa' }}>%</span>
                    </div>)}
                </div>);
        })}
          </div>
        </div>

        {/* Live formula preview */}
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-1.5">Formula Preview</p>
          <code className="block text-[12px] font-mono bg-[#f4f3ef] border border-[#e0ddd4] rounded-lg px-4 py-2.5 text-[#1b4f99] break-all">
            {previewStr}
          </code>
        </div>

        {/* Warnings */}
        {cfg.components.find(c => c.key === 'per_customer' && c.enabled) &&
            cfg.components.some(c => ['due_flat', 'overdue_flat'].includes(c.key) && c.enabled) && (<div className="flex items-center gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-[11.5px] text-amber-800">
            <span className="text-amber-500 shrink-0">⚠</span>
            Smart Per-Customer and Flat components are both ON — this may double-count outstanding amounts. Disable the Flat components when Smart is enabled.
          </div>)}

        {/* Component descriptions */}
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          {cfg.components.filter(c => c.enabled).map(c => (<p key={c.key} className="text-[11px] text-gray-500">
              <span className="font-semibold" style={{ color: FORMULA_META[c.key]?.color }}>{FORMULA_META[c.key]?.label}:</span>{' '}
              {FORMULA_META[c.key]?.desc}
            </p>))}
        </div>
      </div>
    </div>);
}
// ── DSO Chart ─────────────────────────────────────────────────────────────────
function DsoChart({ data }) {
    const scrollRef = useRef(null);
    const [filter, setFilter] = useState(() => {
        if (data.length < 2)
            return 'daily';
        const dates = data.map(d => new Date(d.uploadedAt)).sort((a, b) => a.getTime() - b.getTime());
        const spanDays = (dates[dates.length - 1].getTime() - dates[0].getTime()) / 86400000;
        if (spanDays > 90)
            return 'monthly';
        if (spanDays > 21)
            return 'weekly';
        return 'daily';
    });
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');
    const [isDragging, setIsDragging] = useState(false);
    const dragStart = useRef({ x: 0, scrollLeft: 0 });
    // Group data by interval, keep latest per date
    const grouped = data.reduce((acc, d) => {
        const dt = new Date(d.uploadedAt);
        let key;
        if (filter === 'daily')
            key = dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        else if (filter === 'weekly') {
            const start = new Date(dt);
            start.setDate(start.getDate() - start.getDay());
            key = start.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) + ' week';
        }
        else {
            key = dt.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
        }
        const existing = acc.get(key);
        if (!existing || new Date(d.uploadedAt) > new Date(existing.uploadedAt))
            acc.set(key, d);
        return acc;
    }, new Map());
    let points = Array.from(grouped.values())
        .filter(d => {
        if (fromDate && new Date(d.uploadedAt) < new Date(fromDate))
            return false;
        if (toDate) {
            const t = new Date(toDate);
            t.setDate(t.getDate() + 1);
            if (new Date(d.uploadedAt) > t)
                return false;
        }
        return true;
    })
        .sort((a, b) => new Date(a.uploadedAt).getTime() - new Date(b.uploadedAt).getTime());
    // Always show at least 10 datapoints at the end, but respect filter
    const minPoints = 10;
    const recentStart = Math.max(0, points.length - minPoints);
    const displayed = points.slice(recentStart);
    // Scroll to end on mount/data change
    useEffect(() => {
        if (scrollRef.current) {
            scrollRef.current.scrollLeft = scrollRef.current.scrollWidth;
        }
    }, [displayed.length, filter]);
    if (data.length < 2)
        return <EmptyState msg="Not enough upload snapshots for DSO trend. Upload at least 2 datasets."/>;
    const maxDso = Math.max(...displayed.map(d => d.dso), 1);
    const ptW = 60;
    const chartW = Math.max(400, displayed.length * ptW + 80);
    const h = 320;
    const pad = 55;
    const pts = displayed.map((d, i) => ({
        x: pad + (i / (displayed.length - 1 || 1)) * (chartW - pad * 2),
        y: h - pad - ((d.dso / maxDso) * (h - pad * 2)),
        dso: d.dso, label: d.label || new Date(d.uploadedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
        fullLabel: new Date(d.uploadedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' }),
    }));
    const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
    const handleMouseDown = (e) => {
        if (!scrollRef.current)
            return;
        setIsDragging(true);
        dragStart.current = { x: e.pageX - scrollRef.current.offsetLeft, scrollLeft: scrollRef.current.scrollLeft };
    };
    const handleMouseMove = (e) => {
        if (!isDragging || !scrollRef.current)
            return;
        const x = e.pageX - scrollRef.current.offsetLeft;
        scrollRef.current.scrollLeft = dragStart.current.scrollLeft - (x - dragStart.current.x);
    };
    const handleMouseUp = () => setIsDragging(false);
    return (<div className="bg-white border border-[#e0ddd4] rounded-xl p-3 shadow-sm">
      <div className="flex items-center justify-between gap-3 mb-1 flex-wrap">
        <h3 className="font-semibold text-[13px] text-gray-900">DSO Trend</h3>
        <div className="flex items-center gap-2 flex-wrap">
          <select value={filter} onChange={e => setFilter(e.target.value)} className="border border-[#c5c2ae] rounded-lg px-2 py-1 text-[11.5px] bg-white">
            <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
          </select>
          <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className="border border-[#c5c2ae] rounded-lg px-2 py-1 text-[11.5px] w-[130px]"/>
          <span className="text-[11px] text-gray-400">to</span>
          <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className="border border-[#c5c2ae] rounded-lg px-2 py-1 text-[11.5px] w-[130px]"/>
        </div>
      </div>
      <div ref={scrollRef} className="overflow-x-auto pb-8 cursor-grab active:cursor-grabbing select-none" onMouseDown={handleMouseDown} onMouseMove={handleMouseMove} onMouseUp={handleMouseUp} onMouseLeave={handleMouseUp}>
        <svg width={chartW} height={h} className="min-w-full">
          {[0.25, 0.5, 0.75, 1].map(f => {
            const y = h - pad - f * (h - pad * 2);
            return <g key={f}>
              <line x1={pad} y1={y} x2={chartW - pad} y2={y} stroke="#e0ddd4" strokeWidth="1" strokeDasharray="4,4"/>
              <text x={pad - 4} y={y + 4} fontSize="9" fill="#9ca3af" textAnchor="end">{Math.round(maxDso * f)}</text>
            </g>;
        })}
          <path d={path} fill="none" stroke="#1b4f99" strokeWidth="2.5" strokeLinejoin="round"/>
          {pts.map((p, i) => (<g key={i}>
              <circle cx={p.x} cy={p.y} r="4" fill="#1b4f99"/>
              <text x={p.x} y={h - 25} fontSize="6.5" fill="#6b7280" textAnchor="end" transform={`rotate(-60,${p.x},${h - 25})`}>{p.fullLabel}</text>
              <text x={p.x} y={p.y - 10} fontSize="10" fill="#1b4f99" textAnchor="middle" fontWeight="600">{p.dso}d</text>
            </g>))}
        </svg>
      </div>
      <div className="mt-8 grid grid-cols-3 gap-2">
        {[
            { label: 'Latest DSO', value: `${displayed[displayed.length - 1]?.dso ?? '—'}d` },
            { label: 'Trend', value: displayed.length >= 2 ? (displayed[displayed.length - 1].dso < displayed[0].dso ? '↓ Improving' : displayed[displayed.length - 1].dso > displayed[0].dso ? '↑ Worsening' : '→ Stable') : '—' },
            { label: 'Points', value: displayed.length.toString() },
        ].map(s => (<div key={s.label} className="bg-[#f4f3ef] rounded-lg px-2 py-2 text-center">
            <p className="text-[9px] font-semibold uppercase tracking-[0.07em] text-gray-400">{s.label}</p>
            <p className="text-[13px] font-semibold text-gray-800 mt-0.5">{s.value}</p>
          </div>))}
      </div>
    </div>);
}
// ── Aging Chart ────────────────────────────────────────────────────────────────
function AgingChart({ data }) {
    const scrollRef = useRef(null);
    const [filter, setFilter] = useState(() => {
        if (data.length < 2)
            return 'daily';
        const dates = data.map(d => new Date(d.label)).sort((a, b) => a.getTime() - b.getTime());
        const spanDays = (dates[dates.length - 1].getTime() - dates[0].getTime()) / 86400000;
        if (spanDays > 90)
            return 'monthly';
        if (spanDays > 21)
            return 'weekly';
        return 'daily';
    });
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');
    // Group data by interval, keep latest per date
    const grouped = data.reduce((acc, d) => {
        const dt = new Date(d.label);
        let key;
        if (filter === 'daily')
            key = dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        else if (filter === 'weekly') {
            const start = new Date(dt);
            start.setDate(start.getDate() - start.getDay());
            key = start.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        }
        else {
            key = dt.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
        }
        if (!acc.has(key))
            acc.set(key, d);
        return acc;
    }, new Map());
    let points = Array.from(grouped.values())
        .filter(d => {
        if (fromDate && new Date(d.label) < new Date(fromDate))
            return false;
        if (toDate) {
            const t = new Date(toDate);
            t.setDate(t.getDate() + 1);
            if (new Date(d.label) > t)
                return false;
        }
        return true;
    })
        .sort((a, b) => new Date(a.label).getTime() - new Date(b.label).getTime());
    const minPoints = 10;
    const recentStart = Math.max(0, points.length - minPoints);
    const displayed = points.slice(recentStart);
    useEffect(() => {
        if (scrollRef.current)
            scrollRef.current.scrollLeft = scrollRef.current.scrollWidth;
    }, [displayed.length, filter]);
    if (data.length < 1)
        return <EmptyState msg="Not enough upload snapshots for aging trend."/>;
    const buckets = [
        { key: 'bucket1_30', label: '1-30d', color: '#f59e0b' },
        { key: 'bucket31_60', label: '31-60d', color: '#f97316' },
        { key: 'bucket61_90', label: '61-90d', color: '#ef4444' },
        { key: 'bucket90plus', label: '90+d', color: '#991b1b' },
    ];
    const maxVal = Math.max(...displayed.flatMap(d => buckets.map(b => d[b.key])), 1);
    const barW = 40;
    return (<div className="bg-white border border-[#e0ddd4] rounded-xl p-5 shadow-sm">
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
        <h3 className="font-semibold text-[13px] text-gray-900">Aging Trend</h3>
        <div className="flex items-center gap-2 flex-wrap">
          <select value={filter} onChange={e => setFilter(e.target.value)} className="border border-[#c5c2ae] rounded-lg px-2 py-1 text-[11.5px] bg-white">
            <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
          </select>
          <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className="border border-[#c5c2ae] rounded-lg px-2 py-1 text-[11.5px] w-[130px]"/>
          <span className="text-[11px] text-gray-400">to</span>
          <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className="border border-[#c5c2ae] rounded-lg px-2 py-1 text-[11.5px] w-[130px]"/>
        </div>
      </div>
      <div className="flex gap-3 mb-3 flex-wrap">
        {buckets.map(b => (<div key={b.key} className="flex items-center gap-1.5 text-[11px] text-gray-600">
            <div className="w-3 h-3 rounded-sm" style={{ background: b.color }}/>
            {b.label}
          </div>))}
      </div>
      <div ref={scrollRef} className="flex items-end gap-2 h-64 overflow-x-auto pb-2">
        {displayed.map((snap, si) => (<div key={si} className="flex flex-col items-center gap-1 min-w-[60px]" title={snap.label}>
            <div className="flex items-end gap-0.5 h-52">
              {buckets.map(b => {
                const pct = maxVal > 0 ? (snap[b.key] / maxVal) * 100 : 0;
                return (<div key={b.key} title={`${b.label}: ${formatCurrency(snap[b.key])}`} style={{ height: `${Math.max(pct, snap[b.key] > 0 ? 2 : 0)}%`, background: b.color }} className="w-4 rounded-t-sm transition-all cursor-pointer"/>);
            })}
            </div>
            <span className="text-[8.5px] text-gray-400 text-center whitespace-nowrap" style={{ writingMode: 'vertical-rl', textOrientation: 'mixed' }}>
              {snap.label}
            </span>
          </div>))}
      </div>
    </div>);
}
function EmptyState({ msg }) {
    return (<div className="bg-white border border-[#e0ddd4] rounded-xl p-12 text-center">
      <div className="text-3xl mb-3">📊</div>
      <p className="text-[13px] font-medium text-gray-600">Not enough data yet</p>
      <p className="text-[12px] text-gray-400 mt-1 max-w-sm mx-auto">{msg}</p>
    </div>);
}
