'use client';
import { useRef } from 'react';
import { inputCls } from './Dialogs';

/* Payment terms as the team writes them: A (advance), L (LC), C (credit / loan), PDC (post dated cheque) or Immediate, a dash, then the days: A-30, L-90, C-30, Immediate-3. The same text goes into the email. */
export function parsePay(v) {
  const im = String(v || '').trim().match(/^immediate\s*(?:[-–]\s*(\d{1,3}))?$/i);
  if (im) return { type: 'I', days: im[1] || '' };
  const m = String(v || '').trim().match(/^(pdc|[ALC])\s*[-–]?\s*(\d{0,3})$/i);
  return m ? { type: m[1].length > 1 ? 'P' : m[1].toUpperCase(), days: m[2] } : { type: '', days: '', other: String(v || '').trim() };
}
export const composePay = (type, days) => (type === 'P' ? (days ? `PDC-${days}` : 'PDC') : type === 'I' ? (days ? `Immediate-${days}` : 'Immediate') : type ? (days ? `${type}-${days}` : type) : '');

export default function PayInput({ value, onChange }) {
  const { type, days, other } = parsePay(value);
  const daysRef = useRef(null);
  const choose = (k) => { onChange(composePay(k, days)); requestAnimationFrame(() => daysRef.current?.focus()); };
  return (
    <div>
      <div className="flex items-center gap-2">
        {[['A', 'Advance'], ['L', 'LC'], ['C', 'Credit'], ['P', 'PDC'], ['I', 'Immediate']].map(([k, l]) => (
          <button key={k} id={`pay-btn-${k}`} type="button" data-pay-type aria-pressed={type === k}
            onClick={() => choose(k)}
            className={`rounded-md border px-2.5 py-1.5 text-[12px] focus:outline-none focus:ring-2 focus:ring-[#315bd6] ${type === k ? 'border-[#315bd6] bg-[#eef3ff] font-semibold text-[#1b3c8c]' : 'border-[#e4e9f1] bg-white text-[#4c5a71]'}`}>{k === 'I' || k === 'P' ? l : `${k} · ${l}`}</button>
        ))}
        {type && <>
          <span className="text-[#77839a]">-</span>
          <input ref={daysRef} data-pay-days className={`${inputCls} !w-20`} inputMode="numeric" maxLength={3} placeholder="days" aria-label="Payment days" value={days}
            onChange={(e) => onChange(composePay(type || 'A', e.target.value.replace(/\D/g, '')))} />
        </>}
        <span className="text-xs text-[#77839a]">{type ? composePay(type, days) : ''}</span>
      </div>
      {other && <p className="mt-1 text-[11px] text-[#9a6b1f]">Earlier text: “{other}”. Choose Advance, LC, Credit, PDC or Immediate to replace it.</p>}
    </div>
  );
}
