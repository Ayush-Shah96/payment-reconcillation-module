'use client';
import { useEffect, useMemo, useState } from 'react';
import { salesApi } from '@/lib/offers/api';
import { Modal } from './Dialogs';
import { LineChart } from './Scorecard';
import { fmtDate } from '@/lib/offers/util';

const PERIODS = [['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year'], ['since', 'Since start']];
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

/* One calendar month, day by day: offers (and sales) achieved against the daily target. Green = target met, red = below it. */
function MonthCalendar() {
  const [month, setMonth] = useState(null);       // null = this month
  const [cal, setCal] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    salesApi(`/calendar${month ? `?month=${month}` : ''}`).then((d) => { if (live) { setCal(d); setErr(''); } }).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [month]);
  if (err) return <p className="text-[#c0392b]">{err}</p>;
  if (!cal) return <p className="text-[#77839a]">Loading the calendar…</p>;
  const sm = cal.summary;
  const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);
  const effO = pct(sm.offered, sm.target_offers_total), effS = pct(sm.sold, sm.target_sales_total);
  const tone = (p) => (p == null ? 'text-[#1b2943]' : p >= 100 ? 'text-[#1f8a5b]' : 'text-[#c0392b]');
  const cell = (d) => {
    if (!d.working) return 'bg-[#f4f6fa] text-[#b0bac9]';
    if (d.status === 'future') return 'bg-white border border-[#e4e9f1] text-[#b0bac9]';
    if (d.met) return 'bg-[#1f8a5b] text-white';
    return d.status === 'today' ? 'bg-[#eef3ff] ring-2 ring-[#315bd6] text-[#1b3c8c]' : 'bg-[#fdecec] text-[#a23f3f]';
  };
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button disabled={!cal.prev} onClick={() => setMonth(cal.prev)} aria-label="Previous month" className="rounded border border-[#e4e9f1] px-2 py-1 text-sm disabled:opacity-30">‹</button>
          <b className="min-w-[8.5rem] text-center text-sm">{cal.label}</b>
          <button disabled={!cal.next} onClick={() => setMonth(cal.next)} aria-label="Next month" className="rounded border border-[#e4e9f1] px-2 py-1 text-sm disabled:opacity-30">›</button>
        </div>
        <div className="flex flex-wrap gap-4 text-[13px]">
          <span>Offers <b className={tone(effO)}>{sm.offered} / {sm.target_offers_total}</b>{effO != null && <span className={`ml-1 ${tone(effO)}`}>({effO}%)</span>}</span>
          <span>Sales <b className={tone(effS)}>{sm.sold} / {sm.target_sales_total}</b>{effS != null && <span className={`ml-1 ${tone(effS)}`}>({effS}%)</span>}</span>
          <span>Target met on <b>{sm.met}</b> of {sm.days} days</span>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-[#77839a]">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d}>{d}</div>)}</div>
      <div className="mt-1 grid grid-cols-7 gap-1">
        {Array.from({ length: cal.first_weekday }).map((_, i) => <div key={`b${i}`} />)}
        {cal.days.map((d) => {
          const shown = d.working && d.status !== 'future';
          return (
            <div key={d.date} title={shown ? `${d.date}: offered ${d.offered} of ${cal.target_offers}, sold ${d.sold} of ${cal.target_sales}` : d.date}
              className={`flex min-h-[3.4rem] flex-col items-center justify-center rounded px-1 py-1 text-[11px] leading-4 ${cell(d)}`}>
              <span className="text-[10px] opacity-70">{Number(d.date.slice(8))}</span>
              {shown && <><span className="font-semibold">{d.offered}/{cal.target_offers} offers</span><span className="opacity-90">{d.sold}/{cal.target_sales} sold</span></>}
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-[#77839a]">
        <span><i className="mr-1 inline-block h-2 w-3 rounded bg-[#1f8a5b]" />offer target achieved</span>
        <span><i className="mr-1 inline-block h-2 w-3 rounded bg-[#fdecec] ring-1 ring-[#e8b4b4]" />below target</span>
        <span><i className="mr-1 inline-block h-2 w-3 rounded bg-[#eef3ff] ring-1 ring-[#315bd6]" />today, in progress</span>
        <span>Totals count finished days only (Mon–Sat).</span>
      </div>
    </div>
  );
}

/* Targets: the salesperson's own numbers and the company average. No other person's name, rank or figures.
   Opens as a small pop-up with the four numbers that matter (offered today, sold today, streak, company average);
   Expand shows the full board: target, trend charts and calendar. */
export default function MyBoard({ data, offeredCount, soldCount, todayValue, onClose }) {
  const me = data.me.id;
  const [expanded, setExpanded] = useState(false);
  const [period, setPeriod] = useState('month');
  const [main, setMain] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!expanded) return undefined;                 // history is only fetched when the person expands
    let live = true;
    salesApi(`/series?period=${period}`).then((d) => { if (live) { setMain(d); setErr(''); } }).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [period, expanded]);
  const mt = data.my_target;
  const sc = data.scorecard;
  const co = data.company_average;
  const stats = useMemo(() => {
    if (!main) return null;
    const o = main.offered[me] || [], s = main.sold[me] || [];
    const n = Math.max(1, o.length);
    const to = sum(o), ts = sum(s);
    return { daily: main.grain === 'day', to, ts, conv: to ? Math.round((100 * ts) / to) : 0, avgO: (to / n).toFixed(1), avgS: (ts / n).toFixed(1),
      coAvgO: (sum(main.offered_average) / n).toFixed(1), coAvgS: (sum(main.sold_average) / n).toFixed(1) };
  }, [main, me]);
  const overdue = data.customers.filter((c) => c.overdue_offer && !c.offered_today).length;
  const togo = (goal, done) => (done >= goal ? 'Target met' : `${goal - done} to go`);

  if (!expanded) {
    return (
      <Modal title="Today at a glance" onClose={onClose} width="max-w-md" onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
        <div className="space-y-4 text-sm text-[#1b2943]">
          <div className="grid grid-cols-2 gap-3">
            <Tile label="Offered today" value={`${offeredCount} / ${data.target.offers}`} sub={`${togo(data.target.offers, offeredCount)} · ${overdue} overdue`} good={offeredCount >= data.target.offers} />
            <Tile label="Sold today" value={`${soldCount} / ${data.target.sales}`} sub={`${todayValue.toFixed(2)} Cr · ${togo(data.target.sales, soldCount)}`} good={soldCount >= data.target.sales} />
            <Tile label="Streak" value={sc ? `${sc.streak} day${sc.streak === 1 ? '' : 's'}` : '—'} sub="Working days at or above target" />
            <Tile label="Company average" value={co ? `${co.offers} offers` : '—'} sub={co ? `${co.sales} sold a day` : ''} />
          </div>
          {/* Mini progress bars: offers and sales vs today's target */}
          <div className="space-y-2">
            <div>
              <div className="flex justify-between text-[11px] font-semibold text-[#4c5a71] mb-0.5">
                <span>Offers today</span><span>{offeredCount} / {data.target.offers}</span>
              </div>
              <div className="h-2 overflow-hidden rounded bg-[#eef1f6]">
                <div className={`h-full transition-all ${offeredCount >= data.target.offers ? 'bg-[#1f8a5b]' : 'bg-[#315bd6]'}`} style={{width: `${Math.min(100, data.target.offers ? (100*offeredCount/data.target.offers) : 0)}%`}} />
              </div>
            </div>
            <div>
              <div className="flex justify-between text-[11px] font-semibold text-[#4c5a71] mb-0.5">
                <span>Sales today</span><span>{soldCount} / {data.target.sales}</span>
              </div>
              <div className="h-2 overflow-hidden rounded bg-[#eef1f6]">
                <div className={`h-full transition-all ${soldCount >= data.target.sales ? 'bg-[#1f8a5b]' : 'bg-[#059669]'}`} style={{width: `${Math.min(100, data.target.sales ? (100*soldCount/data.target.sales) : 0)}%`}} />
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <button onClick={() => setExpanded(true)} className="rounded-[9px] border border-[#e2e8f0] bg-white px-3.5 py-2 text-[11.5px] font-semibold text-[#315bd6] hover:bg-[#f8f9fb]">Expand ⤢ target, trend and calendar</button>
            <button onClick={onClose} className="rounded-[9px] bg-[#315bd6] px-4 py-2 text-[11.5px] font-semibold text-white hover:bg-[#2448b6]">Start work →</button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Targets" onClose={onClose} full>
      <div className="space-y-5 text-sm text-[#1b2943]">
        <div><button onClick={() => setExpanded(false)} className="rounded-[9px] border border-[#e2e8f0] bg-white px-3 py-1.5 text-[11.5px] font-semibold text-[#4c5a71] hover:bg-[#f8f9fb]">⤡ Collapse</button></div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <Tile label="Offered today" value={`${offeredCount} / ${data.target.offers}`} sub={`${togo(data.target.offers, offeredCount)} · ${overdue} overdue`} good={offeredCount >= data.target.offers} />
          <Tile label="Sold today" value={`${soldCount} / ${data.target.sales}`} sub={`${todayValue.toFixed(2)} Cr · ${togo(data.target.sales, soldCount)}`} good={soldCount >= data.target.sales} />
          <Tile label="Streak" value={sc ? `${sc.streak} day${sc.streak === 1 ? '' : 's'}` : '—'} sub="Working days at or above target" />
          <Tile label="Best day" value={sc ? sc.best_day.offered : '—'} sub={sc?.best_day?.date ? `offers on ${fmtDate(sc.best_day.date)}` : 'No offers yet'} />
          <Tile label="Company average" value={co ? `${co.offers} offers` : '—'} sub={co ? `${co.sales} sold a day` : ''} />
        </div>
        {mt && (
          <Card title="Target set for you"><Progress label={mt.period_label} done={mt.done} goal={mt.amount} text={`${mt.done} of ${mt.amount} ${mt.metric === 'qty' ? 'MT' : '₹ Cr'} · ${mt.pct}%`} /></Card>
        )}
        {sc?.stars && <p className="text-xs text-[#77839a]">Red-flag customers offered in the last {sc.stars.limit_days} days: {sc.stars.done} of {sc.stars.total}</p>}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">Past track record</h3>
          <div className="flex flex-wrap gap-1">{PERIODS.map(([k, l]) => <button key={k} onClick={() => setPeriod(k)} className={`rounded-full px-3 py-1 text-xs ${period === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>{l}</button>)}</div>
        </div>
        {err && <p className="text-[#c0392b]">{err}</p>}
        {!main && !err && <p className="text-[#77839a]">Loading your history…</p>}
        {stats && main && (
          <>
            <p className="rounded-[10px] bg-[#f4f7ff] px-3 py-2 text-[13px]">
              Offers a day <b className={Number(stats.avgO) >= Number(stats.coAvgO) ? 'text-[#1f8a5b]' : ''}>{stats.avgO}</b> <span className="text-[#77839a]">(company {stats.coAvgO})</span>
              <span className="mx-2 text-[#c5cddc]">|</span>
              Sales a day <b className={Number(stats.avgS) >= Number(stats.coAvgS) ? 'text-[#1f8a5b]' : ''}>{stats.avgS}</b> <span className="text-[#77839a]">(company {stats.coAvgS})</span>
              {stats.daily && <><span className="mx-2 text-[#c5cddc]">|</span>{stats.to} offered, {stats.ts} sold, <b>{stats.conv}%</b> became a sale</>}
            </p>
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Offers a day"><LineChart labels={main.labels} series={[{ name: 'You', values: main.offered[me] || [], color: '#2563eb', width: 3 }, { name: 'Company average', values: main.offered_average, color: '#64748b', dash: '6 4' }]} /></Card>
              <Card title="Sales a day"><LineChart labels={main.labels} series={[{ name: 'You', values: main.sold[me] || [], color: '#059669', width: 3 }, { name: 'Company average', values: main.sold_average, color: '#64748b', dash: '6 4' }]} /></Card>
            </div>
            {main.grain === 'week' && <p className="text-xs text-[#77839a]">Each point is one week, shown as the average per working day.</p>}
          </>
        )}
        <Card title="Calendar" note="target against achieved, month by month"><MonthCalendar /></Card>
      </div>
    </Modal>
  );
}
