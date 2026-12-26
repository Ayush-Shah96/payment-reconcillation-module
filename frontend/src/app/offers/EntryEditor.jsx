'use client';
import { useEffect, useRef } from 'react';
import { PLACES, lineValue, crore } from '@/lib/offers/util';
import ProductInput from './ProductInput';
import { inputCls, btnPrimary, btnGhost } from './Dialogs';
import PayInput from './PayInput';

export const emptyLine = () => ({ product: '', qty: '', rate: '', deliver: '', pay: '', freight: '', notes: '' });

/* Sold boxes for one customer. Blank boxes are allowed; the review screen flags them. */
export default function EntryEditor({ customerName, lines, note, onChange, onSave, onCancel, products, busy, creditDays = '' }) {
  const set = (i, k, v) => onChange({ lines: lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)), note });
  const add = () => onChange({ lines: [...lines, emptyLine()], note });
  const remove = (i) => onChange({ lines: lines.filter((_, j) => j !== i).length ? lines.filter((_, j) => j !== i) : [emptyLine()], note });
  const box = useRef(null);
  const prevCount = useRef(0);
  // Sold pressed (or another product added): the cursor goes straight to the Product box.
  useEffect(() => {
    const inputs = box.current?.querySelectorAll('[data-prod]');
    if (inputs && inputs.length) inputs[inputs.length - 1].focus();
    prevCount.current = lines.length;
  }, [lines.length]);
  const lc = 'block text-[10px] font-semibold uppercase tracking-wide text-gray-400';
  const ci = `${inputCls} !min-h-[30px] !py-1 mt-1`;
  return (
    <div ref={box} onKeyDown={(e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); onSave(); }
      if (e.key === 'Escape') onCancel();
    }}>
      <datalist id="sales-deliver">{PLACES.map((p) => <option key={p} value={p} />)}</datalist>
      {lines.map((l, i) => {
        const fr = Number(String(l.freight ?? '').replace(/,/g, ''));
        const total = (Number(l.rate) || 0) + (Number.isFinite(fr) ? fr : 0);
        return (
          <div key={i} className="mb-2.5 rounded-lg border border-[#d9e2f5] bg-[#f6f9ff] p-3">
            <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-6">
              <label className={`${lc} col-span-2 sm:col-span-3`}>{lines.length > 1 ? `Product ${i + 1}` : 'Product'}
                <div className="mt-1"><ProductInput value={l.product} products={products} onChange={(v) => set(i, 'product', v)} /></div></label>
              <label className={lc}>Qty (MT)<input className={ci} inputMode="decimal" value={l.qty} onChange={(e) => set(i, 'qty', e.target.value)} /></label>
              <label className={lc}>Rate (₹/kg)<input className={ci} inputMode="decimal" value={l.rate} onChange={(e) => set(i, 'rate', e.target.value)} /></label>
              <label className={lc}>Freight (₹ or E)<input className={ci} value={l.freight} onChange={(e) => set(i, 'freight', e.target.value)} /></label>
              <label className={`${lc} col-span-2 sm:col-span-3`}>Dispatch from<input className={ci} list="sales-deliver" value={l.deliver} onChange={(e) => set(i, 'deliver', e.target.value)} /></label>
              <div className={`${lc} col-span-2 sm:col-span-6`}>Payment terms<div className="mt-1"><PayInput creditDays={creditDays} value={l.pay} onChange={(v) => set(i, 'pay', v)} /></div></div>
              <label className={`${lc} col-span-2 sm:col-span-5`}>Notes<input className={ci} value={l.notes} onChange={(e) => set(i, 'notes', e.target.value)} /></label>
              <div className="col-span-2 flex items-end justify-between gap-2 sm:col-span-1">
                <span className="pb-1.5 text-[10.5px] text-[#77839a]">{l.rate ? `Total ₹${Number(total.toFixed(2))}/kg` : ''}</span>
                {lines.length > 1 && <button className={`${btnGhost} !min-h-[30px]`} onClick={() => remove(i)} aria-label="Remove this product">×</button>}
              </div>
            </div>
          </div>
        );
      })}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <button className="text-[12px] text-[#315bd6]" onClick={add}>+ Another product</button>
          <span className="text-xs text-[#77839a]">Value {crore(lines.reduce((s, l) => s + lineValue(l.qty, (Number(l.rate) || 0) + (Number(String(l.freight ?? '').replace(/,/g, '')) || 0)), 0))}</span>
        </div>
        <div className="flex gap-2">
          <button className={btnGhost} onClick={onCancel}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={onSave}>{busy ? 'Saving…' : 'Save sold'} <span className="ml-1 hidden text-xs opacity-80 sm:inline">Ctrl+Enter</span></button>
        </div>
      </div>
    </div>
  );
}
