'use client';
import { apiFetch } from '@/lib/apiFetch';
import { useEffect, useState, useRef } from 'react';
import { formatCurrency } from '@/lib/utils';
import { useToast } from '@/lib/toast';
const FORMULA_META = {
    per_customer: { label: 'Smart Per-Customer', desc: 'Each open invoice is assigned an expected collection date using amount-weighted historical payment latency (Payment Date − Due Date). The uploaded Excel delay is the minimum; verified payment history may increase it but never shorten it. Customers missing both sources use a 15-day delay after due date.', color: '#1b4f99' },
    due_flat: { label: 'Due This Month (Flat)', desc: 'All invoices with dueDate in this month × flat weight. Simple fallback — disable when Smart Per-Customer is ON to avoid double-counting.', color: '#f59e0b' },
    overdue_flat: { label: 'Overdue Balance (Flat)', desc: 'All currently overdue invoices × flat weight. Disable when Smart is ON.', color: '#dc2626' },
    commitments_flat: { label: 'Commitments (Flat)', desc: 'Total committed payment amounts for this month × flat weight. Replaces base if larger.', color: '#16a34a' },
};
function MonthPicker({ data, selectedMonths, toggleMonth, setSelectedMonths }) {
    const scrollRef = useRef(null);
    const currentMonthRef = useRef(null);
    useEffect(() => {
        const el = scrollRef.current;
        const btn = currentMonthRef.current;
        if (!el || !btn)
            return;
        el.scrollLeft = btn.offsetLeft - el.offsetWidth / 2 + btn.offsetWidth / 2;
    }, [data]);
    function scroll(dir) {
        scrollRef.current?.scrollBy({ left: dir === 'right' ? 200 : -200, behavior: 'smooth' });
    }
    return (<div className="forecast-month-picker bg-white border border-[#e0ddd4] rounded-xl shadow-sm px-3 py-2.5 flex items-center gap-2">
      <button onClick={() => scroll('left')} className="shrink-0 w-7 h-7 flex items-center justify-center rounded-md border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-500 transition-colors">
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7"/></svg>
      </button>
      <div ref={scrollRef} className="flex gap-1.5 overflow-x-auto flex-1 min-w-0" style={{ scrollbarWidth: 'none' }}>
        {data.map(d => {
            const checked = selectedMonths.has(d.month);
            const atMax = selectedMonths.size >= 6 && !checked;
            const isCurrent = !d.isFuture && data.findIndex(x => x.isFuture) === data.indexOf(d) + 1;
            return (<button key={d.month} ref={isCurrent ? currentMonthRef : undefined} onClick={() => !atMax && toggleMonth(d.month)} title={atMax ? 'Max 6 months selected' : d.isFuture ? 'Future month' : 'Past month'} className={`flex flex-col items-center px-2.5 py-1.5 rounded-lg border text-[11.5px] font-medium shrink-0 transition-all select-none
                ${isCurrent ? 'ring-2 ring-[#1b4f99] ring-offset-1' : ''}
                ${checked ? 'bg-[#18181b] border-[#18181b] text-white' : atMax ? 'bg-[#f4f3ef] border-[#e0ddd4] text-gray-300 cursor-not-allowed' : d.isFuture ? 'bg-blue-50 border-blue-200 text-blue-700 hover:border-blue-400 cursor-pointer' : 'bg-[#f4f3ef] border-[#e0ddd4] text-gray-600 hover:border-[#1b4f99] hover:bg-white cursor-pointer'}`}>
              <span>{d.month.slice(0, -3)}</span>
              <span className={`text-[8.5px] leading-tight ${checked ? 'text-white/60' : d.isFuture ? 'text-blue-400' : 'text-gray-400'}`}>{d.month.slice(-2)}</span>
            </button>);
        })}
      </div>
      <button onClick={() => scroll('right')} className="shrink-0 w-7 h-7 flex items-center justify-center rounded-md border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-500 transition-colors">
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7"/></svg>
      </button>
      <div className="shrink-0 flex items-center gap-2 pl-1 border-l border-[#e0ddd4]">
        <span className="text-[11px] text-gray-500 whitespace-nowrap">{selectedMonths.size}/6</span>
        {selectedMonths.size > 0 && (<button onClick={() => setSelectedMonths(new Set())} className="text-[11px] text-gray-400 hover:text-red-500 transition-colors">✕</button>)}
      </div>
    </div>);
}
export default function MonthlyTab() {
    const [forecast, setForecast] = useState([]);
    const [forecastFormula, setForecastFormula] = useState(null);
    const [formulaCfg, setFormulaCfg] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [projections, setProjections] = useState({});
    const [saving, setSaving] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [selectedMonths, setSelectedMonths] = useState(new Set());
    const fileRef = useRef(null);
    const { toast } = useToast();
    function buildEmptyMonths() {
        const now = new Date();
        const rows = [];
        for (let i = -18; i <= 12; i++) {
            const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
            rows.push({ month: d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }), outstanding: 0, collected: 0, forecast: 0, projection: null, isFuture: i > 0 });
        }
        return rows;
    }
    const load = async () => {
        setLoading(true);
        setLoadError('');
        try {
            const response = await apiFetch('/api/analytics/forecast', { cache: 'no-store' });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.detail || payload.error || `Forecast request failed (${response.status})`);
            if (!payload || !Array.isArray(payload.rows)) throw new Error('Forecast API returned an unexpected response.');
            setForecast(payload.rows);
            setForecastFormula(payload.formula ?? null);
            setFormulaCfg(payload.formulaCfg ?? null);
        } catch (error) {
            setLoadError(error?.message || 'Unable to load forecast data.');
        } finally {
            setLoading(false);
        }
    };
    useEffect(() => { load(); }, []);
    useEffect(() => {
        if (forecast.length > 0 && selectedMonths.size === 0) {
            const now = new Date();
            const currentLabel = now.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
            const curIdx = forecast.findIndex(d => d.month === currentLabel);
            const startIdx = curIdx >= 0 ? Math.max(0, curIdx - 3) : Math.max(0, forecast.length - 6);
            setSelectedMonths(new Set(forecast.slice(startIdx, startIdx + 6).map(d => d.month)));
        }
    }, [forecast]);
    useEffect(() => {
        const init = {};
        forecast.forEach(d => { if (d.projection !== null)
            init[d.month] = String(d.projection); });
        setProjections(init);
        setDirty(false);
    }, [forecast]);
    function setProjection(month, val) {
        setProjections(p => ({ ...p, [month]: val }));
        setDirty(true);
    }
    async function saveProjections() {
        setSaving(true);
        const nums = {};
        Object.entries(projections).forEach(([k, v]) => { if (v)
            nums[k] = parseFloat(v) || 0; });
        try {
            const response = await apiFetch('/api/analytics/forecast', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ projections: nums }),
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.detail || payload.error || 'Unable to save projections');
            setDirty(false);
            toast('Projections saved');
            await load();
        } catch (error) {
            toast(error?.message || 'Unable to save projections', 'error');
        } finally {
            setSaving(false);
        }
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
    const filtered = selectedMonths.size > 0
        ? forecast.filter(d => selectedMonths.has(d.month))
        : (() => {
            const now = new Date();
            const cur = now.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
            const idx = forecast.findIndex(d => d.month === cur);
            const start = idx >= 0 ? Math.max(0, idx - 3) : Math.max(0, forecast.length - 6);
            return forecast.slice(start, start + 6);
        })();
    const BARS = [
        { key: 'outstanding', label: 'Due', color: '#dc2626' },
        { key: 'collected', label: 'Collected', color: '#16a34a' },
        { key: 'forecast', label: 'Forecast', color: '#1b4f99' },
        { key: 'projection', label: 'Projection', color: '#7c3aed' },
    ];
    const maxVal = Math.max(...filtered.flatMap(d => [
        d.outstanding, d.collected,
        Number(d.forecast) || 0,
        parseFloat(projections[d.month] || '0') || 0,
    ]), 1);
    const currentMonthLabel = new Date().toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
    const totalDue = filtered.filter(row => row.isFuture || row.month === currentMonthLabel).reduce((sum, row) => sum + (Number(row.outstanding) || 0), 0);
    const totalCollected = filtered.reduce((sum, row) => sum + (Number(row.collected) || 0), 0);
    const totalForecast = filtered.filter(row => row.isFuture || row.month === currentMonthLabel).reduce((sum, row) => sum + (Number(row.forecast) || 0), 0);
    return (<div className="flex flex-col gap-4 min-w-0">
      {loadError && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700 flex flex-wrap items-center justify-between gap-2"><span>{loadError}</span><button onClick={load} className="font-semibold underline">Retry</button></div>}
      <div className="grid grid-cols-3 gap-2 forecast-summary">
        <div className="bg-white border border-[#e0ddd4] rounded-xl p-3 shadow-sm min-w-0"><p className="text-[10px] uppercase tracking-wide text-gray-500">Due</p><p className="mt-1 text-[15px] sm:text-lg font-bold text-red-600 tabular-nums truncate">{formatCurrency(totalDue)}</p><p className="text-[10px] text-gray-400">Current and upcoming due</p></div>
        <div className="bg-white border border-[#e0ddd4] rounded-xl p-3 shadow-sm min-w-0"><p className="text-[10px] uppercase tracking-wide text-gray-500">Forecast</p><p className="mt-1 text-[15px] sm:text-lg font-bold text-blue-700 tabular-nums truncate">{formatCurrency(totalForecast)}</p><p className="text-[10px] text-gray-400">Current month + future expected collections</p></div>
        <div className="bg-white border border-[#e0ddd4] rounded-xl p-3 shadow-sm min-w-0"><p className="text-[10px] uppercase tracking-wide text-gray-500">Collected</p><p className="mt-1 text-[15px] sm:text-lg font-bold text-green-700 tabular-nums truncate">{formatCurrency(totalCollected)}</p><p className="text-[10px] text-gray-400">Actual receipts in selected months</p></div>
      </div>
      {loading && <div className="text-[12px] text-gray-400 py-1">Refreshing forecast…</div>}
      {!loading && !loadError && forecast.length === 0 && <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-[12px] text-amber-800">No monthly rows were returned by the forecast API. Check the backend response and database connection, then retry.</div>}
      <MonthPicker data={forecast} selectedMonths={selectedMonths} toggleMonth={toggleMonth} setSelectedMonths={setSelectedMonths}/>

      <div className="bg-white border border-[#e0ddd4] rounded-xl p-3 sm:p-5 shadow-sm min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div>
            <h3 className="font-semibold text-[13px] text-gray-900">Monthly Overview</h3>
            <p className="text-[11.5px] text-gray-400 mt-0.5">Monthly forecasts are saved by upload version; past values stay fixed while new uploads refresh current and future months</p>
          </div>
          <div className="flex gap-3 flex-wrap justify-end">
            {BARS.map(b => (<div key={b.key} className="flex items-center gap-1.5 text-[11px] text-gray-600">
                <div className="w-3 h-3 rounded-sm shrink-0" style={{ background: b.color }}/>
                {b.label}
              </div>))}
          </div>
        </div>
        <div className="flex items-end gap-2 pb-2 w-full overflow-x-auto forecast-chart" style={{ minHeight: 180 }}>
          <div className="flex items-end gap-2 pb-2 w-full min-w-[420px]" style={{ minHeight: 180 }}>
          {filtered.map(d => {
            const proj = parseFloat(projections[d.month] || '0') || 0;
            const vals = [d.outstanding, d.collected, Number(d.forecast) || 0, proj];
            const colors = BARS.map(b => b.color);
            return (<div key={d.month} className="flex flex-col items-center gap-1 flex-1 min-w-0">
                <div className="flex items-end gap-px w-full justify-center" style={{ height: 144 }}>
                  {vals.map((v, i) => (<div key={i} style={{
                        height: v > 0 ? `${Math.max((v / maxVal) * 144, 3)}px` : '0px',
                        background: colors[i],
                        opacity: i === 2 && d.forecast == null ? 0 : 1,
                    }} title={`${BARS[i].label}: ${formatCurrency(v)}`} className="flex-1 rounded-t-sm transition-all min-w-[4px] max-w-[18px]"/>))}
                </div>
                <span className={`text-[9.5px] text-center whitespace-nowrap ${d.isFuture ? 'text-blue-500 font-medium' : 'text-gray-500'}`}>
                  {d.month}{d.isFuture ? ' ▸' : ''}
                </span>
              </div>);
        })}
          </div>
        </div>
      </div>

      <div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm overflow-hidden min-w-0">
        <div className="px-3 sm:px-4 py-3 bg-[#f0efe9] border-b border-[#e0ddd4] flex flex-wrap items-center gap-2 sm:gap-3">
          <h3 className="font-semibold text-[13px] text-gray-900">Monthly Data</h3>
          <span className="text-[11.5px] text-gray-500">Enter projections directly or upload Excel</span>
          <div className="ml-auto flex flex-wrap gap-2 items-center">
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
                    Due / Outstanding <span className="text-gray-400 font-normal normal-case">(past: incl. overdue · future: month only)</span>
                  </span>
                </th>
                <th className="text-right px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">
                  <span className="flex items-center justify-end gap-1.5"><span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: '#16a34a' }}/> Collected (Actual)</span>
                </th>
                <th className="text-right px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">
                  <span className="flex items-center justify-end gap-1.5"><span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: '#1b4f99' }}/> Forecast</span>
                </th>
                <th className="text-right px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">
                  <span className="flex items-center justify-end gap-1.5"><span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: '#7c3aed' }}/> Your Projection</span>
                </th>
                <th className="px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] text-center">vs Forecast</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0efe9]">
              {filtered.map((d, i) => {
            const proj = projections[d.month];
            const projNum = proj ? parseFloat(proj) || 0 : null;
            const vs = projNum !== null && d.forecast != null ? projNum - d.forecast : null;
            return (<tr key={i} className={`${d.isFuture ? 'bg-blue-50/20' : 'hover:bg-[#fafaf7]'} transition-colors`}>
                    <td className="px-4 py-2.5 font-semibold text-gray-900">
                      {d.month}
                      {d.isFuture && <span className="ml-2 text-[10px] bg-blue-100 text-blue-600 px-1.5 py-0.5 rounded font-medium">Future</span>}
                      {d.forecastReconstructed && <span className="ml-2 text-[10px] bg-amber-50 text-amber-700 px-1.5 py-0.5 rounded font-medium">Reconstructed</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-red-600 font-medium">
                      {d.outstanding > 0 ? formatCurrency(d.outstanding) : <span className="text-gray-300">—</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-green-700 font-semibold">
                      {!d.isFuture && d.collected > 0 ? formatCurrency(d.collected) : <span className="text-gray-300">—</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-blue-700">
                      {d.forecast == null ? '—' : formatCurrency(d.forecast)}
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
          Past months keep their first saved reconstruction; current and future month forecasts are saved against each upload version. Verified collections are stored separately from inferred snapshot payments. Projection = your manual target
        </div>
      </div>

      <FormulaEditor initialCfg={formulaCfg} onSaved={load}/>
    </div>);
}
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
        try {
            const response = await apiFetch('/api/analytics/forecast', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ formulaCfg: cfg }),
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.detail || payload.error || 'Unable to save formula');
            setDirty(false);
            toast('Formula saved — recalculating…');
            onSaved();
        } catch (error) {
            toast(error?.message || 'Unable to save formula', 'error');
        } finally {
            setSaving(false);
        }
    }
    return (<div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm overflow-hidden">
      <div className="px-3 sm:px-4 py-3 bg-[#f0efe9] border-b border-[#e0ddd4] flex flex-wrap items-center gap-2 sm:gap-3">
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
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-2.5">Data Components — click to toggle</p>
          <div className="flex gap-2 flex-wrap">
            {cfg.components.map(comp => {
            const meta = FORMULA_META[comp.key] || {
                label: String(comp.label || comp.key || 'Other component'),
                desc: 'Saved forecast component from an older configuration.',
                color: '#64748b',
            };
            return (<div key={comp.key} className={`flex items-center gap-0 rounded-lg border overflow-hidden transition-all ${comp.enabled ? 'border-transparent shadow-sm' : 'border-[#e0ddd4] opacity-60'}`} style={comp.enabled ? { borderColor: meta.color + '60' } : {}}>
                  <button onClick={() => toggleComponent(comp.key)} title={meta.desc} className="flex items-center gap-2 px-3 py-2 text-[12px] font-medium transition-colors" style={comp.enabled ? { background: meta.color + '15', color: meta.color } : { background: '#f4f3ef', color: '#9ca3af' }}>
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: comp.enabled ? meta.color : '#d1d5db' }}/>
                    {meta.label}
                    <span className="text-[10px]">{comp.enabled ? '✓' : '+'}</span>
                  </button>
                  {comp.enabled && (<div className="flex items-center border-l px-2 py-1.5 gap-1" style={{ borderColor: meta.color + '40', background: meta.color + '08' }}>
                      <input type="number" min="0" max="100" step="5" value={Math.round(comp.weight * 100)} onChange={e => setWeight(comp.key, e.target.value)} className="w-10 text-center text-[12px] font-semibold bg-transparent border-0 focus:outline-none focus:ring-1 focus:ring-current rounded" style={{ color: meta.color }}/>
                      <span className="text-[11px] font-semibold" style={{ color: meta.color + 'aa' }}>%</span>
                    </div>)}
                </div>);
        })}
          </div>
        </div>
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-1.5">Formula Preview</p>
          <code className="block text-[12px] font-mono bg-[#f4f3ef] border border-[#e0ddd4] rounded-lg px-4 py-2.5 text-[#1b4f99] break-all">{previewStr}</code>
        </div>
        {cfg.components.find(c => c.key === 'per_customer' && c.enabled) && cfg.components.some(c => ['due_flat', 'overdue_flat'].includes(c.key) && c.enabled) && (<div className="flex items-center gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-[11.5px] text-amber-800">
            <span className="text-amber-500 shrink-0">⚠</span>
            Smart Per-Customer and Flat components are both ON — this may double-count outstanding amounts.
          </div>)}
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          {cfg.components.filter(c => c.enabled).map(c => (<p key={c.key} className="text-[11px] text-gray-500">
              <span className="font-semibold" style={{ color: FORMULA_META[c.key]?.color }}>{FORMULA_META[c.key]?.label}:</span>{' '}
              {FORMULA_META[c.key]?.desc}
            </p>))}
        </div>
      </div>
    </div>);
}
