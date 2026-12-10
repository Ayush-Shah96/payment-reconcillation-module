'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { useCompanyName } from '@/hooks/useCompanyName';
import { EmailChipField } from '@/components/dashboard/EmailModal';
import { METHOD_LABELS, dateLabel, money, responseError } from '@/components/reconciliation/format';
import { emlDraft, voucherHtml, voucherText } from './voucher';

const METHOD_HELP = {
  BEST: 'Invoices whose total matches this receipt, or comes closest without going over. You can change the selection.',
  FIFO: 'Oldest due invoices are paid first; the last one may be part-paid. You can change the selection.',
  MANUAL: 'Tick the invoices this receipt pays.',
};
const URL_BODY_LIMIT = 1800;              // longer mailto / web-mail links are cut off or refused
const paise = value => Math.round((Number(value) || 0) * 100);
const sameSelection = (a, b) => JSON.stringify(Object.entries(a).map(([k, v]) => [k, paise(v)]).sort()) === JSON.stringify(Object.entries(b).map(([k, v]) => [k, paise(v)]).sort());
const asPicks = list => Object.fromEntries((list || []).filter(i => i.amount != null).map(i => [i.invoiceNumber, String(i.amount)]));
async function getJson(path) {
  const response = await apiFetch(path, { cache: 'no-store' });
  if (!response.ok) throw await responseError(response, 'Could not load');
  return response.json();
}

/**
 * The big popup of Payments > Invoices: invoice selection (Best Case / FIFO / Manual) on the left, the receipt voucher mail
 * on the right. The mail buttons work once the selection shown is the one that is saved.
 */
