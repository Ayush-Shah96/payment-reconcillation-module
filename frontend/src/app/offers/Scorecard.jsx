'use client';
import { useEffect, useState } from 'react';
import { salesApi } from '@/lib/offers/api';
import { fmtDate } from '@/lib/offers/util';

const PERIODS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year'], ['since', 'Since start']];
const CHART_PERIODS = [['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year'], ['since', 'Since start']];

function Tile({ label, value, sub, tone }) {
  return (
    <div className={`rounded-[14px] border p-4 ${tone || 'border-[#e4e9f1] bg-white'}`}>
      <div className="text-xs font-medium text-[#77839a]">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-[#1b2943]">{value}</div>
      {sub && <div className="mt-1 text-xs text-[#77839a]">{sub}</div>}
    </div>
  );
}

export function ScoreTiles({ sc, target, companyAverage, isSuperNote, compact }) {
  if (!sc) return null;
  const ordinal = (n) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);
  return (
    <div className="space-y-3">
      <div className={`grid grid-cols-2 gap-3 ${compact ? "" : "md:grid-cols-4"}`}>
        <Tile label="Offered today" value={`${sc.offered_today} of ${target.offers}`} sub={`Target ${target.offers} a day`}
          tone={sc.offered_today >= target.offers ? 'border-[#9fd9bb] bg-[#eefaf3]' : undefined} />
        <Tile label="Sold today" value={`${sc.sold_today} of ${target.sales}`} sub={`Target ${target.sales} a day`} />
        <Tile label="Streak" value={`${sc.streak} day${sc.streak === 1 ? '' : 's'}`} sub="Weekdays at or above target" />
        <Tile label="Best day" value={sc.best_day.offered} sub={sc.best_day.date ? fmtDate(sc.best_day.date) : 'No offers yet'} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        {sc.rank != null && <Tile label="This week" value={`${ordinal(sc.rank)} of ${sc.of}`} sub="Offered this week, by rank" />}
        {sc.stars && <Tile label="Red-flag customers" value={`${sc.stars.done} of ${sc.stars.total}`} sub={`got an offer in the last ${sc.stars.limit_days} days`} />}
        {companyAverage && <Tile label="Company average" value={`${companyAverage.offers} offers · ${companyAverage.sales} sold a day`} sub={isSuperNote ? 'Real average (super admin)' : 'Shown to everyone'} />}
      </div>
    </div>
  );
}

