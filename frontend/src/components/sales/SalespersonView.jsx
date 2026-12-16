'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { salesApi } from './api';
import EntryEditor, { emptyLine } from './EntryEditor';
import EmailOffer from './EmailOffer';
import MyBoard from './MyBoard';
import MyFormats from './MyFormats';
import { mergeFormats, COLUMN_LABELS } from './defaultFormats';
import { Modal, TemplateDialog, DetailsDialog, InstructionsDialog, ReviewDialog, btnGhost } from './Dialogs';
import { shortName, daysAgoText, shortDate } from './util';

const FILTERS = [
  ['all', 'All'], ['overdue', 'Overdue'], ['no15', 'No offer 15+ days'], ['no30', 'No offer 30+ days'], ['product', 'Search by product'],
];

/* Oldest last offer first; never offered at the very top. Ignored customers are never flagged. */
function sortForVisit(list) {
  return [...list].sort((a, b) => {
    // Order uses the last offer before today, so a ticked customer stays where it is.
    const da = a.days_prev == null ? Infinity : a.days_prev;
    const db = b.days_prev == null ? Infinity : b.days_prev;
    if (da !== db) return db - da;
    return a.name.localeCompare(b.name);
  });
}

export default function SalespersonView({ data, reload, onError, notify }) {
  const rules = data.rules;
  const todayOffers = data.offers_today || [];
  const offerOf = useMemo(() => Object.fromEntries(todayOffers.map((o) => [o.customer_id, o])), [todayOffers]);

  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [productQ, setProductQ] = useState('');
  const [editing, setEditing] = useState(null);           // customer id with the sold editor open
  const [drafts, setDrafts] = useState(() => data.draft || {});
  const [busyId, setBusyId] = useState('');
  const [mailFor, setMailFor] = useState(null);
  const [detailsFor, setDetailsFor] = useState(null);
  const [showTemplate, setShowTemplate] = useState(false);
  const [showMyFormats, setShowMyFormats] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [withdrawFor, setWithdrawFor] = useState(null);
  const [showMeeting, setShowMeeting] = useState(false);
  const formats = useMemo(() => mergeFormats(data.format_rows || []), [data.format_rows]);
  const [showTarget, setShowTarget] = useState(true); // opens on arrival, like the instructions did
  const undoStack = useRef([]);
  const [showIntro, setShowIntro] = useState(false);
  const searchRef = useRef(null);
  const draftTimer = useRef(null);
  const undoRef = useRef(null);

  // Unsaved sold editors survive a reload: the server keeps them as a draft.
  useEffect(() => {
    clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => {
      salesApi('/draft', { method: 'PUT', body: { data: drafts } }).catch(() => {});
    }, 800);
    return () => clearTimeout(draftTimer.current);
  }, [drafts]);

  // Restored draft: open the first unsaved editor.
  useEffect(() => {
    const first = Object.keys(data.draft || {})[0];
    if (first && !editing) setEditing(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function onKey(e) {
      const tag = (e.target.tagName || '').toLowerCase();
      const typing = ['input', 'textarea', 'select'].includes(tag) || e.target.isContentEditable;
      if (!typing && e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      if (!typing && (e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); undoRef.current?.(); }
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S') && !mailFor && !detailsFor) {
        e.preventDefault(); setShowReview(true);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mailFor, detailsFor]);

  const customers = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = data.customers.filter((c) => !q || c.name.toLowerCase().includes(q) || (c.owner || '').toLowerCase().includes(q));
    if (filter === 'overdue') list = list.filter((c) => c.overdue_offer && !c.offered_today);
    if (filter === 'no15') list = list.filter((c) => !c.is_ignored && (c.days_offer === null || c.days_offer >= 15));
    if (filter === 'no30') list = list.filter((c) => !c.is_ignored && (c.days_offer === null || c.days_offer >= 30));
    if (filter === 'product' && productQ.trim()) {
      const p = productQ.trim().toLowerCase();
      list = list.filter((c) => (c.bought || []).some((x) => x.toLowerCase().includes(p)));
    }
    return sortForVisit(list);
  }, [data.customers, search, filter, productQ]);

  const offeredCount = data.customers.filter((c) => c.offered_today).length;
  const confirmed = !!data.day_confirmed;
  const soldCount = todayOffers.filter((o) => o.sold).length;
  const todayValue = todayOffers.reduce((t, o) => t + (o.value_crore || 0), 0);
  const overdueCount = data.customers.filter((c) => c.overdue_offer && !c.offered_today).length;

  async function saveEntry(c, lines, offered = true) {
    setBusyId(c.id);
    try {
      const before = offerOf[c.id];
      undoStack.current.push({ cid: c.id, name: c.name, was: !!before, lines: before?.lines || [] });
      await salesApi('/entries', { method: 'POST', body: {
        customer_id: c.id, offered, lines: lines.map(cleanLine), note: '',
      } });
      setDrafts((d) => { const { [c.id]: _gone, ...rest } = d; return rest; });
      setEditing(null);
      await reload();
    } catch (e) { onError(e.message); } finally { setBusyId(''); }
  }

  async function toggleOffered(c, on) {
    const entry = offerOf[c.id];
    if (!on && entry?.sold) {
      if (!window.confirm(`Remove the offer and the sold lines for ${shortName(c.name)} today?`)) return;
    }
    setBusyId(c.id);
    try {
      undoStack.current.push({ cid: c.id, name: c.name, was: !!entry, lines: entry?.lines || [] });
      await salesApi('/entries', { method: 'POST', body: { customer_id: c.id, offered: on, lines: on && entry?.sold ? entry.lines : [] } });
      await reload();
    } catch (e) { undoStack.current.pop(); onError(e.message); } finally { setBusyId(''); }
  }

  async function undo() {
    const last = undoStack.current.pop();
    if (!last) { notify('Nothing to undo.'); return; }
    setBusyId(last.cid);
    try {
      await salesApi('/entries', { method: 'POST', body: { customer_id: last.cid, offered: last.was, lines: last.lines.map(cleanLine) } });
      notify(`Undone: ${shortName(last.name)}`);
      await reload();
    } catch (e) { onError(e.message); } finally { setBusyId(''); }
  }
  undoRef.current = undo;

  async function setDeal(c, deal_type) {
    try { await salesApi(`/customers/${c.id}/deal-type`, { method: 'POST', body: { deal_type } }); await reload(); } catch (e) { onError(e.message); }
  }

  function openSold(c) {
    const entry = offerOf[c.id];
    const lines = drafts[c.id]?.lines || (entry?.sold ? entry.lines.map(toEditable) : [emptyLine()]);
    setDrafts((d) => ({ ...d, [c.id]: { lines } }));
    setEditing(c.id);
  }

  function cancelEditor(c) {
    setDrafts((d) => { const { [c.id]: _gone, ...rest } = d; return rest; });
    setEditing(null);
  }

  async function logMeeting(c) {
    setBusyId(c.id);
    try {
      await salesApi('/meetings', { method: 'POST', body: { customer_id: c.id } });
      notify(`Meeting saved: ${shortName(c.name)}`);
      await reload();
    } catch (e) { onError(e.message); } finally { setBusyId(''); }
  }

  async function dismissIntro(permanent) {
    setShowIntro(false);
    if (permanent) { try { await salesApi('/prefs', { method: 'PUT', body: { hide_intro: true } }); } catch { /* keep going */ } }
  }

  function jumpTo(cid) {
    document.getElementById(`cust-${cid}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const mailCustomer = mailFor ? data.customers.find((c) => c.id === mailFor) : null;
  const withdrawCustomer = withdrawFor ? data.customers.find((c) => c.id === withdrawFor) : null;
  const detailsCustomer = detailsFor ? data.customers.find((c) => c.id === detailsFor) : null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#e4e9f1] bg-white p-4">
          <div>
            {confirmed && <div className="text-sm text-[#1f8a5b]">✓ Today's entry is saved</div>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="rounded-[10px] bg-[#315bd6] px-3 py-2 text-sm font-semibold text-white hover:bg-[#2748ad]" onClick={() => setShowTarget(true)}>My Leaderboard</button>
            <button className={btnGhost} onClick={() => setShowIntro(true)}>Instructions</button>
            <button className={btnGhost} onClick={() => setShowTemplate(true)}>Offer template</button>
            <button className={btnGhost} onClick={() => setShowMyFormats(true)}>My formats</button>
            <button className="rounded-[10px] bg-[#1f8a5b] px-3 py-2 text-sm font-semibold text-white hover:bg-[#187049]" onClick={() => setShowReview(true)}>Review the Day</button>
            <button className={btnGhost} onClick={() => setShowMeeting(true)}>+ Add meeting</button>
            <button className={btnGhost} onClick={() => undo()} title="Ctrl + Z">↶ Undo</button>
            <button className={btnGhost} disabled title="Coming soon">Edit past data (coming soon)</button>
          </div>
        </div>

        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <input ref={searchRef} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customers (press /)" aria-label="Search customers"
            className="min-w-0 flex-1 rounded-[10px] border border-[#e4e9f1] bg-white px-3 py-2 text-sm" />
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter">
            {FILTERS.map(([k, l]) => (
              <button key={k} onClick={() => setFilter(k)} className={`rounded-full px-3 py-1.5 text-xs ${filter === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>{l}</button>
            ))}
          </div>
          {filter === 'product' && (
            <>
              <input list="sales-product-list" value={productQ} onChange={(e) => setProductQ(e.target.value)} placeholder="Product name or code" aria-label="Product" className="rounded-[10px] border border-[#e4e9f1] px-3 py-2 text-sm" />
              <datalist id="sales-product-list">{data.products.map((p) => <option key={p.name} value={p.name}>{p.code}</option>)}</datalist>
            </>
          )}
        </div>

        <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] tracking-wide text-[#77839a]">
              <tr>
                <th className="px-3 py-2 !text-left">Customer</th>
                <th className="px-3 py-2 text-right">Last offer (days ago)</th>
                <th className="px-3 py-2 text-center">Email</th>
                <th className="px-3 py-2 text-center">Offered</th>
                <th className="px-3 py-2 text-center">Sold</th>
                <th className="px-3 py-2 text-center">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0f2f6]">
              {customers.map((c) => {
                const entry = offerOf[c.id];
                const isRed = c.overdue_offer && !c.offered_today;
                const busy = busyId === c.id;
                return (
                  <CustomerRow key={c.id} c={c} entry={entry} isRed={isRed} busy={busy}
                    editing={editing === c.id} draftLines={drafts[c.id]?.lines}
                    onOffered={(on) => toggleOffered(c, on)}
                    onSold={() => openSold(c)}
                    onEmail={() => setMailFor(c.id)}
                    onDetails={() => setDetailsFor(c.id)}
                    onWithdraw={() => setWithdrawFor(c.id)}
                    onDeal={(k) => setDeal(c, k)} formats={formats}
                    onEditorChange={(lines) => setDrafts((d) => ({ ...d, [c.id]: { lines } }))}
                    onSave={(lines) => saveEntry(c, lines)}
                    onCancel={() => cancelEditor(c)}
                    products={data.products}
                    savingEditor={busyId === c.id} />
                );
              })}
              {!customers.length && <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-[#77839a]">No customers match.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[#77839a]">Rows in light red have no offer within the limit ({rules.offer_days} days; stars {rules.offer_days_star} days). Offering today clears the red. Ctrl + Z undoes the last tick.</p>

        </div>
        <aside className="rounded-[14px] border border-[#e4e9f1] bg-white p-4 lg:sticky lg:top-4" aria-label="Offered today">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#1b2943]">Offered today</h3>
            <span className="rounded-full bg-[#315bd6] px-2 py-0.5 text-xs font-bold text-white">{todayOffers.length}</span>
          </div>
          {todayOffers.length ? (
            <ol className="max-h-[70vh] list-inside list-decimal space-y-1 overflow-auto text-sm text-[#1b2943]">
              {todayOffers.map((o) => (
                <li key={o.id}><button className="text-left hover:underline" onClick={() => jumpTo(o.customer_id)}>{o.customer}</button>
                  {o.sold && <span className="ml-1 rounded bg-[#e3f5ec] px-1 text-[10px] font-semibold text-[#1f8a5b]">SOLD</span>}</li>
              ))}
            </ol>
          ) : <p className="text-sm text-[#77839a]">No offers yet today.</p>}
        </aside>
        </div>


      {showIntro && <InstructionsDialog onClose={() => dismissIntro(false)} onPermanent={() => dismissIntro(true)} />}
      {showMyFormats && <MyFormats formats={formats} onClose={() => setShowMyFormats(false)} onError={onError} notify={notify} reload={reload} />}
      {showTemplate && <TemplateDialog template={data.template} onClose={() => setShowTemplate(false)} onError={onError}
        onSaved={() => { setShowTemplate(false); notify('Template saved.'); reload(); }} />}
      {showReview && <ReviewDialog offers={todayOffers} onClose={() => setShowReview(false)} onError={onError}
        onConfirmed={() => { setShowReview(false); notify('Today is saved. Thank you.'); reload(); }} />}
      {mailCustomer && (
        <EmailOffer customer={mailCustomer} offer={offerOf[mailCustomer.id]} tpl={data.template} user={data.me} products={data.products} formats={formats} columns={COLUMN_LABELS}
          onClose={() => setMailFor(null)} onError={onError}
          onCustomerChanged={() => reload()}
          onMarked={() => { setMailFor(null); notify(`Offered: ${shortName(mailCustomer.name)}`); reload(); }} />
      )}
      {showTarget && <MyBoard data={data} offeredCount={offeredCount} soldCount={soldCount} todayValue={todayValue} onClose={() => setShowTarget(false)} />}
      {withdrawCustomer && (
        <EmailOffer withdraw customer={withdrawCustomer} offer={offerOf[withdrawCustomer.id]} tpl={data.template} user={data.me} products={data.products} formats={formats} columns={COLUMN_LABELS}
          onClose={() => setWithdrawFor(null)} onError={onError} onCustomerChanged={() => reload()}
          onMarked={() => { setWithdrawFor(null); notify(`Offer withdrawn: ${shortName(withdrawCustomer.name)}`); reload(); }} />
      )}
      {showMeeting && <MeetingDialog customers={data.customers} onClose={() => setShowMeeting(false)}
        onPick={async (c) => { setShowMeeting(false); await logMeeting(c); }} />}
      {detailsCustomer && (
        <DetailsDialog customer={detailsCustomer} onClose={() => setDetailsFor(null)} onError={onError}
          onSaved={() => { setDetailsFor(null); notify('Saved to customer.'); reload(); }} />
      )}
    </div>
  );
}

