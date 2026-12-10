'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/apiFetch';
import { inr, dateLabel } from '@/components/reconciliation/format';

/* Global search: customer name, invoice number or UTR. Opens with "/" or Ctrl/Cmd+K, anywhere in the app.
   Results are limited by the server to what the person may see. */
export function SearchButton({ collapsed, onOpen }) {
  return <button className={`gs-trigger${collapsed ? ' is-collapsed' : ''}`} onClick={onOpen} title="Search (press /)" aria-label="Search customers, invoices or UTR">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>
    {!collapsed && <><span>Search</span><kbd>/</kbd></>}
  </button>;
}

export default function GlobalSearch({ open, onClose }) {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef(null);

  useEffect(() => { if (open) { setQ(''); setData(null); setActive(0); setTimeout(() => input.current?.focus(), 30); } }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const term = q.trim();
    if (term.length < 2) { setData(null); return undefined; }
    let live = true;
    const timer = setTimeout(async () => {
      setBusy(true);
      try {
        const response = await apiFetch(`/api/search?q=${encodeURIComponent(term)}`, { cache: 'no-store' });
        if (live && response.ok) { setData(await response.json()); setActive(0); }
      } finally { if (live) setBusy(false); }
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [q, open]);

  const rows = useMemo(() => {
    if (!data) return [];
    return [
      ...data.customers.map(c => ({ group: 'Customers', key: `c${c.id}`, title: c.name, meta: `${inr(c.outstanding)} outstanding`, href: `/customers/${c.id}` })),
      ...data.invoices.map(i => ({ group: 'Invoices', key: `i${i.id}`, title: i.number, meta: `${i.customerName} · ${i.isPaid ? 'Paid' : inr(i.outstanding)}${i.due ? ` · due ${dateLabel(i.due)}` : ''}`, href: `/customers/${i.customerId}` })),
      ...data.receipts.map(r => ({ group: 'Bank credits / UTR', key: `r${r.id}`, title: r.utr || 'No UTR', meta: `${inr(r.amount)} · ${r.bank} · ${dateLabel(r.date)} · ${r.customerName || 'No customer yet'} · ${r.stage}`, href: r.customerId ? `/customers/${r.customerId}` : '/reconciliation' })),
    ];
  }, [data]);

  function go(row) { if (!row) return; onClose(); router.push(row.href); }
  function onKey(event) {
    if (event.key === 'Escape') onClose();
    else if (event.key === 'ArrowDown') { event.preventDefault(); setActive(i => Math.min(rows.length - 1, i + 1)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => Math.max(0, i - 1)); }
    else if (event.key === 'Enter') go(rows[active]);
  }
  if (!open) return null;
  let lastGroup = '';
  return <div className="gs-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="gs-box" role="dialog" aria-label="Search">
      <input ref={input} value={q} onChange={e => setQ(e.target.value)} onKeyDown={onKey} placeholder="Customer, invoice number or UTR…" aria-label="Search"/>
      <div className="gs-results">
        {q.trim().length < 2 && <div className="gs-hint">Type at least 2 characters. Try a customer name, an invoice number such as INV-1001, or a UTR.</div>}
        {busy && <div className="gs-hint">Searching…</div>}
        {data && !busy && !rows.length && <div className="gs-hint">Nothing found for “{q.trim()}”.</div>}
        {rows.map((row, index) => {
          const header = row.group !== lastGroup ? <div className="gs-group">{row.group}</div> : null;
          lastGroup = row.group;
          return <React.Fragment key={row.key}>{header}
            <button className={`gs-row${index === active ? ' is-active' : ''}`} onMouseEnter={() => setActive(index)} onClick={() => go(row)}><strong>{row.title}</strong><span>{row.meta}</span></button>
          </React.Fragment>;
        })}
      </div>
    </div>
  </div>;
}