export function Leaderboard({ meId }) {
  const [period, setPeriod] = useState('day');
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    salesApi(`/leaderboard?period=${period}`).then((d) => { if (live) { setRows(d); setError(''); } })
      .catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [period]);
  return (
    <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-[#1b2943]">Leaderboard <span className="text-xs font-normal text-[#77839a]">offers a day</span></h3>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Leaderboard period">
          {PERIODS.map(([k, l]) => (
            <button key={k} onClick={() => setPeriod(k)} className={`rounded-full px-3 py-1 text-xs ${period === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>{l}</button>
          ))}
        </div>
      </div>
      {error && <p className="text-sm text-[#c0392b]">{error}</p>}
      {rows && (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-[#77839a]"><tr><th className="py-1 !text-left">#</th><th>Salesperson</th><th className="text-right">Offers a day</th><th className="text-right">Offers</th><th className="text-right">Sold</th><th className="text-right">Trend</th></tr></thead>
          <tbody className="divide-y divide-[#f0f2f6]">
            {rows.rows.map((r) => (
              <tr key={r.id} className={r.id === meId ? 'font-semibold text-[#2448b6]' : ''}>
                <td className="py-1.5">{r.rank}</td>
                <td>{r.name}</td>
                <td className="text-right">{r.per_day}</td>
                <td className="text-right">{r.offered}</td>
                <td className="text-right">{r.sold}</td>
                <td className="text-right">{r.trend === null ? '' : r.trend > 0 ? '▲' : r.trend < 0 ? '▼' : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}

/* Simple SVG line chart: one or more series over the same labels. */
export function LineChart({ labels, series, height = 180 }) {
  const width = 640, pad = 28;
  const all = series.flatMap((s) => s.values);
  const max = Math.max(1, ...all);
  const x = (i) => pad + (labels.length <= 1 ? 0 : (i * (width - 2 * pad)) / (labels.length - 1));
  const y = (v) => height - pad - (v / max) * (height - 2 * pad);
  if (!labels.length) return <p className="text-sm text-[#77839a]">No data yet.</p>;
  return (
    <div className="w-full overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full min-w-[320px]" role="img" aria-label="Line chart">
        <line x1={pad} x2={width - pad} y1={height - pad} y2={height - pad} stroke="#cbd5e1" />
        <text x={4} y={pad} className="fill-slate-400 text-[10px]">{Math.round(max)}</text>
        <text x={4} y={height - pad} className="fill-slate-400 text-[10px]">0</text>
        {series.map((s) => (
          <polyline key={s.name} fill="none" stroke={s.color} strokeWidth={s.width || 2} strokeDasharray={s.dash || ''}
            points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
        ))}
      </svg>
      <div className="mt-1 flex flex-wrap gap-3 text-xs text-[#4c5a71]">
        {series.map((s) => <span key={s.name}><span className="mr-1 inline-block h-2 w-4 align-middle" style={{ background: s.color }} />{s.name}</span>)}
      </div>
    </div>
  );
}

export function Charts({ meId, compact }) {
  const [period, setPeriod] = useState('week');
  const [data, setData] = useState(null);
  useEffect(() => {
    let live = true;
    salesApi(`/series?period=${period}`).then((d) => { if (live) setData(d); }).catch(() => {});
    return () => { live = false; };
  }, [period]);
  return (
    <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-[#1b2943]">Your line against the company average</h3>
        <div className="flex flex-wrap gap-1">
          {CHART_PERIODS.map(([k, l]) => (
            <button key={k} onClick={() => setPeriod(k)} className={`rounded-full px-3 py-1 text-xs ${period === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>{l}</button>
          ))}
        </div>
      </div>
      {data && (
        <div className={`grid grid-cols-1 gap-6 ${compact ? "" : "lg:grid-cols-2"}`}>
          <div>
            <div className="mb-1 text-xs font-medium text-[#77839a]">Offers a day</div>
            <LineChart labels={data.labels} series={[
              { name: 'You', values: data.offered[meId] || [], color: '#2563eb', width: 3 },
              { name: 'Company average', values: data.offered_average, color: '#64748b', dash: '6 4' },
            ]} />
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-[#77839a]">Sold a day</div>
            <LineChart labels={data.labels} series={[
              { name: 'You', values: data.sold[meId] || [], color: '#059669', width: 3 },
              { name: 'Company average', values: data.sold_average, color: '#64748b', dash: '6 4' },
            ]} />
          </div>
        </div>
      )}
      {data && data.grain === 'week' && <p className="mt-2 text-xs text-[#77839a]">One point per week: that week's offers a day on average.</p>}
    </div>
  );
}

/* Corner button that opens the scorecard as a popup: tiles, leaderboard and charts. */
export function ScorecardPopup({ data, meId }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  const sc = data.scorecard;
  return (
    <>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2.5 rounded-[12px] bg-[#315bd6] px-4 py-2.5 text-[12px] font-semibold text-white shadow-[0_10px_28px_rgba(49,91,214,.35)] hover:bg-[#2448b6]"
      >
        <span>My scorecard</span>
        {sc && <span className="rounded-full bg-white/20 px-2 py-0.5 text-[11px]">{sc.offered_today}/{data.target.offers}</span>}
      </button>
      {open && (
        <div role="dialog" aria-label="My scorecard"
          className="fixed bottom-20 right-5 z-40 flex max-h-[74vh] w-[min(560px,calc(100vw-40px))] flex-col overflow-hidden rounded-[16px] border border-[#e4e9f1] bg-[#f8f9fb] shadow-[0_18px_50px_rgba(29,45,76,.22)]">
          <div className="flex items-center justify-between border-b border-[#e4e9f1] bg-white px-4 py-3">
            <div>
              <div className="text-[9px] font-extrabold uppercase tracking-[.16em] text-[#5676cb]">Scorecard</div>
              <div className="text-[14px] font-extrabold text-[#1b2943]">{data.me.name}</div>
            </div>
            <button onClick={() => setOpen(false)} aria-label="Close scorecard" className="rounded-[8px] px-2 py-1 text-[18px] text-[#77839a] hover:bg-[#f1f2f5]">×</button>
          </div>
          <div className="flex flex-col gap-4 overflow-y-auto p-4">
            <ScoreTiles sc={sc} target={data.target} companyAverage={data.company_average} isSuperNote={data.is_super_admin} compact />
            <Leaderboard meId={meId} />
            <Charts meId={meId} compact />
          </div>
        </div>
      )}
    </>
  );
}
