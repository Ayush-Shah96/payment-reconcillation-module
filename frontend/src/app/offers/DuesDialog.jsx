'use client';
import { useEffect, useRef, useState } from 'react';
import { salesApi } from '@/lib/offers/api';
import { Modal, btnPrimary, btnGhost } from './Dialogs';
import { shortName, fmtDate, rupees } from '@/lib/offers/util';

const AGES = [['1–30 days', 1, 30], ['31–60 days', 31, 60], ['61–90 days', 61, 90], ['Over 90 days', 91, Infinity]];

const total = (list) => list.reduce((t, i) => t + i.outstanding, 0);
const invoicesText = (n) => `${n} invoice${n === 1 ? '' : 's'}`;
const daysText = (n) => `${n} day${n === 1 ? '' : 's'}`;

/* The day counts behind the four figures. days = today less the due date: above 0 is overdue, below 0 is still to come. */
export function dueSummary(invoices) {
  const overdue = invoices.filter((i) => i.days !== null && i.days > 0);
  const today = invoices.filter((i) => i.days === 0);
  const coming = invoices.filter((i) => i.days !== null && i.days < 0);
  const oldest = overdue.reduce((a, b) => (!a || b.days > a.days ? b : a), null);
  const next = coming.reduce((a, b) => (!a || b.days > a.days ? b : a), null);
  const amount = total(overdue);
  return {
    overdue, today, coming, oldest, next, amount,
    average: amount > 0 ? Math.round(overdue.reduce((t, i) => t + i.days * i.outstanding, 0) / amount) : 0,     // weighted by amount
    nextAmount: next ? total(coming.filter((i) => i.days === next.days)) : 0,
    notDueCount: invoices.filter((i) => i.days === null || i.days < 0).length,
    ages: AGES.map(([label, from, to]) => {
      const list = overdue.filter((i) => i.days >= from && i.days <= to);
      return { label, count: list.length, amount: total(list) };
    }),
  };
}

function Card({ label, value, tone, box, children }) {
  return (
    <div className={`rounded-[12px] border px-4 py-3 ${box}`}>
      <div className="text-[9.5px] font-bold uppercase tracking-widest text-[#77839a]">{label}</div>
      <div className={`text-[22px] font-bold leading-8 tabular-nums ${tone}`}>{value}</div>
      <div className="text-[11.5px] leading-4 text-[#5b6880]">{children}</div>
    </div>
  );
}

function Stat({ label, value, note, tone = 'text-[#1b2943]' }) {
  return (
    <div className="px-3 py-2.5">
      <div className="text-[9.5px] font-bold uppercase tracking-widest text-[#8a96aa]">{label}</div>
      <div className={`text-base font-bold tabular-nums ${tone}`}>{value}</div>
      <div className="text-[11px] leading-4 text-[#77839a]">{note}</div>
    </div>
  );
}