export default function VoucherModal({ row, method: initialMethod, userName, onClose, onSave }) {
  const editable = !!row.canEdit;
  const companyName = useCompanyName();
  const [method, setMethod] = useState(initialMethod || row.matchMethod || 'MANUAL');
  const [invoices, setInvoices] = useState(null);     // the customer's open invoices (editable receipts only)
  const [picked, setPicked] = useState(null);
  const [saved, setSaved] = useState(() => Object.fromEntries((row.allocations || []).map(a => [a.invoiceNumber, String(a.amount)])));
  const [info, setInfo] = useState(null);             // voucher number, mail ids, saved lines
  const [settings, setSettings] = useState({});
  const [to, setTo] = useState([]);
  const [cc, setCc] = useState([]);
  const [toInput, setToInput] = useState('');
  const [ccInput, setCcInput] = useState('');
  const [subject, setSubject] = useState(null);
  const [message, setMessage] = useState('Dear Sir / Madam,\n\nThank you for your payment. Please find below the receipt voucher and the invoices it has been adjusted against.');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('');
  const first = useRef(true);

  useEffect(() => {
    const esc = event => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [voucher, config] = await Promise.all([getJson(`/api/reconciliation/sales/receipts/${row.id}/voucher`), getJson('/api/settings').catch(() => ({}))]);
        if (!alive) return;
        setInfo(voucher); setSettings(config || {}); setTo(voucher.to); setCc(voucher.cc);
      } catch (err) { if (alive) setError(err?.message || 'Could not load the voucher.'); }
    })();
    return () => { alive = false; };
  }, [row.id]);

  const propose = useCallback(async next => {
    const result = await getJson(`/api/reconciliation/sales/receipts/${row.id}/proposal?method=${next}`);
    setInvoices(current => current || result.invoices);
    setPicked(asPicks(result.invoices));
  }, [row.id]);
  useEffect(() => {
    if (!editable || !first.current) return;
    first.current = false;
    // Opened from "Mail voucher" (no method picked): show what is saved, not a fresh proposal.
    propose(initialMethod || 'MANUAL').catch(err => setError(err?.message || 'Could not load invoices.'));
  }, [editable, initialMethod, propose]);

  function choose(next) {
    setMethod(next); setStatus(''); setError('');
    // Best Case and FIFO propose again; Manual keeps what is ticked so it can be changed by hand.
    if (next !== 'MANUAL') propose(next).catch(err => setError(err?.message || 'Could not load invoices.'));
  }
  function toggle(invoice) {
    setStatus('');
    setPicked(current => {
      const next = { ...current };
      if (invoice.invoiceNumber in next) { delete next[invoice.invoiceNumber]; return next; }
      const remaining = paise(row.amount) - Object.values(next).reduce((sum, v) => sum + paise(v), 0);
      next[invoice.invoiceNumber] = String(Math.max(0, Math.min(paise(invoice.outstanding), remaining)) / 100);
      return next;
    });
  }

  // Ticked invoices are listed first, in the order they stood when the popup opened.
  const [order, setOrder] = useState(null);
  useEffect(() => { if (invoices && picked && !order) setOrder([...invoices].sort((a, b) => (b.invoiceNumber in picked) - (a.invoiceNumber in picked))); }, [invoices, picked, order]);
  const shown = (order || []).filter(i => !filter || i.invoiceNumber.toLowerCase().includes(filter.trim().toLowerCase()));

  const picks = picked || {};
  const total = Object.values(picks).reduce((sum, v) => sum + paise(v), 0) / 100;
  const left = (paise(row.amount) - paise(total)) / 100;
  const over = (invoices || []).find(i => i.invoiceNumber in picks && paise(picks[i.invoiceNumber]) > paise(i.outstanding));
  const empty = Object.keys(picks).find(number => !(Number(picks[number]) > 0));
  const problem = left < 0 ? `The selected amounts are ₹${money(-left)} more than the receipt.`
    : over ? `${over.invoiceNumber} has only ₹${money(over.outstanding)} outstanding.`
      : empty ? `Enter an amount for ${empty}, or untick it.` : '';

  async function save(markPaid) {
    setSaving(true); setError(''); setStatus('');
    const items = Object.entries(picks).map(([invoiceNumber, amount]) => ({ invoiceNumber, amount: Number(amount) }));
    try {
      await onSave(items, method, markPaid);
      setSaved({ ...picks });
      setStatus(markPaid ? 'Saved and marked paid. You can mail the voucher now.' : items.length ? 'Selection saved. You can mail the voucher now.' : 'Selection cleared.');
    } catch (err) { setError(err?.message || 'Could not save.'); }
    finally { setSaving(false); }
  }

  const lines = useMemo(() => {
    if (!editable) return info?.lines || [];
    return (invoices || []).filter(i => picked && i.invoiceNumber in picked && Number(picked[i.invoiceNumber]) > 0)
      .map(i => ({ ...i, amount: Number(picked[i.invoiceNumber]), balance: Math.max(0, (paise(i.outstanding) - paise(picked[i.invoiceNumber])) / 100) }));
  }, [editable, info, invoices, picked]);

  const meta = { company: companyName, preparedBy: userName, message };
  const html = info && lines.length ? voucherHtml(info, lines, meta) : '';
  const subjectText = subject ?? (info ? `Receipt Voucher ${info.voucherNo} - Rs. ${money(info.amount)} received${companyName ? ` - ${companyName}` : ''}` : '');
  const unsaved = editable && picked !== null && !sameSelection(picked, saved);
  const blocked = !html ? 'Select invoices to prepare the voucher.' : unsaved ? 'Save the selection first, so the mail matches what is recorded.' : !to.length ? 'Add at least one "To" mail id.' : '';
  const client = settings.email_draft_client || 'outlook';
  const smtp = settings.email_provider === 'smtp';

  async function record() {
    const response = await apiFetch('/api/email', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: to.join(', '), cc: cc.join(', '), subject: subjectText, html, text: voucherText(info, lines, meta), customerId: info.customerId, automationType: 'EMAIL_SENT' }) });
    if (!response.ok) throw await responseError(response, 'Could not record the mail');
  }
  async function run(action, done) {
    setError(''); setStatus('');
    try { await action(); setStatus(done); } catch (err) { setError(err?.message || 'That did not work.'); }
  }
  function click(href, download) {
    const a = Object.assign(document.createElement('a'), { href, rel: 'noopener noreferrer' });
    if (download) a.download = download; else if (!href.startsWith('mailto:')) a.target = '_blank';
    document.body.appendChild(a); a.click(); a.remove();
  }
  const urlBody = () => { const text = voucherText(info, lines, meta); return text.length > URL_BODY_LIMIT ? `${text.slice(0, URL_BODY_LIMIT)}…` : text; };
  const query = pairs => pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  function openDraft() {
    const name = `${info.voucherNo}_${row.customerName}`.replace(/[^A-Za-z0-9 _.-]+/g, '_');
    if (client === 'outlook_web' || client === 'outlook_pwa') click(`https://outlook.office.com/mail/deeplink/compose?${query([['to', to.join(',')], ['cc', cc.join(',')], ['subject', subjectText], ['body', urlBody()]])}`);
    else if (client === 'gmail_web') click(`https://mail.google.com/mail/?view=cm&fs=1&${query([['to', to.join(',')], ['cc', cc.join(',')], ['su', subjectText], ['body', urlBody()]])}`);
    else {
      const eml = client === 'outlook';
      const blob = new Blob([eml ? emlDraft({ from: settings.email_from, to: to.join(', '), cc: cc.join(', '), subject: subjectText, html, text: voucherText(info, lines, meta) })
        : `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>${html}</body></html>`], { type: eml ? 'message/rfc822' : 'text/html' });
      const href = URL.createObjectURL(blob);
      click(href, `${name}.${eml ? 'eml' : 'html'}`);
      URL.revokeObjectURL(href);
    }
    return record();
  }
  const mailApp = () => { click(`mailto:${to.join(',')}?${query([['cc', cc.join(',')], ['subject', subjectText], ['body', urlBody()]])}`); return record(); };
  const copy = () => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([voucherText(info, lines, meta)], { type: 'text/plain' }) })]);
  const draftLabel = { outlook: 'Download Draft (.eml)', outlook_web: 'Open in Outlook Web', outlook_pwa: 'Open in Outlook PWA', gmail_web: 'Open in Gmail', other: 'Download Draft (.html)' }[client] || 'Download Draft';
  const dark = 'rounded-lg bg-[#00072D] px-3 py-2 text-[11px] font-bold text-white disabled:opacity-40';

  return <div className="recon-modal-backdrop">
    <div className="recon-voucher-modal" role="dialog" aria-modal="true" aria-label="Invoices and voucher mail">
      <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-3">
        <div><h2 className="recon-modal-title">{row.customerName}</h2>
          <p className="mt-0.5 text-[11px] text-slate-600">₹{money(row.amount)} · {row.utr || 'No UTR'} · {row.bank} · {dateLabel(row.receiptDate)}</p></div>
        <button type="button" onClick={onClose} aria-label="Close" className="px-2 text-xl leading-none text-slate-500">×</button>
      </header>
      <div className="recon-voucher-columns">
        <section className="recon-voucher-pane border-slate-200 lg:border-r" aria-label="Invoices">
          {editable ? <>
            <div className="flex gap-1" role="tablist" aria-label="Selection method">
              {Object.entries(METHOD_LABELS).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={method === key} disabled={saving} onClick={() => choose(key)}
                className={`rounded-full border px-3 py-1 text-[11px] font-semibold ${method === key ? 'border-[#1b4f99] bg-[#1b4f99] text-white' : 'border-slate-300 bg-white text-slate-600'}`}>{label}</button>)}
            </div>
            <p className="text-[10px] text-slate-500">{METHOD_HELP[method]}</p>
            {invoices === null && !error && <div className="forecast-empty">Loading invoices…</div>}
            {invoices?.length === 0 && <div className="forecast-empty">This customer has no open invoice.</div>}
            {invoices?.length > 8 && <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Find invoice number…" aria-label="Find invoice" className="recon-modal-input" />}
            {invoices?.length > 0 && <div className="recon-voucher-scroll rounded-lg border border-slate-200">
              <table className="recon-pick-table">
                <thead><tr><th className="w-8" /><th>Invoice</th><th>Due</th><th className="text-right">Outstanding</th><th className="text-right">Paid by this receipt</th></tr></thead>
                <tbody>{shown.map(invoice => {
                  const on = invoice.invoiceNumber in picks;
                  return <tr key={invoice.invoiceNumber} className={on ? 'is-picked' : ''}>
                    <td><input type="checkbox" aria-label={`Select invoice ${invoice.invoiceNumber}`} checked={on} disabled={saving} onChange={() => toggle(invoice)} /></td>
                    <td className="font-semibold">{invoice.invoiceNumber}</td><td>{dateLabel(invoice.dueDate)}</td><td className="text-right">{money(invoice.outstanding)}</td>
                    <td className="text-right">{on ? <input type="number" min="0" step="0.01" aria-label={`Amount for ${invoice.invoiceNumber}`} value={picks[invoice.invoiceNumber]} disabled={saving}
                      onChange={e => { setStatus(''); setPicked(current => ({ ...current, [invoice.invoiceNumber]: e.target.value })); }} className="w-32 rounded border border-slate-300 px-1.5 py-0.5 text-right" /> : '—'}</td>
                  </tr>;
                })}</tbody>
              </table>
            </div>}
            <div className="flex flex-wrap justify-between gap-2 text-[11px]" aria-live="polite">
              <span>{Object.keys(picks).length} selected · ₹{money(total)}</span>
              <span className={left < 0 ? 'font-bold text-red-600' : 'font-semibold'}>{left < 0 ? 'Over by' : 'Left from receipt'} ₹{money(Math.abs(left))}</span>
            </div>
            {problem && <div role="alert" className="forecast-inline-error">{problem}</div>}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={picked === null || saving || !!problem} onClick={() => save(false)} className="forecast-control font-bold disabled:opacity-40">{saving ? 'Saving…' : 'Save selection'}</button>
              <button type="button" disabled={picked === null || saving || !!problem || !Object.keys(picks).length} onClick={() => save(true)} className={dark}>Save &amp; mark paid</button>
            </div>
          </> : <>
            <p className="text-[10px] text-slate-500">Invoices saved for this receipt. It can no longer be changed here.</p>
            <div className="recon-voucher-scroll rounded-lg border border-slate-200"><table className="recon-pick-table">
              <thead><tr><th>Invoice</th><th>Due</th><th className="text-right">Paid by this receipt</th></tr></thead>
              <tbody>{lines.map(l => <tr key={l.invoiceNumber}><td className="font-semibold">{l.invoiceNumber}</td><td>{dateLabel(l.dueDate)}</td><td className="text-right">{money(l.amount)}</td></tr>)}</tbody>
            </table></div>
          </>}
        </section>

        <section className="recon-voucher-pane bg-[#fafaf7]" aria-label="Voucher mail">
          <div className="grid gap-2 sm:grid-cols-2">
            <EmailChipField label="To" chips={to} input={toInput} setInput={setToInput} onAdd={mail => setTo(list => [...list, mail])} onRemove={mail => setTo(list => list.filter(x => x !== mail))} />
            <EmailChipField label="CC" chips={cc} input={ccInput} setInput={setCcInput} onAdd={mail => setCc(list => [...list, mail])} onRemove={mail => setCc(list => list.filter(x => x !== mail))} />
          </div>
          <label className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Subject
            <input value={subjectText} onChange={e => setSubject(e.target.value)} className="recon-modal-input mt-1 normal-case tracking-normal" /></label>
          <label className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Message
            <textarea value={message} onChange={e => setMessage(e.target.value)} rows={3} className="recon-modal-input mt-1 normal-case tracking-normal" /></label>
          <div className="recon-voucher-scroll rounded-lg border border-slate-200 bg-white p-3" data-testid="voucher-preview">
            {html ? <div dangerouslySetInnerHTML={{ __html: voucherHtml(info, lines, { ...meta, message: '' }) }} />
              : <div className="forecast-empty">{info ? 'Select invoices to prepare the voucher.' : 'Preparing the voucher…'}</div>}
          </div>
          {blocked && info && <p className="text-[10px] font-semibold text-amber-700">{blocked}</p>}
          <div className="flex flex-wrap gap-2">
            {smtp ? <button type="button" disabled={!!blocked} onClick={() => run(record, 'Voucher mailed.')} className={dark}>Send mail now</button>
              : <><button type="button" disabled={!!blocked} onClick={() => run(openDraft, 'Draft prepared and noted in the customer’s activity.')} className={dark}>{draftLabel}</button>
                <button type="button" disabled={!!blocked} onClick={() => run(mailApp, 'Opened in your mail app and noted in the customer’s activity.')} className="forecast-control disabled:opacity-40">Mail App (plain text)</button></>}
            <button type="button" disabled={!html || unsaved} onClick={() => run(copy, 'Voucher copied.')} className="forecast-control disabled:opacity-40">Copy voucher</button>
          </div>
        </section>
      </div>
      {(error || status) && <footer className="border-t border-slate-200 px-5 py-2 text-[11px] font-semibold" aria-live="polite">
        {error ? <span role="alert" className="text-red-700">{error}</span> : <span role="status" className="text-blue-800">✓ {status}</span>}</footer>}
    </div>
  </div>;
}
