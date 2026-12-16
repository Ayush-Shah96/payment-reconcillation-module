'use client';
import { PLACES, lineValue, crore } from './util';
import { inputCls, btnPrimary, btnGhost } from './Dialogs';

export const emptyLine = () => ({ product: '', qty: '', rate: '', deliver: '', pay: '', freight: '', notes: '' });

/* Sold boxes for one customer. Blank boxes are allowed; the review screen flags them. */
export default function EntryEditor({ customerName, lines, note, onChange, onSave, onCancel, products, busy }) {
  const set = (i, k, v) => onChange({ lines: lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)), note });
  const add = () => onChange({ lines: [...lines, emptyLine()], note });
  const remove = (i) => onChange({ lines: lines.filter((_, j) => j !== i).length ? lines.filter((_, j) => j !== i) : [emptyLine()], note });
  const total = lines.reduce((s, l) => s + lineValue(l.qty, l.rate), 0);
  const listId = `products-${customerName.replace(/\W+/g, '').slice(0, 20)}`;
  return (
    <div className="mt-2 rounded-[10px] border border-[#c9d7f7] bg-[#eef3ff]/40 p-3" onKeyDown={(e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); onSave(); }
      if (e.key === 'Escape') onCancel();
    }}>
      <datalist id={listId}>{(products || []).map((p) => <option key={p.name} value={p.code || p.name}>{p.name}</option>)}</datalist>
      <datalist id="sales-deliver">{PLACES.map((p) => <option key={p} value={p} />)}</datalist>
      {lines.map((l, i) => (
        <div key={i} className="mb-2 grid grid-cols-2 gap-2 lg:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))_minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,1.5fr)_auto]">
          <input className={inputCls} list={listId} placeholder="Product (name or code)" aria-label="Product" value={l.product} onChange={(e) => set(i, 'product', e.target.value)} />
          <input className={inputCls} inputMode="decimal" placeholder="Qty MT" aria-label="Quantity (MT)" value={l.qty} onChange={(e) => set(i, 'qty', e.target.value)} />
          <input className={inputCls} inputMode="decimal" placeholder="Rate ₹/kg" aria-label="Rate (₹/kg)" value={l.rate} onChange={(e) => set(i, 'rate', e.target.value)} />
          <input className={inputCls} list="sales-deliver" placeholder="Deliver from" aria-label="Deliver from" value={l.deliver} onChange={(e) => set(i, 'deliver', e.target.value)} />
          <input className={inputCls} placeholder="Pay (A · L · days)" aria-label="Payment terms" value={l.pay} onChange={(e) => set(i, 'pay', e.target.value)} />
          <input className={inputCls} placeholder="Freight (₹ or E)" aria-label="Freight" value={l.freight} onChange={(e) => set(i, 'freight', e.target.value)} />
          <input className={inputCls} placeholder="Notes" aria-label="Notes" value={l.notes} onChange={(e) => set(i, 'notes', e.target.value)} />
          <button className={btnGhost} onClick={() => remove(i)} aria-label="Remove this product">×</button>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <button className="text-sm text-[#315bd6]" onClick={add}>+ Another product</button>
          <span className="text-xs text-[#77839a]">Value {crore(total)}</span>
        </div>
        <div className="flex gap-2">
          <button className={btnGhost} onClick={onCancel}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={onSave}>{busy ? 'Saving…' : 'Save entry'} <span className="ml-1 hidden text-xs opacity-80 sm:inline">Ctrl+Enter</span></button>
        </div>
      </div>
    </div>
  );
}