function toEditable(l) {
  return { product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || '', pay: l.pay || '', freight: l.freight || '', notes: l.notes || '' };
}

function cleanLine(l) {
  return { product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || '', pay: l.pay || '', freight: l.freight || '', notes: l.notes || '' };
}

function CustomerRow({ c, entry, isRed, busy, editing, draftLines, onOffered, onSold, onEmail, onDetails, onWithdraw, onDeal, formats, onEditorChange, onSave, onCancel, products, savingEditor }) {
  const sold = !!entry?.sold;
  return (
    <>
      <tr id={`cust-${c.id}`} className={`align-middle ${entry ? 'bg-[#f0faf4]' : isRed ? 'bg-[#fdf1f1]' : ''}`}>
        <td className="px-3 py-2">
          <div className="font-medium text-[#1b2943]">{entry && <span className="mr-1 font-bold text-[#1f8a5b]" title="Offered today">✓</span>}{c.name} {c.is_star && <span title="Star customer" className="text-amber-500">★</span>}</div>
          {(c.bought || []).length > 0 && <div className="text-[11px] italic leading-4 text-[#8a96aa]">{c.bought.slice(0, 3).join(' · ')}</div>}
          {c.owner && <div className="text-xs text-[#9aa5b5]">{c.owner}</div>}
        </td>
        <td className="px-3 py-2 text-right tabular-nums">{daysAgoText(c.days_offer)}{c.last_offer && c.days_offer !== null && c.days_offer > 0 && <div className="text-xs text-[#9aa5b5]">{shortDate(c.last_offer)}</div>}</td>
        <td className="px-3 py-2 text-center">
          <button className={`rounded-[9px] border px-2 py-1 text-sm ${!c.email_to ? 'opacity-60' : ''}`} onClick={onEmail} aria-label={`Email offer to ${c.name}`} title="Email offer (O)">✉</button>
        </td>
        <td className="px-3 py-2 text-center">
          <input type="checkbox" aria-label={`Offered ${c.name}`} className="h-4 w-4" checked={!!entry} disabled={busy}
            onChange={(e) => onOffered(e.target.checked)} />
          {entry && (
            <div className="mt-1 flex flex-col items-center gap-1">
              <select aria-label={`Type of deal for ${c.name}`} value={entry.quote?.deal_type || ''} onChange={(e) => e.target.value && onDeal(e.target.value)}
                className="rounded border border-[#e4e9f1] bg-white px-1 py-0.5 text-[11px] text-[#4c5a71]">
                <option value="">Deal type…</option>
                {formats.filter((f) => f.kind === 'offer').map((d) => <option key={d.key} value={d.key}>{d.name}</option>)}
              </select>
              {!entry.sold && <button disabled={busy} onClick={onWithdraw} className="text-[11px] text-[#c0392b] underline">Withdraw offer</button>}
            </div>
          )}
        </td>
        <td className="px-3 py-2 text-center">
          <button disabled={busy} onClick={onSold} aria-label={`Sold ${c.name}`}
            className={`rounded-[9px] px-2.5 py-1 text-xs ${sold ? 'bg-[#1f8a5b] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>
            {sold ? '✓ Sold' : 'Sold'}
          </button>
        </td>
        <td className="px-3 py-2 text-center"><button onClick={onDetails} className="rounded-[9px] border px-2 py-1 text-xs border-[#e2e8f0]">Details</button></td>
      </tr>
      {editing && (
        <tr>
          <td colSpan={6} className="px-3 pb-3">
            <EntryEditor customerName={c.name} lines={draftLines || [emptyLine()]} note="" products={products} busy={savingEditor}
              onChange={({ lines }) => onEditorChange(lines)}
              onSave={() => onSave(draftLines || [emptyLine()])}
              onCancel={onCancel} />
          </td>
        </tr>
      )}
    </>
  );
}

function MeetingDialog({ customers, onClose, onPick }) {
  const [q, setQ] = useState('');
  const list = customers.filter((c) => !q.trim() || c.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 12);
  return (
    <Modal title="Add meeting" onClose={onClose} width="max-w-lg">
      <p className="mb-2 text-sm text-[#77839a]">Pick the customer you met today.</p>
      <input autoFocus className="mb-2 w-full rounded-[10px] border border-[#e4e9f1] px-3 py-2 text-sm" placeholder="Type a customer name" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && list[0]) onPick(list[0]); }} />
      <ul className="max-h-72 overflow-auto rounded-[10px] border border-[#e4e9f1]">
        {list.map((c) => <li key={c.id}><button className="w-full px-3 py-2 text-left text-sm hover:bg-[#f4f7ff]" onClick={() => onPick(c)}>{c.name}</button></li>)}
        {!list.length && <li className="px-3 py-3 text-sm text-[#77839a]">No customer matches.</li>}
      </ul>
    </Modal>
  );
}

function Brief({ label, value, of, done }) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-[#77839a]">{label}</div>
      <div className={`text-2xl font-bold ${done ? 'text-[#1f8a5b]' : 'text-[#1b2943]'}`}>{value}{of != null && <span className="text-sm font-medium text-[#77839a]"> / {of}</span>}</div>
    </div>
  );
}
