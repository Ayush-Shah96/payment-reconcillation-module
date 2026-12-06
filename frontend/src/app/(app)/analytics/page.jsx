'use client';
import { useEffect, useState, useRef } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { formatCurrency } from '@/lib/utils';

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
      <div className="kpi-scroll-row mt-8 grid grid-cols-3 gap-2">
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
