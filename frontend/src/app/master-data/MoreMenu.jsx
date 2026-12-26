'use client';
import { useEffect, useRef, useState } from 'react';

/** The secondary actions of a Master Data toolbar, behind one button. ``items``: [{label, onClick, disabled, hidden}]. */
export default function MoreMenu({ items, label = 'More' }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = event => { if (!box.current?.contains(event.target)) setOpen(false); };
    const escape = event => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  return <div className="relative" ref={box}>
    <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(v => !v)}
      className="h-8 px-3 text-[12px] border border-[#d5d9e2] rounded-lg bg-white hover:bg-[#f6f7fa] text-gray-700 font-medium">{label} ▾</button>
    {open && <div role="menu" className="absolute right-0 top-9 z-40 min-w-[220px] rounded-lg border border-[#d5d9e2] bg-white py-1 shadow-lg">
      {items.filter(i => !i.hidden).map(item => <button key={item.label} type="button" role="menuitem" disabled={item.disabled}
        onClick={() => { setOpen(false); item.onClick(); }}
        className="block w-full px-3 py-2 text-left text-[12px] text-gray-700 hover:bg-[#f2f4f8] disabled:opacity-40">{item.label}</button>)}
    </div>}
  </div>;
}
