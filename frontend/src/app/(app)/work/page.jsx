'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSession } from '@/compat/auth';
import { apiFetch } from '@/lib/apiFetch';
import { inr } from '@/components/reconciliation/format';

const ROLE_COPY = {
  SALESMAN: { title: 'Sales workspace', intro: 'Review customer receipts, confirm invoice allocations and keep customer follow-ups moving.', primary: 'Open my payment inbox', href: '/work/bank-receipts' },
  ACCOUNTS: { title: 'Accounts control centre', intro: 'Process bank receipts, review Sales-approved allocations and close accounting updates.', primary: 'Open reconciliation', href: '/reconciliation' },
  ADMIN: { title: 'Operations control centre', intro: 'Keep customer assignment, receipt processing and team handovers moving.', primary: 'Open reconciliation', href: '/reconciliation' },
  SUPER_ADMIN: { title: 'Operations control centre', intro: 'Keep customer assignment, receipt processing and team handovers moving.', primary: 'Open reconciliation', href: '/reconciliation' },
};
let workQueueInFlight = null;

const QUICK_LINKS = [
  { title: 'Bank receipts', detail: 'Review customer credits and invoice allocations', href: '/work/bank-receipts', tag: 'Sales' },
  { title: 'Reconciliation', detail: 'Review bank lines, approved invoices and exceptions', href: '/reconciliation', tag: 'Accounts' },
  { title: 'Customers', detail: 'Open customer details and payment history', href: '/customers', tag: 'Shared' },
  { title: 'Follow-ups', detail: 'Track customer promises and next actions', href: '/follow-up', tag: 'Shared' },
];

export default function WorkPage() {
  const { data: session } = useSession();
  const role = String(session?.user?.role || '').toUpperCase();
  const copy = ROLE_COPY[role] || { title: 'My work queue', intro: 'A single view of the work waiting for you across collections and reconciliation.', primary: 'Open my queue', href: '/dashboard' };
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      if (!workQueueInFlight) {
        workQueueInFlight = (async () => {
          const response = await apiFetch('/api/work/queue', { cache: 'no-store' });
          if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || `Request failed (${response.status})`);
          return response.json();
        })().finally(() => { workQueueInFlight = null; });
      }
      setData(await workQueueInFlight);
    } catch (err) { setError(err.message || 'Could not load your work queue.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const items = data?.items || [];
  const totalAmount = useMemo(() => items.reduce((sum, item) => sum + Number(item.amount || 0), 0), [items]);
  const openItems = items.filter(item => Number(item.count) > 0);
  const isSales = role === 'SALESMAN';
  const isAccounts = role === 'ACCOUNTS';
  const isAdmin = ['ADMIN', 'SUPER_ADMIN', 'SUPERADMIN'].includes(role);
  const links = QUICK_LINKS.filter(x => (x.tag === 'Sales' && (isSales || !role)) || (x.tag === 'Accounts' && (isAccounts || isAdmin || !role)) || x.tag === 'Shared');

  return <div className="work-center">
    <header className="work-center-hero">
      <div><div className="work-eyebrow">COLLECTIONS WORKSPACE</div><h1>{copy.title}</h1><p>{copy.intro}</p></div>
      <div className="work-hero-actions"><span className="work-date-label">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' })}</span><button className="work-refresh" onClick={load} disabled={loading}>{loading ? 'Refreshing…' : '↻ Refresh'}</button></div>
    </header>

    {error && <div className="work-error" role="alert">{error}</div>}
    <section className="work-summary-grid" aria-label="Work summary">
      <article className="work-summary-card"><span className="work-summary-icon blue">↗</span><span className="work-summary-label">Open tasks</span><strong>{loading ? '—' : data?.open ?? 0}</strong><small>Across your accessible work areas</small></article>
      <article className="work-summary-card"><span className="work-summary-icon amber">◷</span><span className="work-summary-label">Areas needing attention</span><strong>{loading ? '—' : openItems.length}</strong><small>Queues with pending items</small></article>
      <article className="work-summary-card"><span className="work-summary-icon green">₹</span><span className="work-summary-label">Value in active queues</span><strong>{loading ? '—' : inr(totalAmount)}</strong><small>Indicative value, not a ledger balance</small></article>
    </section>

    <section className="work-section-head"><div><h2>Needs your attention</h2><p>Start with the items that are waiting for an action.</p></div><span className="work-live-indicator"><i/> Live queue</span></section>
    {loading && !data ? <div className="work-empty">Loading your queue…</div> : !items.length ? <div className="work-empty"><strong>No queue items available</strong><span>Your role's accessible sections will appear here when there is work to do.</span></div> : <div className="work-task-grid">
      {items.map(item => <article className={`work-task-card ${item.count ? 'has-work' : 'is-clear'}`} key={item.key}>
        <div className="work-task-top"><div><span className={`work-task-dot ${item.tone || 'action'}`}/><h3>{item.label}</h3></div><strong className="work-task-count">{item.count}</strong></div>
        <p>{item.hint}</p>
        {item.amount != null && <div className="work-task-amount">{inr(item.amount)} <small>in this queue</small></div>}
        {item.rows?.length > 0 && <div className="work-task-preview">{item.rows.slice(0, 3).map((row, index) => <Link key={`${item.key}-${index}`} to={row.href} className="work-task-row"><span><b>{row.title}</b><small>{row.subtitle}</small></span>{row.amount != null && <strong>{inr(row.amount)}</strong>}</Link>)}</div>}
        <Link href={item.href} className="work-task-open">{item.count ? `Open ${item.count} item${item.count === 1 ? '' : 's'}` : 'Open section'} <span>→</span></Link>
      </article>)}
    </div>}

    <section className="work-section-head work-shortcuts-head"><div><h2>Quick access</h2><p>Go directly to the workspace you need.</p></div></section>
    <div className="work-shortcut-grid">{links.map(link => <Link href={link.href} key={link.href} className="work-shortcut"><span className="work-shortcut-mark">{link.tag === 'Sales' ? 'S' : link.tag === 'Accounts' ? 'A' : '↗'}</span><span><b>{link.title}</b><small>{link.detail}</small></span><strong>→</strong></Link>)}</div>
    {(isSales || isAccounts || isAdmin) && <div className="work-principle-note"><strong>{isSales ? 'Your focus: confirm what the customer paid.' : isAccounts ? 'Your focus: verify and close the accounting update.' : 'Your focus: resolve exceptions and keep the handover moving.'}</strong><span>{isSales ? 'The system keeps the bank reference and customer context alongside the invoice allocation.' : isAccounts ? 'Sales-approved receipts are ready for your accounting review; marking updated records the handover in this app.' : 'Unmatched credits and exceptions should be resolved before they block the Sales or Accounts queue.'}</span></div>}
  </div>;
}
