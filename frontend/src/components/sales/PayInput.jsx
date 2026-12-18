'use client';
import { inputCls } from './Dialogs';

/* Payment terms as the team writes them: A (advance) or L (LC), a dash, then the days: A-30, L-90. The same text goes into the email. */
export function parsePay(v) {
  if (/^\s*immediate\s*$/i.test(String(v || ''))) return { type: 'I', days: '' };
  const m = String(v || '').trim().match(/^([AL])\s*[-–]?\s*(\d{0,3})$/i);
  return m ? { type: m[1].toUpperCase(), days: m[2] } : { type: '', days: '', other: String(v || '').trim() };
}
export const composePay = (type, days) => (type === 'I' ? 'Immediate' : type ? (days ? `${type}-${days}` : type) : '');

export default function PayInput({ value, onChange }) {
  const { type, days, other } = parsePay(value);
  return (
    <div>
      <div className="flex items-center gap-2">
        {[['A', 'Advance'], ['L', 'LC'], ['I', 'Immediate']].map(([k, l]) => (
          <button key={k} type="button" aria-pressed={type === k} onClick={() => onChange(composePay(type === k ? '' : k, days))}
            className={`rounded-md border px-2.5 py-1.5 text-[12px] ${type === k ? 'border-[#315bd6] bg-[#eef3ff] font-semibold text-[#1b3c8c]' : 'border-[#e4e9f1] bg-white text-[#4c5a71]'}`}>{k === 'I' ? l : `${k} · ${l}`}</button>
        ))}
        {type !== 'I' && <>
          <span className="text-[#77839a]">-</span>
          <input className={`${inputCls} !w-20`} inputMode="numeric" maxLength={3} placeholder="days" aria-label="Payment days" value={days}
            onChange={(e) => onChange(composePay(type || 'A', e.target.value.replace(/\D/g, '')))} />
        </>}
        <span className="text-xs text-[#77839a]">{type ? composePay(type, days) : ''}</span>
      </div>
      {other && <p className="mt-1 text-[11px] text-[#9a6b1f]">Earlier text: “{other}”. Choose A, L or Immediate to replace it.</p>}
    </div>
  );
}
