'use client';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/* One priority flag per customer, the same in Master Data, Offers and Collections: 3 Red, 2 Yellow, 1 Green (the default). */
export const FLAGS = {
  3: { name: 'Red', hint: 'High priority', color: '#dc2626' },
  2: { name: 'Yellow', hint: 'Medium priority', color: '#eab308' },
  1: { name: 'Green', hint: 'Normal', color: '#16a34a' },
};
export const nextLevel = (level) => ((level || 1) % 3) + 1;            // Green → Yellow → Red → Green

export function Flag({ level = 1, size = 16 }) {
  const { color } = FLAGS[level] || FLAGS[1];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="inline-block shrink-0 align-middle">
      <path d="M5 3v18" stroke="#64748b" strokeWidth="2" strokeLinecap="round" />
      <path d="M6 4h13l-3 4.5L19 13H6z" fill={color} />
    </svg>
  );
}

export function FlagButton({ level = 1, name, onClick, size = 17, ...rest }) {
  const flag = FLAGS[level] || FLAGS[1];
  return (
    <button type="button" {...rest} onClick={(e) => { e.stopPropagation(); onClick(); }}
      aria-label={`Priority of ${name}: ${flag.name}. Click to change`} title={`${flag.name}: ${flag.hint.toLowerCase()} (click to change)`}
      className="rounded p-1 leading-none hover:bg-[#eef2f8]">
      <Flag level={level} size={size} />
    </button>
  );
}

/* The Priority column header: one drop-down to sort by flag and to show only one colour. Drawn on the page body so a table cannot clip it.
   level 0 = every flag. dir: 'desc' = Red first, 'asc' = Green first, null = not sorted by priority. */
export function PriorityHead({ level, onLevel, counts, dir, onSort }) {
  const [at, setAt] = useState(null);
  const button = useRef(null);
  const box = useRef(null);
  useEffect(() => {
    if (!at) return undefined;
    const close = () => setAt(null);
    const outside = (e) => { if (!box.current?.contains(e.target) && !button.current?.contains(e.target)) close(); };
    const key = (e) => { if (e.key === 'Escape') { close(); button.current?.focus(); } };
    const scrolled = (e) => { if (!box.current?.contains(e.target)) close(); };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', key);
    document.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', key);
      document.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', close);
    };
  }, [at]);
  const toggle = (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    setAt((open) => (open ? null : { top: r.bottom + 4, left: r.left }));
  };
  return (
    <span className="inline-block normal-case" onClick={(e) => e.stopPropagation()}>
      <button ref={button} type="button" aria-haspopup="dialog" aria-expanded={!!at} aria-label="Sort and filter by priority" title="Sort or filter by priority"
        onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
        className={`flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 font-extrabold uppercase hover:bg-white ${level || dir ? 'bg-[#315bd6]/10 text-[#315bd6]' : ''}`}>
        Priority{level ? <Flag level={level} size={12} /> : null} {dir ? (dir === 'asc' ? '↑' : '↓') : ''} ▾
      </button>
      {at && createPortal(
        <div ref={box} className="col-popover" style={at} role="dialog" aria-label="Sort and filter by priority" onClick={(e) => e.stopPropagation()}>
          {[['desc', '↓ Red first'], ['asc', '↑ Green first']].map(([d, label]) => (
            <button key={d} type="button" className={`col-sort ${dir === d ? 'is-on' : ''}`} onClick={() => { onSort(dir === d ? null : d); setAt(null); }}>{label}</button>
          ))}
          <div className="col-filter" role="radiogroup" aria-label="Show priority">
            {[0, 3, 2, 1].map((value) => (
              <button key={value} type="button" role="radio" aria-checked={level === value} className={`col-sort flex w-full items-center justify-between gap-6 ${level === value ? 'is-on' : ''}`}
                onClick={() => { onLevel(value); setAt(null); }}>
                <span className="flex items-center gap-1.5">{value ? <><Flag level={value} size={13} />{FLAGS[value].name}</> : 'All priorities'}</span>
                {counts && <span className="tabular-nums">{counts[value]}</span>}
              </button>
            ))}
          </div>
        </div>, document.body)}
    </span>
  );
}