/* Shown before an offer is written: what the customer owes and for how long. The salesperson then closes it or goes on to the offer. */
export default function DuesDialog({ customer, onContinue, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const go = useRef(null);
  useEffect(() => {
    let alive = true;
    salesApi(`/customers/${customer.id}/dues`)
      .then((d) => { if (alive) setData(d); })
      .catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [customer.id]);
  useEffect(() => { const t = setTimeout(() => go.current?.focus(), 80); return () => clearTimeout(t); }, []);

  const d = data ? dueSummary(data.invoices) : null;
  const money = (key) => (data ? rupees(data[key]) : error ? '—' : '…');
  const limit = data?.credit;
  const used = limit > 0 && data?.expo !== null && data?.expo !== undefined ? Math.round((100 * data.expo) / limit) : null;
  const biggest = d ? Math.max(1, ...d.ages.map((a) => a.amount)) : 1;

  return (
    <Modal title={`Outstanding · ${shortName(customer.name)}`} onClose={onClose} width="max-w-xl">
      {error && <p role="alert" className="mb-3 rounded-[9px] bg-[#fdf1f1] p-3 text-sm text-[#a23f3f]">Could not read the outstanding: {error}</p>}
      {data && !data.found && <p className="mb-3 rounded-[9px] bg-[#fff8ea] p-3 text-sm text-[#8a5a10]">No invoices found under this customer name.</p>}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <Card label="Due" value={money('due')} tone="text-[#c0392b]" box="border-[#f1c4c4] bg-[#fdf1f1]">
          {d && <>{invoicesText(d.overdue.length)} overdue{d.today.length > 0 && ` · ${d.today.length} due today`}</>}
        </Card>
        <Card label="Not due" value={money('not_due')} tone="text-[#1f8a5b]" box="border-[#cfe3d8] bg-[#eefaf3]">
          {d && invoicesText(d.notDueCount)}
        </Card>
        <Card label="Credit" value={money('credit')} tone="text-[#c0392b]" box="border-[#e4e9f1] bg-white">
          {used !== null && (limit >= data.expo ? `${rupees(limit - data.expo)} still available` : `${rupees(data.expo - limit)} over the limit`)}
          {data && limit === null && 'No credit limit set'}
        </Card>
        <Card label="Expo" value={money('expo')} tone="text-[#7c3aed]" box="border-[#e4e9f1] bg-white">
          {used !== null && (
            <>
              <span className={used > 100 ? 'font-semibold text-[#c0392b]' : ''}>{used}% of credit used</span>
              <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-[#ece8f8]" aria-hidden="true">
                <span className={`block h-full rounded-full ${used > 100 ? 'bg-[#c0392b]' : 'bg-[#7c3aed]'}`} style={{ width: `${Math.min(100, used)}%` }} />
              </span>
            </>
          )}
          {d && data.expo !== null && data.expo !== undefined && data.due + data.not_due - data.expo > 1 && (
            <span className="mt-1 block">{rupees(data.due + data.not_due - data.expo)} on payment hold is not counted</span>
          )}
        </Card>
      </div>

      {d && data.invoices.length > 0 && (
        <>
          <div className="mt-3 grid grid-cols-2 divide-x divide-[#eef1f6] rounded-[12px] border border-[#e4e9f1] sm:grid-cols-3">
            <Stat label="Oldest overdue" tone={d.oldest ? 'text-[#c0392b]' : 'text-[#1f8a5b]'} value={d.oldest ? daysText(d.oldest.days) : 'Nothing overdue'}
              note={d.oldest ? `Due since ${fmtDate(d.oldest.dueDate)}` : ''} />
            <Stat label="Average overdue" value={d.overdue.length ? daysText(d.average) : '—'} note={d.overdue.length ? 'Larger amounts weigh more' : ''} />
            <Stat label="Next due" value={d.next ? `In ${daysText(-d.next.days)}` : '—'}
              note={d.next ? `${rupees(d.nextAmount)} on ${fmtDate(d.next.dueDate)}` : ''} />
          </div>

          {d.overdue.length > 0 && (
            <div className="mt-3 rounded-[12px] border border-[#e4e9f1] px-4 py-3" aria-label="Overdue by age">
              <div className="mb-1.5 flex justify-between text-[9.5px] font-bold uppercase tracking-widest text-[#8a96aa]"><span>How long overdue</span><span>{rupees(d.amount)}</span></div>
              {d.ages.map((a) => (
                <div key={a.label} className={`grid grid-cols-[88px_1fr_76px_104px] items-center gap-2 py-1 text-xs tabular-nums ${a.count ? 'text-[#1b2943]' : 'text-[#aab3c3]'}`}>
                  <span>{a.label}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-[#f4e9e9]" aria-hidden="true"><span className="block h-full rounded-full bg-[#d9534f]" style={{ width: a.amount ? `${Math.max(3, (100 * a.amount) / biggest)}%` : 0 }} /></span>
                  <span className="text-right">{invoicesText(a.count)}</span>
                  <span className="text-right font-semibold">{rupees(a.amount)}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button className={btnGhost} onClick={onClose}>Close</button>
        <button ref={go} className={btnPrimary} onClick={onContinue}>Continue to offer</button>
      </div>
    </Modal>
  );
}
