'use client';
import React from 'react';
import { money } from '@/components/reconciliation/format';

/* Daily Analysis theme: blue for the frame and knocked-off money, green for money received, red for money still owed. */
export const COLORS = { applied: '#1d4ed8', payments: '#16a34a', outstanding: '#dc2626' };
const SERIES = [['receivedTotal', 'Payments', COLORS.payments], ['outstanding', 'Outstanding', COLORS.outstanding]];
const TOP = 10;

/** ₹12.19 Cr / ₹4.50 L / ₹9,500 - short enough for a chart label. The full figure is in the tooltip. */
export function compact(v) {
  const n = Number(v || 0);
  if (Math.abs(n) >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (Math.abs(n) >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`;
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}

/** The customers who have paid the most across all uploaded statements, each with what they still owe, as vertical bars. */
export default function TopCustomersChart({ rows, loading }) {
  const top = rows.filter((r) => r.receivedTotal > 0).sort((a, b) => b.receivedTotal - a.receivedTotal).slice(0, TOP);
  const scale = Math.max(1, ...top.flatMap((r) => SERIES.map(([k]) => r[k])));
  return (
    <section className="min-w-0 shrink-0 overflow-hidden rounded-xl border border-blue-200 bg-white" aria-label="Top paying customers">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-blue-700 px-3.5 py-2.5 text-white">
        <div><h3 className="text-[12px] font-bold">Top paying customers · overall</h3>
          <p className="text-[10px] text-blue-100">Top {TOP} by payments in all uploaded bank statements, with current outstanding</p></div>
        <div className="flex gap-3 rounded-md bg-white px-2.5 py-1">{SERIES.map(([k, label, color]) => (
          <span key={k} className="flex items-center gap-1 text-[10px] font-bold text-slate-700"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} />{label}</span>
        ))}</div>
      </div>
      {!top.length ? <p className="py-6 text-center text-[11px] text-slate-400">{loading ? 'Loading…' : 'No customer payments yet.'}</p>
        : <div className="overflow-x-auto px-3 pb-3">
          <ol className="flex min-w-[900px] gap-1.5">{top.map((r) => (
            <li key={r.customerId} className="flex min-w-0 flex-1 flex-col">
              <div className="flex h-[210px] items-end justify-center gap-1 border-b border-slate-300 pt-6">
                {SERIES.map(([k, label, color]) => (
                  <div key={k} className="flex h-full min-w-0 max-w-[52px] flex-1 flex-col items-center justify-end" title={`${r.customer} · ${label}: ₹${money(r[k])}`}>
                    <span className="mb-0.5 whitespace-nowrap text-[9px] font-bold tabular-nums" style={{ color }}><span className="sr-only">{label} </span>{compact(r[k]).replace('₹', '')}</span>
                    <span className="w-full max-w-[28px] rounded-t-[4px]" style={{ height: `${Math.max(0, r[k] / scale) * 88}%`, minHeight: r[k] > 0 ? 2 : 0, background: color }} />
                  </div>
                ))}
              </div>
              <div className="mt-1.5 line-clamp-3 text-center text-[9px] font-semibold leading-tight text-slate-700" title={r.customer}>{r.customer}</div>
            </li>
          ))}</ol>
        </div>}
    </section>
  );
}
