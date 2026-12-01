'use client';
import { useState, useRef, useEffect, useCallback } from 'react';
export function CustomerCombobox({ customers, value, onChange, placeholder = 'Type to search…', label, className = '' }) {
    const [query, setQuery] = useState('');
    const [open, setOpen] = useState(false);
    const [highlight, setHighlight] = useState(0);
    const boxRef = useRef(null);
    const inputRef = useRef(null);
    const selected = customers.find(c => c.id === value);
    const filtered = useCallback(() => {
        const q = query.trim().toLowerCase();
        if (!q)
            return customers;
        return customers.filter(c => c.name.toLowerCase().includes(q));
    }, [customers, query]);
    const results = filtered();
    useEffect(() => { setHighlight(0); }, [query, open]);
    useEffect(() => {
        function onClick(e) {
            if (boxRef.current && !boxRef.current.contains(e.target))
                setOpen(false);
        }
        document.addEventListener('mousedown', onClick);
        return () => document.removeEventListener('mousedown', onClick);
    }, []);
    function pick(id) {
        onChange(id);
        setOpen(false);
        const c = customers.find(x => x.id === id);
        setQuery(c?.name || '');
        inputRef.current?.blur();
    }
    function onKeyDown(e) {
        if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) {
            setOpen(true);
            return;
        }
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setHighlight(h => Math.min(h + 1, results.length - 1));
        }
        else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHighlight(h => Math.max(h - 1, 0));
        }
        else if (e.key === 'Enter') {
            e.preventDefault();
            if (open && results[highlight])
                pick(results[highlight].id);
        }
        else if (e.key === 'Escape') {
            setOpen(false);
        }
    }
    return (<div ref={boxRef} className={`relative ${className}`}>
      {label && <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">{label}</label>}
      <input ref={inputRef} type="text" value={selected && !open ? selected.name : query} placeholder={placeholder} onChange={(e) => { setQuery(e.target.value); setOpen(true); }} onFocus={() => { setQuery(''); setOpen(true); }} onBlur={() => { if (!open)
        setQuery(selected?.name || ''); }} onKeyDown={onKeyDown} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:bg-white"/>
      {open && (<div className="absolute z-30 mt-1 w-full max-h-52 overflow-y-auto border border-[#c5c2ae] rounded-lg bg-white shadow-lg">
          {results.length === 0 ? (<p className="px-3 py-2 text-[12px] text-gray-400">No customers found</p>) : (results.map((c, i) => (<button key={c.id} type="button" onMouseDown={(e) => { e.preventDefault(); pick(c.id); }} onMouseEnter={() => setHighlight(i)} className={`block w-full text-left px-3 py-2 text-[13px] ${i === highlight ? 'bg-[#1b4f99] text-white' : 'text-gray-700 hover:bg-gray-50'}`}>
                {c.name}
              </button>)))}
        </div>)}
    </div>);
}
