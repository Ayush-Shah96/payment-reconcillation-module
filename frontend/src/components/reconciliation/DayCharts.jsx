'use client';
import React, { useMemo, useState } from 'react';
import { dateLabel, money } from '@/components/reconciliation/format';

/* One colour per meaning, the same on every card, chart and table of Daily Analysis. */
export const COLORS = { applied: '#2a78d6', unapplied: '#eda100', unidentified: '#4a3aa7', received: '#1baf7a', debit: '#e34948' };
const PARTS = [['applied', 'Knocked off'], ['unapplied', 'Not yet applied'], ['unidentified', 'Payer not identified']];

/** ₹12.19 Cr / ₹4.50 L / ₹9,500 - short enough for a chart label. The full figure is in the tooltip. */
export function compact(v) {
  const n = Number(v || 0);
  if (Math.abs(n) >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (Math.abs(n) >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`;
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}
const full = (v) => `₹${money(v)}`;
const percent = (v, of) => (of ? Math.round((v / of) * 100) : 0);
const shortDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

function Panel({ title, note, legend, className = '', children }) {
  return (
    <section className={`min-w-0 rounded-xl border border-[#e0ddd4] bg-white p-3.5 ${className}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div><h3 className="text-[12px] font-bold text-slate-800">{title}</h3>{note && <p className="text-[10px] text-slate-400">{note}</p>}</div>
        {legend && <div className="flex flex-wrap gap-x-3 gap-y-1">{legend.map(([label, color]) => (
          <span key={label} className="flex items-center gap-1 text-[10px] font-semibold text-slate-500"><i className="h-2 w-2 rounded-sm" style={{ background: color }} />{label}</span>
        ))}</div>}
      </div>
      {children}
    </section>
  );
}

/* Money in and out, day by day. Click a day to open it. */
function Trend({ days, selected, onPick }) {
  const [hover, setHover] = useState(null);
  const top = Math.max(1, ...days.flatMap((d) => [d.received, d.debit]));
  const shown = days.find((d) => d.date === (hover || selected)) || days[days.length - 1];
  return (
    <Panel className="lg:col-span-2" title="Money in and out" note={`Last ${days.length} statement day${days.length === 1 ? '' : 's'} · click a day to open it`}
      legend={[['Received from customers', COLORS.received], ['Debits', COLORS.debit]]}>
      {shown && <div className="mb-2 flex flex-wrap gap-x-4 text-[10.5px] text-slate-500" aria-live="polite">
        <strong className="text-slate-800">{dateLabel(shown.date)}</strong><span>In <b className="text-slate-800">{full(shown.received)}</b></span><span>Out <b className="text-slate-800">{full(shown.debit)}</b></span>
      </div>}
      <div className="flex gap-2">
        <div className="flex h-[150px] flex-col justify-between text-right text-[9px] text-slate-400"><span>{compact(top)}</span><span>{compact(top / 2)}</span><span>0</span></div>
        <div className="min-w-0 flex-1">
          <div className="relative flex h-[150px] items-end justify-around border-b border-slate-300" onMouseLeave={() => setHover(null)}>
            <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-slate-200" />
            <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-slate-200" />
            {days.map((d) => (
              <button key={d.date} type="button" onClick={() => onPick(d.date)} onMouseEnter={() => setHover(d.date)} onFocus={() => setHover(d.date)}
                aria-label={`${dateLabel(d.date)}: received ${full(d.received)}, debits ${full(d.debit)}`} aria-pressed={d.date === selected}
                className={`relative flex h-full max-w-[56px] flex-1 items-end justify-center gap-[2px] rounded-t-md px-[2px] ${d.date === selected ? 'bg-[#eaf1fd]' : 'hover:bg-slate-50'}`}>
                {['received', 'debit'].map((k) => <span key={k} className="w-[42%] max-w-[18px] rounded-t-[4px]" style={{ height: `${(d[k] / top) * 100}%`, minHeight: d[k] ? 2 : 0, background: COLORS[k] }} />)}
              </button>
            ))}
          </div>
          <div className="flex justify-around">{days.map((d, i) => (
            <span key={d.date} className={`max-w-[56px] flex-1 truncate pt-1 text-center text-[8.5px] ${d.date === selected ? 'font-bold text-slate-800' : 'text-slate-400'}`}>
              {days.length <= 8 || i % 2 === (days.length - 1) % 2 ? shortDay(d.date) : '\u00a0'}
            </span>
          ))}</div>
        </div>
      </div>
    </Panel>
  );
}

/* How much of the day's customer money has found its invoices. */
function Ring({ parts, total }) {
  const R = 52;
  const C = 2 * Math.PI * R;
  let start = 0;
  return (
    <Panel title="Where the money stands" note="Customer payments of this day">
      <div className="flex flex-col items-center gap-3">
        <svg viewBox="0 0 140 140" className="h-[132px] w-[132px]" role="img" aria-label={PARTS.map(([k, l]) => `${l} ${full(parts[k])}`).join(', ')}>
          <circle cx="70" cy="70" r={R} fill="none" stroke="#eef0f4" strokeWidth="20" />
          {total > 0 && PARTS.map(([k, label]) => {
            if (parts[k] <= 0.5) return null;
            const length = (parts[k] / total) * C;
            const gap = length < C - 0.5 ? 2 : 0;
            const arc = <circle key={k} cx="70" cy="70" r={R} fill="none" stroke={COLORS[k]} strokeWidth="20" transform="rotate(-90 70 70)"
              strokeDasharray={`${Math.max(1, length - gap)} ${C}`} strokeDashoffset={-start}><title>{`${label}: ${full(parts[k])}`}</title></circle>;
            start += length;
            return arc;
          })}
          <text x="70" y="69" textAnchor="middle" fontSize="23" fontWeight="800" fill="#0f172a">{percent(parts.applied, total)}%</text>
          <text x="70" y="85" textAnchor="middle" fontSize="9" fill="#64748b">knocked off</text>
        </svg>
        <ul className="w-full space-y-1">{PARTS.map(([k, label]) => (
          <li key={k} className="flex items-center gap-1.5 text-[10.5px]" title={full(parts[k])}>
            <i className="h-2 w-2 shrink-0 rounded-sm" style={{ background: COLORS[k] }} /><span className="text-slate-600">{label}</span>
            <b className="ml-auto tabular-nums text-slate-800">{compact(parts[k])}</b><span className="w-8 text-right tabular-nums text-slate-400">{percent(parts[k], total)}%</span>
          </li>
        ))}</ul>
      </div>
    </Panel>
  );
}

/* A horizontal bar split by the three parts; its length is relative to the longest bar of the panel. */
function Bar({ name, parts, total, top, share, onClick }) {
  const Tag = onClick ? 'button' : 'div';
  const detail = PARTS.filter(([k]) => parts[k] > 0.5).map(([k, l]) => `${l} ${full(parts[k])}`).join(' · ');
  return (
    <Tag {...(onClick ? { type: 'button', onClick } : {})} title={`${name}: ${full(total)}${detail ? ` (${detail})` : ''}`}
      className={`block w-full rounded-md px-1.5 py-1 text-left ${onClick ? 'hover:bg-slate-50' : ''}`}>
      <div className="flex items-baseline justify-between gap-2 text-[10.5px]">
        <span className="truncate font-semibold text-slate-700">{name}</span>
        <span className="shrink-0 tabular-nums"><b className="text-slate-900">{compact(total)}</b>{share !== undefined && <span className="ml-1.5 text-slate-400">{share}%</span>}</span>
      </div>
      <div className="mt-1 h-2.5">
        <div className="flex h-full gap-[2px]" style={{ width: `${Math.max(1, (total / top) * 100)}%` }}>
          {PARTS.map(([k]) => parts[k] > 0.5 && <span key={k} className="h-full min-w-[2px] last:rounded-r-[4px]" style={{ flexGrow: parts[k], flexBasis: 0, background: COLORS[k] }} />)}
        </div>
      </div>
    </Tag>
  );
}

const split = (c) => ({ applied: c.applied, unapplied: c.identified ? c.unapplied : 0, unidentified: c.identified ? 0 : c.unapplied });

export default function DayCharts({ data, onPickDay, onPickCustomer }) {
  const { parts, banks } = useMemo(() => {
    const sum = { applied: 0, unapplied: 0, unidentified: 0 };
    const byBank = {};
    for (const c of data.customers) {
      const mine = split(c);
      for (const [k] of PARTS) sum[k] += mine[k];
      for (const r of c.receipts) {
        const b = byBank[r.bank || 'Bank not given'] ||= { name: r.bank || 'Bank not given', total: 0, applied: 0, unapplied: 0, unidentified: 0 };
        b.total += r.amount;
        b.applied += r.applied;
        b[c.identified ? 'unapplied' : 'unidentified'] += r.amount - r.applied;
      }
    }
    return { parts: sum, banks: Object.values(byBank).sort((a, b) => b.total - a.total) };
  }, [data]);
  const total = data.totals.received || 0;
  const top = [...data.customers].sort((a, b) => b.amount - a.amount).slice(0, 8);
  const legend = PARTS.map(([k, label]) => [label, COLORS[k]]);

  return (
    <div className="grid shrink-0 grid-cols-1 gap-2.5 lg:grid-cols-3">
      {data.trend?.length > 0 && <Trend days={data.trend} selected={data.date} onPick={onPickDay} />}
      <Ring parts={parts} total={total} />
      {top.length > 0 && <Panel className="lg:col-span-2" title="Top paying customers" note="Click a customer to open the invoices below" legend={legend}>
        <div className="grid grid-cols-1 gap-x-5 md:grid-cols-2">{top.map((c) => (
          <Bar key={c.key} name={c.customer} parts={split(c)} total={c.amount} top={top[0].amount} onClick={() => onPickCustomer(c.key)} />
        ))}</div>
      </Panel>}
      {banks.length > 0 && <Panel title="Which bank received it" note="Customer payments by bank">
        <div className="space-y-1.5">{banks.map((b) => <Bar key={b.name} name={b.name} parts={b} total={b.total} top={banks[0].total} share={percent(b.total, total)} />)}</div>
      </Panel>}
    </div>
  );
}
