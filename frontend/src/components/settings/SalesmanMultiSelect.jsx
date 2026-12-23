// PATH: src/components/settings/SalesmanMultiSelect.tsx
// ACTION: ADD (add this file at the path above)
'use client';
import { useEffect, useRef, useState } from 'react';
/**
 * Multi-select dropdown with checkboxes, used for "Map Salesman" in
 * Settings → Users → Staff Accounts. Each toggle is reported immediately.
 */
export function SalesmanMultiSelect({ options, selected, onChange, disabled = false, }) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const ref = useRef(null);
    // The list is placed against the window, so a scrolling table around it cannot cut it off.
    const [place, setPlace] = useState(null);
    function openList() {
        const r = ref.current.getBoundingClientRect();
        const width = Math.max(r.width, 240);
        const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
        setPlace(window.innerHeight - r.bottom < 300 ? { left, width, bottom: window.innerHeight - r.top + 4 } : { left, width, top: r.bottom + 4 });
        setOpen(true);
    }
    useEffect(() => {
        if (!open)
            return;
        function onDown(e) {
            if (ref.current && !ref.current.contains(e.target))
                setOpen(false);
        }
        const onScroll = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
        document.addEventListener('mousedown', onDown);
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', onScroll);
        return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', onScroll); };
    }, [open]);
    const labelOf = (id) => options.find((o) => o.value === id)?.label ?? 'Unknown';
    const summary = selected.length === 0
        ? 'None'
        : selected.length <= 2
            ? selected.map(labelOf).join(', ')
            : `${selected.length} salesmen`;
    const shown = options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()));
    function toggle(id) {
        onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    }
    return (<div ref={ref} className="relative min-w-[140px]">
      <button type="button" disabled={disabled} onClick={() => (open ? setOpen(false) : openList())} className="w-full flex items-center justify-between gap-2 border border-[#c5c2ae] rounded-lg px-2 py-1.5 text-[11.5px] bg-white text-left hover:border-[#1b4f99] focus:outline-none focus:border-[#1b4f99] disabled:opacity-60">
        <span className="truncate text-gray-700">{summary}</span>
        <span className="text-gray-400 shrink-0">▾</span>
      </button>

      {open && (<div style={place} className="fixed z-50 text-left whitespace-normal bg-white border border-[#e0ddd4] rounded-lg shadow-lg p-2 space-y-1.5">
          {options.length > 6 && (<input type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search salesmen…" className="w-full border border-[#c5c2ae] rounded-md px-2 py-1 text-[11.5px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99]"/>)}
          <div className="max-h-56 overflow-y-auto">
            {shown.length === 0 && (<p className="text-[11px] text-gray-400 px-1.5 py-1">No other salesmen</p>)}
            {shown.map((o) => (<label key={o.value} className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-[#f4f3ef] cursor-pointer text-[12px] text-gray-700">
                <input type="checkbox" className="h-3.5 w-3.5 accent-[#1b4f99]" checked={selected.includes(o.value)} onChange={() => toggle(o.value)}/>
                <span className="truncate">{o.label}</span>
              </label>))}
          </div>
        </div>)}
    </div>);
}