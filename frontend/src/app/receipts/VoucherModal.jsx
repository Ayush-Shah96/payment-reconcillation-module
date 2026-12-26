'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/shared/apiFetch';
import { METHOD_LABELS, dateLabel, money, responseError } from '@/lib/shared/format';

const paise = value => Math.round((Number(value) || 0) * 100);
const asPicks = list => Object.fromEntries((list || []).filter(i => i.amount != null).map(i => [i.invoiceNumber, String(i.amount)]));
async function getJson(path) {
  const response = await apiFetch(path, { cache: 'no-store' });
  if (!response.ok) throw await responseError(response, 'Could not load invoices');
  return response.json();
}

/** Invoice mapping for one bank credit (a UTR or a cheque).
 *  Opened without a method (or with AUTO) it picks Best Case or FIFO itself - whichever pays off more invoices - and ticks the
 *  invoices; when it cannot decide it opens on Manual with nothing ticked. Nothing is saved until the person presses Save. */
// Ticked invoices first, each group keeping its own order. Done when a list is filled, not on every tick, so rows do not jump.
const tickedFirst = (list, picks) => [...list].sort((a, b) => (b.invoiceNumber in picks) - (a.invoiceNumber in picks));

export default function VoucherModal({ row, method: initialMethod, onClose, onSave, onOnAccount }) {
  const editable = !!row.canEdit;
  const startAuto = !initialMethod || initialMethod === 'AUTO';
  const [method, setMethod] = useState(startAuto ? 'MANUAL' : initialMethod);
  const [allOnAccount, setAllOnAccount] = useState(false);      // the ON ACC tab: the whole payment, no invoices
  const first = startAuto ? 'AUTO' : initialMethod;       // the way the list is first filled: AUTO, BEST, FIFO or MANUAL (what is saved)
  const [invoices, setInvoices] = useState(null);
  const [picked, setPicked] = useState(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [autoNote, setAutoNote] = useState(null);     // { decided, basis } of the automatic choice
  const [notes, setNotes] = useState({});             // invoice number -> note for Accounts
  const [onAccount, setOnAccount] = useState(row.onAccount || '');          // '' or GUJ / MUM / MAH
  const [onAccountNote, setOnAccountNote] = useState(row.onAccountNote || '');
  const [labels, setLabels] = useState(['GUJ', 'MUM', 'MAH']);
  const [lastLabel, setLastLabel] = useState('');

  useEffect(() => {
    const esc = event => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);

  useEffect(() => {
    let alive = true;
    getJson(`/api/reconciliation/sales/receipts/${row.id}/proposal?method=${first}`)
      .then(result => {
        if (!alive) return;
        setInvoices(tickedFirst(result.invoices || [], asPicks(result.invoices)));
        setPicked(asPicks(result.invoices));
                setNotes(Object.fromEntries((result.invoices || []).filter(i => i.note).map(i => [i.invoiceNumber, i.note])));
        // An advance (nothing on the bills) is offered as ON ACC, with the branch this customer used last; the salesman confirms it.
        const advance = !result.onAccount && !(result.invoices || []).some(i => i.amount != null) && row.kind === 'ADVANCE';
        setOnAccount(result.onAccount || (advance ? result.onAccountSuggested || '?' : ''));
        setAllOnAccount(advance || (!!result.onAccount && !(result.invoices || []).some(i => i.amount != null)));
        setOnAccountNote(result.onAccountNote || '');
        if (result.onAccountLabels) setLabels(result.onAccountLabels);
        setLastLabel(result.onAccountSuggested || '');
        if (startAuto) {
          setMethod(result.method || 'MANUAL');
          setAutoNote({ decided: !!result.decided, basis: result.basis || '', saved: !!result.saved, engine: result.engine, utr: result.utr || null });
        }
      })
      .catch(err => { if (alive) setError(err?.message || 'Could not load the customer invoices.'); });
    return () => { alive = false; };
  }, [row.id, startAuto, first]);

  const picks = picked || {};
  const totalPaise = Object.values(picks).reduce((sum, value) => sum + paise(value), 0);
  const total = totalPaise / 100;
  const left = (paise(row.amount) - totalPaise) / 100;
  const over = (invoices || []).find(invoice => invoice.invoiceNumber in picks && paise(picks[invoice.invoiceNumber]) > paise(invoice.outstanding));
  const invalid = Object.keys(picks).find(number => !(Number(picks[number]) > 0));
  const problem = left < 0 ? `Mapped amount is ₹${money(-left)} more than this UTR.`
    : over ? `${over.invoiceNumber} has only ₹${money(over.outstanding)} outstanding.`
      : invalid ? `Enter a valid amount for ${invalid}.` : '';
  // A balance of more than a rupee needs either more invoices or ON ACC (with its branch) before the payment can be marked paid.
  const branch = onAccount === '?' ? '' : onAccount;
  const needsBranch = onAccount === '?';
  const needsOnAccount = (!onAccount && left > 1) || needsBranch;
  const nothingChosen = !Object.keys(picks).length && !onAccount;
  const shown = useMemo(() => (invoices || []).filter(invoice => !filter || invoice.invoiceNumber.toLowerCase().includes(filter.trim().toLowerCase())), [invoices, filter]);

  async function applySuggestion(which = method) {
    if (which === 'MANUAL') return;
    setSuggesting(true); setError(''); setStatus('');
    try {
      const result = await getJson(`/api/reconciliation/sales/receipts/${row.id}/proposal?method=${which}`);
      setInvoices(tickedFirst(result.invoices || [], asPicks(result.invoices)));
      setPicked(asPicks(result.invoices));
      setAutoNote({ decided: !!result.decided, basis: result.basis || '' });
      if (!Object.keys(asPicks(result.invoices)).length) setStatus('No open invoice on or before this payment date. Treat it as an advance (ON ACC).');
    } catch (err) { setError(err?.message || 'Could not suggest invoices.'); }
    finally { setSuggesting(false); }
  }

  function choose(next) {
    setStatus(''); setError(''); setAutoNote(null);
    if (next === 'ONACC') { setAllOnAccount(true); setMethod('MANUAL'); setPicked({}); setOnAccount(current => current || lastLabel || '?'); return; }
    if (allOnAccount) { setAllOnAccount(false); setOnAccount(''); }
    setMethod(next);
    if (next === 'MANUAL') setInvoices(current => current && tickedFirst(current, picked || {}));
    if (next !== 'MANUAL') applySuggestion(next);      // Best Case and FIFO fill the list at once; Manual keeps what is ticked
  }

  function toggle(invoice) {
    setStatus(''); setAllOnAccount(false);
    setPicked(current => {
      const next = { ...(current || {}) };
      if (invoice.invoiceNumber in next) { delete next[invoice.invoiceNumber]; return next; }
      const remaining = paise(row.amount) - Object.values(next).reduce((sum, value) => sum + paise(value), 0);
      next[invoice.invoiceNumber] = String(Math.max(0, Math.min(paise(invoice.outstanding), remaining)) / 100);
      return next;
    });
  }

  // Saving does not mark the payment paid: the row turns blue and the salesman's tick sends it to Collected.
  async function save() {
    setSaving(true); setError(''); setStatus('');
    const items = Object.entries(picks).map(([invoiceNumber, amount]) => ({ invoiceNumber, amount: Number(amount), note: (notes[invoiceNumber] || '').trim() }));
    try {
      await onSave(items, method, false, { onAccount: branch || null, onAccountNote: onAccountNote.trim() });
      onClose();
    } catch (err) { setError(err?.message || 'Could not save.'); setSaving(false); }
  }
  const hadSaved = !!((row.allocations || []).length || row.onAccount);
  const clearing = nothingChosen && hadSaved;

  const dark = 'rounded-lg bg-[#1b4f99] px-5 py-2.5 text-[12px] font-bold text-white disabled:opacity-40';
  const plain = 'rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-[12px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40';
  const stat = (label, value, tone = 'text-slate-900') => <div className="min-w-[120px] flex-1 rounded-xl bg-slate-50 px-3 py-2"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</div><div className={`text-[15px] font-extrabold ${tone}`}>{value}</div></div>;
  const late = invoice => invoice.dueDate && row.receiptDate && invoice.dueDate < String(row.receiptDate).slice(0, 10);
  const th = 'sticky top-0 z-10 whitespace-nowrap border-b border-slate-200 bg-slate-100 px-2.5 py-2 text-[10px] font-bold uppercase tracking-wide text-slate-500';
  const td = 'border-b border-slate-100 px-2.5 py-2 whitespace-nowrap';
  const rightOnAccount = Math.max(0, left);
  const count = Object.keys(picks).length;
  const locked = (row.allocations || []).map(a => ({ ...((row.invoices || []).find(i => i.invoiceNumber === a.invoiceNumber) || {}), ...a }));
  const HEAD = [['Invoice', 'text-left'], ['Invoice date', 'text-left'], ['Due date', 'text-left'], ['Invoice amt', 'text-right'], ['OS amt', 'text-right']];
  const cells = invoice => <><td className={td}>{dateLabel(invoice.invoiceDate)}</td><td className={`${td} ${late(invoice) ? 'font-semibold text-rose-600' : ''}`}>{dateLabel(invoice.dueDate)}</td>
    <td className={`${td} text-right`}>{invoice.invoiceAmount ? `₹${money(invoice.invoiceAmount)}` : '—'}</td><td className={`${td} text-right font-semibold`}>{invoice.outstanding != null ? `₹${money(invoice.outstanding)}` : '—'}</td></>;
  return <div className="recon-modal-backdrop">
    <div className="flex max-h-[94vh] w-[min(1040px,96vw)] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl" role="dialog" aria-modal="true" aria-label="Map UTR to customer invoices">
      <header className="flex items-start justify-between gap-3 px-5 pb-2 pt-4">
        <div>
          <h2 className="text-[16px] font-extrabold text-slate-900">{row.customerName || 'Customer invoices'}</h2>
          <p className="mt-0.5 text-[11px] text-slate-500">{row.utr ? `UTR ${row.utr}` : row.isCheque ? `Cheque${row.chequeNo ? ` ${row.chequeNo}` : ''}` : 'No UTR'} · {row.bank || 'Bank'} · {dateLabel(row.receiptDate)}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg px-2 text-2xl leading-none text-slate-400 hover:bg-slate-100">×</button>
      </header>
      {editable ? <>
        <div className="flex flex-wrap gap-2 px-5" aria-live="polite">
          {stat('Payment', `₹${money(row.amount)}`)}
          {stat(`${count} invoice${count === 1 ? '' : 's'}`, `₹${money(total)}`)}
          {onAccount ? stat(`ON ACC ${branch}`, `₹${money(rightOnAccount)}`, 'text-emerald-700') : stat(left < 0 ? 'Over by' : 'Left to allocate', `₹${money(Math.abs(left))}`, left < 0 ? 'text-rose-600' : left > 1 ? 'text-amber-600' : 'text-emerald-700')}
        </div>
        <div className="flex flex-wrap items-center gap-3 px-5 py-3">
          <div className="inline-flex rounded-lg bg-slate-100 p-1" role="tablist" aria-label="Invoice matching method">
            {[...Object.entries(METHOD_LABELS), ['ONACC', 'ON ACC']].map(([key, label]) => { const on = (allOnAccount ? 'ONACC' : method) === key;
              return <button key={key} type="button" role="tab" aria-selected={on} disabled={saving || suggesting} onClick={() => choose(key)}
                className={`rounded-md px-3 py-1.5 text-[11.5px] font-bold ${on ? 'bg-white text-[#1b4f99] shadow-sm' : 'text-slate-500'}`}>{label}</button>; })}
          </div>
          <span className="flex-1 text-[11px] text-slate-500">{allOnAccount ? 'The whole payment goes ON ACC. Choose the branch below.' : method === 'BEST' ? 'Bills this payment points to, then oldest due.' : method === 'FIFO' ? 'Oldest due bills first.' : 'Click a row to add or remove it.'}</span>
          {!allOnAccount && invoices?.length > 8 && <input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Find invoice…" aria-label="Find invoice" className="rounded-lg border border-slate-200 px-3 py-1.5 text-[12px]" />}
        </div>
        {!allOnAccount && autoNote?.basis && <p data-testid="auto-basis" className={`mx-5 mb-2 rounded-lg px-3 py-1.5 text-[11px] font-semibold ${autoNote.decided ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}>{autoNote.basis}</p>}
        {allOnAccount ? <div className="px-5 pb-4">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
            <p className="text-[13px] font-bold text-emerald-900">The entire amount of ₹{money(row.amount)} will be kept ON ACC.</p>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
              <select aria-label="ON ACC branch" value={onAccount} disabled={saving} onChange={event => setOnAccount(event.target.value)} className="rounded-md border border-slate-300 bg-white px-3 py-2 font-semibold">
                {needsBranch && <option value="?">Choose branch…</option>}
                {labels.map(label => <option key={label} value={label}>ON ACC {label}</option>)}
              </select>
              <input type="text" maxLength={300} aria-label="Note for the ON ACC amount" placeholder="Note for Accounts (optional)" value={onAccountNote} disabled={saving}
                onChange={event => setOnAccountNote(event.target.value)} className="min-w-[240px] flex-1 rounded-md border border-slate-300 bg-white px-3 py-2" />
            </div>
          </div>
        </div> : <div className="min-h-[120px] flex-1 overflow-auto px-5">
          {invoices === null && !error && <div className="forecast-empty">Loading customer invoices…</div>}
          {invoices?.length === 0 && <div className="forecast-empty">No open invoices. This is an advance: choose the ON ACC branch below.</div>}
          {invoices?.length > 0 && <table className="w-full border-separate border-spacing-0 text-[12px]">
            <thead><tr><th className={`${th} w-8`} />{HEAD.map(([h, align]) => <th key={h} className={`${th} ${align}`}>{h}</th>)}<th className={`${th} text-right`}>Allocate</th><th className={th}>Note</th></tr></thead>
            <tbody>{shown.map(invoice => {
              const number = invoice.invoiceNumber, on = number in picks, noted = number in notes;
              return <tr key={number} className={`cursor-pointer ${on ? 'bg-blue-50/70' : 'hover:bg-slate-50'}`} onClick={event => { if (!saving && !event.target.closest('input,button')) toggle(invoice); }}>
                <td className={td}><input type="checkbox" className="h-4 w-4" aria-label={`Select invoice ${number}`} checked={on} disabled={saving} onChange={() => toggle(invoice)} /></td>
                <td className={`${td} font-bold`}>{number}{on && invoice.basis && <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[9px] font-bold ${invoice.basis === 'MATCH' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}`}>{invoice.basis === 'MATCH' ? 'Matched' : 'Oldest first'}</span>}</td>
                {cells(invoice)}
                <td className={`${td} text-right`}>{on ? <input type="number" min="0" step="0.01" aria-label={`Amount for ${number}`} value={picks[number]} disabled={saving}
                  onChange={event => { setStatus(''); setPicked(current => ({ ...current, [number]: event.target.value })); }} className="w-28 rounded-md border border-slate-300 bg-white px-2 py-1 text-right font-semibold" /> : <span className="text-slate-300">—</span>}</td>
                <td className={td}>{on && (noted ? <input type="text" autoFocus={!notes[number]} maxLength={300} aria-label={`Note for ${number}`} placeholder="Note for Accounts" value={notes[number]} disabled={saving}
                  onChange={event => { setStatus(''); setNotes(current => ({ ...current, [number]: event.target.value })); }} className="w-40 rounded-md border border-slate-300 bg-white px-2 py-1" />
                  : <button type="button" onClick={() => setNotes(current => ({ ...current, [number]: '' }))} className="text-[11px] font-bold text-[#1b4f99]">+ Note</button>)}</td>
              </tr>;
            })}</tbody>
          </table>}
        </div>}
        <div className="border-t border-slate-200 px-5 py-3">
          {!allOnAccount && (!!onAccount || left > 1 || invoices?.length === 0) && <div className={`mb-2 flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-[12px] ${needsOnAccount ? 'bg-amber-50' : 'bg-emerald-50'}`}>
            <label className="flex items-center gap-2 font-bold"><input type="checkbox" className="h-4 w-4" checked={!!onAccount} disabled={saving} onChange={event => { setStatus(''); setOnAccount(event.target.checked ? lastLabel || '?' : ''); }} />
              {count ? `Put the balance ₹${money(rightOnAccount)} ON ACC` : 'ON ACC (no invoice)'}</label>
            {!!onAccount && <>
              <select aria-label="ON ACC branch" value={onAccount} disabled={saving} onChange={event => { setStatus(''); setOnAccount(event.target.value); }} className="rounded-md border border-slate-300 bg-white px-2 py-1">
                {needsBranch && <option value="?">Choose branch…</option>}
                {labels.map(label => <option key={label} value={label}>ON ACC {label}</option>)}
              </select>
              <input type="text" maxLength={300} aria-label="Note for the ON ACC amount" placeholder="Note for Accounts (optional)" value={onAccountNote} disabled={saving}
                onChange={event => { setStatus(''); setOnAccountNote(event.target.value); }} className="min-w-[200px] flex-1 rounded-md border border-slate-300 bg-white px-2 py-1" />
            </>}
          </div>}
          {problem && <div role="alert" className="forecast-inline-error mb-2">{problem}</div>}
          {error && <div role="alert" className="forecast-inline-error mb-2">{error}</div>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="max-w-md text-[11px] text-slate-500">{status || (needsBranch ? 'Choose the ON ACC branch to continue.' : needsOnAccount && !nothingChosen ? 'Allocate the balance, or put it ON ACC.' : 'The row turns blue. Click ✓ on it to move it to Collected.')}</p>
            <div className="flex gap-2">
              <button type="button" onClick={onClose} className={plain}>Close</button>
              <button type="button" disabled={invoices === null || saving || suggesting || !!problem || needsBranch || (nothingChosen && !hadSaved) || (!clearing && needsOnAccount)} onClick={save} className={dark}>{saving ? 'Saving…' : clearing ? 'Clear selection' : 'Approve & mark paid'}</button>
            </div>
          </div>
        </div>
      </> : <>
        <p className="px-5 text-[11px] text-slate-500">Payment ₹{money(row.amount)} · saved mapping (locked).</p>
        <div className="min-h-[120px] flex-1 overflow-auto px-5 py-3">
          <table className="w-full border-separate border-spacing-0 text-[12px]">
            <thead><tr>{HEAD.map(([h, align]) => <th key={h} className={`${th} ${align}`}>{h}</th>)}<th className={`${th} text-right`}>Mapped</th><th className={th}>Note</th></tr></thead>
            <tbody>{locked.map(a => <tr key={a.invoiceNumber}><td className={`${td} font-bold`}>{a.invoiceNumber}</td>{cells(a)}<td className={`${td} text-right`}>₹{money(a.amount)}</td><td className={td}>{a.note || '—'}</td></tr>)}
              {row.onAccount && <tr><td className={`${td} font-bold`} colSpan={5}>ON ACC {row.onAccount}</td><td className={`${td} text-right`}>₹{money(row.amount - (row.allocations || []).reduce((s, a) => s + Number(a.amount), 0))}</td><td className={td}>{row.onAccountNote || '—'}</td></tr>}</tbody>
          </table>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3"><button type="button" onClick={onClose} className={plain}>Close</button>
          {row.canOnAccount && onOnAccount && <button type="button" onClick={onOnAccount} className={dark}>Mark ON ACC</button>}</div>
      </>}
    </div>
  </div>;
}
