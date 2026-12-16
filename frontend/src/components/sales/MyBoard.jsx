'use client';
import { useEffect, useMemo, useState } from 'react';
import { salesApi } from './api';
import { Modal } from './Dialogs';
import { LineChart, ScoreTiles } from './Scorecard';

const PERIODS = [['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year'], ['since', 'Since start']];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (d) => `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]}`;
const sum = (a) => (a || []).reduce((s, v) => s + v, 0);

function Tile({ label, value, sub, good }) {
  return (
    <div className={`rounded-[14px] border p-4 ${good ? 'border-[#9fd9bb] bg-[#eefaf3]' : 'border-[#e4e9f1] bg-white'}`}>
      <div className="text-xs font-medium text-[#77839a]">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-[#1b2943]">{value}</div>
      {sub && <div className="mt-1 text-xs text-[#77839a]">{sub}</div>}
    </div>
  );
}
const Card = ({ title, note, children }) => (
  <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4">
    <div className="mb-2 flex items-baseline justify-between gap-2"><h4 className="text-sm font-semibold text-[#1b2943]">{title}</h4>{note && <span className="text-xs text-[#77839a]">{note}</span>}</div>
    {children}
  </div>
);

function Progress({ label, done, goal, text }) {
  const pct = goal ? Math.min(100, (100 * done) / goal) : 0;
  return (
    <div>
      <div className="flex items-baseline justify-between text-sm"><span className="font-semibold text-[#1b2943]">{label}</span><span className="text-[#4c5a71]">{text}</span></div>
      <div className="mt-1 h-2.5 overflow-hidden rounded bg-[#eef1f6]"><div className={`h-full ${goal && done >= goal ? 'bg-[#1f8a5b]' : 'bg-[#315bd6]'}`} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

/* Bars with a dashed target line. */
function BarChart({ labels, values, target, height = 190 }) {
  const width = 640, pad = 28;
  const max = Math.max(1, target || 0, ...values);
  const slot = (width - 2 * pad) / Math.max(1, values.length);
  const y = (v) => height - pad - (v / max) * (height - 2 * pad);
  if (!values.length) return <p className="text-sm text-[#77839a]">No data yet.</p>;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label="Offers per day against target">
      <line x1={pad} x2={width - pad} y1={height - pad} y2={height - pad} stroke="#cbd5e1" />
      {values.map((v, i) => (
        <g key={i}>
          <rect x={pad + i * slot + slot * 0.15} y={y(v)} width={slot * 0.7} height={height - pad - y(v)} rx="2" fill={target && v >= target ? '#1f8a5b' : '#315bd6'} />
          <title>{labels[i]}: {v}</title>
        </g>
      ))}
      {target > 0 && <g><line x1={pad} x2={width - pad} y1={y(target)} y2={y(target)} stroke="#c0392b" strokeDasharray="5 4" /><text x={width - pad} y={y(target) - 4} textAnchor="end" className="fill-red-700 text-[10px]">Target {target}</text></g>}
      <text x={4} y={pad} className="fill-slate-400 text-[10px]">{Math.round(max)}</text>
      <text x={pad} y={height - 8} className="fill-slate-400 text-[10px]">{labels[0]}</text>
      <text x={width - pad} y={height - 8} textAnchor="end" className="fill-slate-400 text-[10px]">{labels[labels.length - 1]}</text>
    </svg>
  );
}

/* Last five weeks as a calendar, shaded by offers against target. */
function Calendar({ byLabel, target, today }) {
  const end = new Date(`${today}T00:00:00`);
  const start = new Date(end); start.setDate(end.getDate() - 34 - ((end.getDay() + 6) % 7 === 0 ? 0 : 0));
  const dow = (start.getDay() + 6) % 7; start.setDate(start.getDate() - dow);
  const days = [];
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) days.push(new Date(d));
  const shade = (v) => {
    if (v == null) return 'bg-[#f4f6fa] text-[#b0bac9]';
    if (!v) return 'bg-[#fdecec] text-[#a23f3f]';
    if (target && v >= target) return 'bg-[#1f8a5b] text-white';
    return v >= (target || 1) * 0.5 ? 'bg-[#bcd0f7] text-[#1b3c8c]' : 'bg-[#e4ecfc] text-[#1b3c8c]';
  };
  return (
    <div>
      <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-[#77839a]">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d}>{d}</div>)}</div>
      <div className="mt-1 grid grid-cols-7 gap-1">
        {days.map((d) => {
          const v = byLabel[dayLabel(d)];
          return <div key={d.toISOString()} title={`${dayLabel(d)}: ${v == null ? 'no working day' : `${v} offered`}`} className={`flex h-10 flex-col items-center justify-center rounded text-[11px] ${shade(v)}`}><span className="text-[9px] opacity-70">{d.getDate()}</span><b>{v ?? ''}</b></div>;
        })}
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-[#77839a]"><span><i className="mr-1 inline-block h-2 w-3 rounded bg-[#1f8a5b]" />target met</span><span><i className="mr-1 inline-block h-2 w-3 rounded bg-[#bcd0f7]" />half or more</span><span><i className="mr-1 inline-block h-2 w-3 rounded bg-[#fdecec]" />none</span></div>
    </div>
  );
}

/* My Leaderboard: the salesperson's own numbers only. No other person's name, rank or figures. */
export default function MyBoard({ data, offeredCount, soldCount, todayValue, onClose }) {
  const me = data.me.id;
  const [period, setPeriod] = useState('month');
  const [main, setMain] = useState(null);
  const [month, setMonth] = useState(null);
  const [err, setErr] = useState('');
  const [expanded, setExpanded] = useState(false);
  const open = !!data.scorecard;
  useEffect(() => {
    if (!open || !expanded) return undefined;
    let live = true;
    salesApi(`/series?period=${period}`).then((d) => { if (live) setMain(d); }).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [period, open, expanded]);
  useEffect(() => {
    if (!open || !expanded) return undefined;
    let live = true;
    salesApi('/series?period=month').then((d) => live && setMonth(d)).catch(() => {});
    return () => { live = false; };
  }, [open, expanded]);

  const mt = data.my_target;
  const stats = useMemo(() => {
    if (!main) return null;
    const o = main.offered[me] || [], s = main.sold[me] || [];
    const n = Math.max(1, o.length);
    const to = sum(o), ts = sum(s);
    // Week grain points are "per working day" averages already, so totals are shown only for day grain.
    return { daily: main.grain === 'day', to, ts, conv: to ? Math.round((100 * ts) / to) : 0, avgO: (to / n).toFixed(1), avgS: (ts / n).toFixed(1),
      coAvgO: (sum(main.offered_average) / n).toFixed(1), coAvgS: (sum(main.sold_average) / n).toFixed(1),
      cumSold: s.reduce((a, v) => [...a, (a[a.length - 1] || 0) + v], []), cumAvg: (main.sold_average || []).reduce((a, v) => [...a, (a[a.length - 1] || 0) + v], []) };
  }, [main, me]);
  const monthMap = useMemo(() => Object.fromEntries((month?.labels || []).map((l, i) => [l, (month.offered[me] || [])[i]])), [month, me]);

  const overdue = data.customers.filter((c) => c.overdue_offer && !c.offered_today).length;
  if (!expanded) {
    return (
      <Modal title="My day and target" onClose={onClose} width="max-w-md">
        <div className="space-y-4 text-sm text-[#1b2943]">
          <div className="space-y-3">
            <Progress label="Offered today" done={offeredCount} goal={data.target.offers} text={`${offeredCount} of ${data.target.offers}`} />
            <Progress label="Sold today" done={soldCount} goal={data.target.sales} text={`${soldCount} of ${data.target.sales}`} />
            {mt && <Progress label={`Target: ${mt.period_label}`} done={mt.done} goal={mt.amount} text={`${mt.done} of ${mt.amount} ${mt.metric === 'qty' ? 'MT' : '₹ Cr'} · ${mt.pct}%`} />}
          </div>
          <p className="text-xs text-[#77839a]">
            {todayValue.toFixed(2)} Cr sold today · {overdue} customers overdue
            {data.company_average ? ` · company average ${data.company_average.offers} offers, ${data.company_average.sales} sold a day` : ''}
          </p>
          <div className="flex justify-end gap-2">
            <button onClick={() => setExpanded(true)} className="rounded-[10px] border border-[#d6dce8] px-3 py-1.5 text-xs font-semibold text-[#315bd6] hover:bg-[#f4f7ff]">Expand</button>
            <button onClick={onClose} className="rounded-[10px] bg-[#315bd6] px-4 py-1.5 text-xs font-semibold text-white">Close</button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="My Leaderboard" onClose={onClose} full>
      <div className="space-y-4 text-sm text-[#1b2943]">
        <div className="flex justify-end"><button onClick={() => setExpanded(false)} className="rounded-[10px] border border-[#d6dce8] px-3 py-1.5 text-xs font-semibold text-[#315bd6] hover:bg-[#f4f7ff]">Collapse</button></div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile label="Offered today" value={`${offeredCount} / ${data.target.offers}`} sub={`${Math.max(0, data.target.offers - offeredCount)} to go`} good={offeredCount >= data.target.offers} />
          <Tile label="Sold today" value={`${soldCount} / ${data.target.sales}`} sub={`${Math.max(0, data.target.sales - soldCount)} to go`} good={soldCount >= data.target.sales} />
          <Tile label="Value sold today" value={`${todayValue.toFixed(2)} Cr`} sub={`${overdue} customers overdue`} />
          <Tile label="Company average" value={data.company_average ? `${data.company_average.offers} offers` : '—'} sub={data.company_average ? `${data.company_average.sales} sold a day` : 'Opens after Review the Day'} />
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <Card title="Today against target">
            <div className="space-y-3">
              <Progress label="Offers" done={offeredCount} goal={data.target.offers} text={`${offeredCount} of ${data.target.offers}`} />
              <Progress label="Sales" done={soldCount} goal={data.target.sales} text={`${soldCount} of ${data.target.sales}`} />
            </div>
          </Card>
          <Card title="Target set for you">
            {mt ? <Progress label={mt.period_label} done={mt.done} goal={mt.amount} text={`${mt.done} of ${mt.amount} ${mt.metric === 'qty' ? 'MT' : '₹ Cr'} · ${mt.pct}%`} />
              : <p className="text-[#77839a]">No quantity or value target has been set. The daily offers and sales targets apply.</p>}
          </Card>
        </div>

        {!open ? (
          <p className="rounded-[10px] border border-dashed border-[#d6dce8] bg-[#f8f9fb] p-4 text-[#77839a]">Your scorecard, streak, calendar and trend charts open after you press Review the Day and send it to your team lead.</p>
        ) : (
          <>
            <ScoreTiles sc={data.scorecard} target={data.target} companyAverage={data.company_average} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold">Your trends</h3>
              <div className="flex flex-wrap gap-1">{PERIODS.map(([k, l]) => <button key={k} onClick={() => setPeriod(k)} className={`rounded-full px-3 py-1 text-xs ${period === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>{l}</button>)}</div>
            </div>
            {err && <p className="text-[#c0392b]">{err}</p>}
            {stats && (
              <>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <Tile label="Offers a day" value={stats.avgO} sub={`Company ${stats.coAvgO}`} good={Number(stats.avgO) >= Number(stats.coAvgO)} />
                  <Tile label="Sales a day" value={stats.avgS} sub={`Company ${stats.coAvgS}`} good={Number(stats.avgS) >= Number(stats.coAvgS)} />
                  {stats.daily && <Tile label="Offered in period" value={stats.to} sub={`${stats.ts} sold`} />}
                  {stats.daily && <Tile label="Offer to sale" value={`${stats.conv}%`} sub="of offers became a sale" />}
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  <Card title="Offers a day: you and the company"><LineChart labels={main.labels} series={[{ name: 'You', values: main.offered[me] || [], color: '#2563eb', width: 3 }, { name: 'Company average', values: main.offered_average, color: '#64748b', dash: '6 4' }]} /></Card>
                  <Card title="Sold a day: you and the company"><LineChart labels={main.labels} series={[{ name: 'You', values: main.sold[me] || [], color: '#059669', width: 3 }, { name: 'Company average', values: main.sold_average, color: '#64748b', dash: '6 4' }]} /></Card>
                  <Card title="Running total sold" note="adds up over the period"><LineChart labels={main.labels} series={[{ name: 'You', values: stats.cumSold, color: '#7c3aed', width: 3 }, { name: 'Company average', values: stats.cumAvg, color: '#64748b', dash: '6 4' }]} /></Card>
                  <Card title="Offers each day against your target" note="last working days">
                    {month && <BarChart labels={month.labels.slice(-14)} values={(month.offered[me] || []).slice(-14)} target={data.target.offers} />}
                  </Card>
                </div>
                <Card title="Calendar" note="offers per day, last five weeks"><Calendar byLabel={monthMap} target={data.target.offers} today={data.today} /></Card>
                {main.grain === 'week' && <p className="text-xs text-[#77839a]">For quarter, year and since-start each point is one week, shown as the average per working day.</p>}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
