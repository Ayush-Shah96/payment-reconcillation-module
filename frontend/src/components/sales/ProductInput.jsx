'use client';
import { useMemo, useState } from 'react';
import { inputCls } from './Dialogs';

/* Product box with suggestions from the first letters, by name or code. Up/Down moves, Enter or Tab picks the highlighted one. */
export default function ProductInput({ value, onChange, products, placeholder = 'Product (name or code)', inputRef, label = 'Product' }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const matches = useMemo(() => {
    const q = String(value || '').trim().toLowerCase();
    if (!q) return [];
    const list = (products || []).filter((p) => (p.name || '').toLowerCase().includes(q) || (p.code || '').toLowerCase().startsWith(q));
    list.sort((a, b) => {
      const sa = (a.code || '').toLowerCase() === q ? 0 : (a.name || '').toLowerCase().startsWith(q) ? 1 : 2;
      const sb = (b.code || '').toLowerCase() === q ? 0 : (b.name || '').toLowerCase().startsWith(q) ? 1 : 2;
      return sa - sb || (a.name || '').localeCompare(b.name || '');
    });
    return list.slice(0, 7);
  }, [value, products]);
  const exact = matches.length === 1 && matches[0].name.toLowerCase() === String(value || '').trim().toLowerCase();
  const show = open && matches.length > 0 && !exact;
  const pick = (p) => { onChange(p.name); setOpen(false); setHi(0); };
  return (
    <div className="relative">
      <input ref={inputRef} data-prod className={inputCls} placeholder={placeholder} aria-label={label} autoComplete="off" value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setHi(0); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (!show) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, matches.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
          else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); pick(matches[hi]); }
          else if (e.key === 'Tab' && !e.shiftKey) { pick(matches[hi]); }  // focus still moves on
          else if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
        }} />
      {show && (
        <ul role="listbox" className="absolute left-0 right-0 z-30 mt-1 max-h-56 overflow-auto rounded-[10px] border border-[#e4e9f1] bg-white py-1 text-sm shadow-lg">
          {matches.map((p, i) => (
            <li key={p.name} role="option" aria-selected={i === hi}
              onMouseDown={(e) => { e.preventDefault(); pick(p); }}
              className={`cursor-pointer px-3 py-1.5 ${i === hi ? 'bg-[#eef3ff]' : ''}`}>
              {p.name}{p.code && <span className="ml-2 text-xs text-[#77839a]">{p.code}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
