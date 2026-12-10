'use client';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'react-router-dom';
import { apiFetch } from '@/lib/apiFetch';
import { inr, dateLabel } from '@/components/reconciliation/format';

/* Customer 360: one read-only page answering everything about a customer.
   Data comes from /api/customers/:id/overview (scoped to the person's own customers when he is a salesman). */
const TABS = [['invoices', 'Invoices'], ['receipts', 'Bank receipts'], ['promises', 'Promises'], ['activity', 'Activity']];

const full = value => `₹${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
function Empty({ children }) { return <div className="c360-empty">{children}</div>; }

export default function Customer360() {
  const { id } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('invoices');
  const [openOnly, setOpenOnly] = useState(true);

  useEffect(() => {
    let live = true;
    setData(null); setError('');
    apiFetch(`/api/customers/${encodeURIComponent(id)}/overview`)
      .then(async response => {
        if (!response.ok) throw new Error(response.status === 404 ? 'This customer was not found, or is not one of yours.' : (await response.json().catch(() => ({}))).detail || `Request failed (${response.status})`);
        return response.json();
      })
      .then(body => live && setData(body))
      .catch(err => live && setError(err.message));
    return () => { live = false; };
  }, [id]);

  if (error) return <div className="c360"><div className="wk-error">{error}</div><Link href="/customers" className="wk-open">Back to customers</Link></div>;
  if (!data) return <div className="enterprise-state">Loading customer…</div>;

  const { customer, summary } = data;
  const invoices = openOnly ? data.invoices.filter(i => !i.isPaid) : data.invoices;
  const used = summary.creditUsedPct;

  return <div className="c360">
    <header className="c360-head">
      <div>
        <h1>{customer.name}</h1>
        <p>{[customer.salesman && `Salesman: ${customer.salesman}`, customer.phone, customer.email].filter(Boolean).join(' · ') || 'No contact details saved'}</p>
        {customer.note && <p className="c360-note">{customer.note}</p>}
      </div>
      <Link href="/customers" className="wk-open">All customers</Link>
    </header>

    <div className="c360-kpis">
      <div><span>Outstanding</span><strong>{inr(summary.outstanding)}</strong></div>
      <div className={summary.overdue > 0 ? 'is-bad' : ''}><span>Overdue</span><strong>{inr(summary.overdue)}</strong></div>
      <div><span>Open invoices</span><strong>{summary.openInvoices}<small> of {summary.totalInvoices}</small></strong></div>
      <div className={used != null && used > 100 ? 'is-bad' : ''}><span>Credit limit</span><strong>{summary.creditLimit ? inr(summary.creditLimit) : 'Not set'}</strong>{used != null && <small>{used}% used</small>}</div>
      <div><span>Oldest due</span><strong>{summary.oldestDue ? dateLabel(summary.oldestDue) : '-'}</strong></div>
    </div>

    <div className="c360-tabs">{TABS.map(([key, label]) => <button key={key} className={tab === key ? 'is-active' : ''} onClick={() => setTab(key)}>{label}{key === 'receipts' && data.receipts.length ? ` (${data.receipts.length})` : ''}</button>)}</div>

    {tab === 'invoices' && <section className="c360-panel">
      <label className="c360-toggle"><input type="checkbox" checked={openOnly} onChange={e => setOpenOnly(e.target.checked)}/> Open invoices only</label>
      {!invoices.length ? <Empty>No invoices to show.</Empty> : <div className="c360-table-wrap"><table className="c360-table">
        <thead><tr><th>Invoice</th><th>Date</th><th>Due</th><th className="num">Amount</th><th className="num">Outstanding</th><th>Overdue</th><th>Salesman</th></tr></thead>
        <tbody>{invoices.map(i => <tr key={i.id} className={i.isPaid ? 'is-paid' : ''}>
          <td><strong>{i.number}</strong></td><td>{dateLabel(i.date)}</td><td>{dateLabel(i.due)}</td><td className="num">{full(i.amount)}</td>
          <td className="num"><strong>{i.isPaid ? 'Paid' : inr(i.outstanding)}</strong></td>
          <td>{!i.isPaid && i.daysOverdue > 0 ? <span className="c360-pill bad">{i.daysOverdue} days</span> : '-'}</td><td>{i.salesman || '-'}</td></tr>)}</tbody>
      </table></div>}
    </section>}

    {tab === 'receipts' && <section className="c360-panel">
      {!data.receipts.length ? <Empty>No bank credits have been matched to this customer.</Empty> : <div className="c360-table-wrap"><table className="c360-table">
        <thead><tr><th>Date</th><th>Bank</th><th>UTR</th><th className="num">Amount</th><th>Salesman</th><th>Stage</th></tr></thead>
        <tbody>{data.receipts.map(r => <tr key={r.id}><td>{dateLabel(r.date)}</td><td>{r.bank}</td><td className="mono">{r.utr || '-'}</td><td className="num"><strong>{full(r.amount)}</strong></td><td>{r.salesman || '-'}</td><td><span className="c360-pill">{r.stage}</span></td></tr>)}</tbody>
      </table></div>}
      {data.payments.length > 0 && <><h3>Payments recorded in the system</h3><div className="c360-table-wrap"><table className="c360-table">
        <thead><tr><th>Date</th><th className="num">Amount</th><th>Source</th><th>Note</th></tr></thead>
        <tbody>{data.payments.map(p => <tr key={p.id}><td>{dateLabel(p.date)}</td><td className="num">{full(p.amount)}</td><td>{String(p.source || '').replaceAll('_', ' ').toLowerCase()}</td><td>{p.note || ''}</td></tr>)}</tbody>
      </table></div></>}
    </section>}

    {tab === 'promises' && <section className="c360-panel">
      {!data.commitments.length && !data.reminders.length ? <Empty>No promises or reminders for this customer.</Empty> : <>
        {data.commitments.length > 0 && <div className="c360-table-wrap"><table className="c360-table">
          <thead><tr><th>Promised for</th><th className="num">Amount</th><th className="num">Received</th><th>Status</th><th>Note</th></tr></thead>
          <tbody>{data.commitments.map(c => <tr key={c.id}><td>{dateLabel(c.promisedDate)}</td><td className="num">{full(c.amount)}</td><td className="num">{full(c.fulfilled)}</td><td><span className={`c360-pill ${c.status === 'BROKEN' ? 'bad' : ''}`}>{c.status}</span></td><td>{c.note || ''}</td></tr>)}</tbody>
        </table></div>}
        {data.reminders.length > 0 && <><h3>Your reminders</h3><ul className="c360-list">{data.reminders.map(r => <li key={r.id}><strong>{r.title || 'Reminder'}</strong><span>{r.done ? 'Done' : `Due ${dateLabel(r.due)}`}</span></li>)}</ul></>}
      </>}
    </section>}

    {tab === 'activity' && <section className="c360-panel">
      {!data.activity.length ? <Empty>No follow-up history yet.</Empty> : <ul className="c360-list">{data.activity.map((a, index) => <li key={index}><strong>{String(a.type || '').replaceAll('_', ' ')}</strong><span>{a.text}</span><small>{dateLabel(a.at)}</small></li>)}</ul>}
      {data.staff.length > 0 && <><h3>Team on this account</h3><ul className="c360-list">{data.staff.map((s, index) => <li key={index}><strong>{s.name}</strong><span>{String(s.role || '').replaceAll('_', ' ')}</span><small>{s.email || ''}</small></li>)}</ul></>}
    </section>}
  </div>;
}
