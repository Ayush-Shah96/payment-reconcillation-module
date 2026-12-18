'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { salesApi } from './api';
import EntryEditor, { emptyLine } from './EntryEditor';
import EmailOffer from './EmailOffer';
import MyBoard from './MyBoard';
import MyFormats from './MyFormats';
import { mergeFormats, COLUMN_LABELS } from './defaultFormats';
import ProductInput from './ProductInput';
import ReviewDay from './ReviewDay';
import Meetings from './Meetings';
import { Modal, DetailsDialog, InstructionsDialog, btnGhost } from './Dialogs';
import { shortName, daysAgoText, shortDate } from './util';

const FILTERS = [
  ['all', 'All'], ['overdue', 'Overdue'], ['no15', 'No offer 15+ days'], ['no30', 'No offer 30+ days'],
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
  const [showMyFormats, setShowMyFormats] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [withdrawFor, setWithdrawFor] = useState(null);
  const [showMeeting, setShowMeeting] = useState(false);
  const formats = useMemo(() => mergeFormats(data.format_rows || []), [data.format_rows]);
  const [showTarget, setShowTarget] = useState(true); // opens on arrival, like the instructions did
  const undoStack = useRef([]);
  const [showIntro, setShowIntro] = useState(false);
  const [yCrossed, setYCrossed] = useState({});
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

  // A saved draft is kept, but the Sold box opens only when Sold is pressed.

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
    const p = productQ.trim().toLowerCase();
    if (p) {
      // A product code (IPA) also finds customers filed under the product's full name.
      const names = (data.products || []).filter((x) => (x.code || '').toLowerCase() === p).map((x) => x.name.toLowerCase());
      list = list.filter((c) => [...(c.bought || []), ...(c.sold_products || [])].some((x) => { const y = String(x).toLowerCase(); return y.includes(p) || names.includes(y); }));
    }
    return sortForVisit(list);
  }, [data.customers, data.products, search, filter, productQ]);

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

  const editCustomer = editing ? data.customers.find((c) => c.id === editing) : null;
  const yday = data.offered_yesterday || { date: null, rows: [] };
  const isCrossed = (r) => (r.customer_id in yCrossed ? yCrossed[r.customer_id] : r.crossed);
  async function toggleCross(r) {
    const next = !isCrossed(r);
    setYCrossed((m) => ({ ...m, [r.customer_id]: next }));
    try { await salesApi('/yesterday/dismiss', { method: 'POST', body: { customer_id: r.customer_id, entry_date: yday.date, dismissed: next } }); }
    catch (e) { setYCrossed((m) => ({ ...m, [r.customer_id]: !next })); onError(e.message); }
  }

  async function dismissIntro(permanent) {
    setShowIntro(false);
    if (permanent) { try { await salesApi('/prefs', { method: 'PUT', body: { hide_intro: true } }); } catch { /* keep going */ } }
  }

  function jumpTo(cid) {
    document.getElementById(`cust-${cid}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const mailCustomer = mailFor ? data.customers.find((c) => c.id === mailFor) : null;
  const withdrawCustomer = withdrawFor ? data.customers.find((c) => c.id === withdrawFor.id) : null;
  const withdrawEvent = withdrawCustomer ? (offerOf[withdrawCustomer.id]?.events || []).find((e) => String(e.id) === String(withdrawFor.eventId)) || null : null;
  const detailsCustomer = detailsFor ? data.customers.find((c) => c.id === detailsFor) : null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#e4e9f1] bg-white p-4">
          <div>
            {confirmed && <div className="text-sm text-[#1f8a5b]">✓ Today's entry is saved</div>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="rounded-[10px] bg-[#315bd6] px-3 py-2 text-sm font-semibold text-white hover:bg-[#2748ad]" onClick={() => setShowTarget(true)}>Targets</button>
            <button className={btnGhost} onClick={() => setShowIntro(true)}>Instructions</button>
            <button className={btnGhost} onClick={() => setShowMyFormats(true)}>My formats</button>
            <button className="rounded-[10px] bg-[#1f8a5b] px-3 py-2 text-sm font-semibold text-white hover:bg-[#187049]" onClick={() => setShowReview(true)}>Review the Day</button>
            <button className={btnGhost} onClick={() => setShowMeeting(true)}>Meetings</button>
            <button className={btnGhost} onClick={() => undo()} title="Ctrl + Z">↶ Undo</button>
            <button className={btnGhost} disabled title="Coming soon">Edit past data (coming soon)</button>
          </div>
        </div>

        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-64">
            <ProductInput value={productQ} products={data.products} onChange={setProductQ} placeholder="Customers who buy a product, e.g. IPA" />
          </div>
          <input ref={searchRef} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customers (press /)" aria-label="Search customers"
            className="min-w-0 flex-1 rounded-[10px] border border-[#e4e9f1] bg-white px-3 py-2 text-sm" />
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter">
            {FILTERS.map(([k, l]) => (
              <button key={k} onClick={() => setFilter(k)} className={`rounded-full px-3 py-1.5 text-xs ${filter === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>{l}</button>
            ))}
          </div>
        </div>

        {productQ.trim() && (
          <p className="text-xs text-[#4c5a71]"><b>{customers.length}</b> customer{customers.length === 1 ? '' : 's'} buy or were offered “{productQ.trim()}”.{' '}
            <button className="text-[#315bd6] underline" onClick={() => setProductQ('')}>Clear</button></p>
        )}
        <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] tracking-wide text-[#77839a]">
              <tr>
                <th className="px-3 py-2 !text-left">Customer</th>
                <th className="px-3 py-2 text-right">Last offer (days ago)</th>
                <th className="px-3 py-2 text-center">Email</th>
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
                    onWithdraw={(eventId) => setWithdrawFor({ id: c.id, eventId })}
                    onDeal={(k) => setDeal(c, k)} formats={formats}
                    onEditorChange={(lines) => setDrafts((d) => ({ ...d, [c.id]: { lines } }))}
                    onSave={(lines) => saveEntry(c, lines)}
                    onCancel={() => cancelEditor(c)}
                    products={data.products}
                    savingEditor={busyId === c.id} />
                );
              })}
              {!customers.length && <tr><td colSpan={5} className="px-4 py-10 text-center text-sm text-[#77839a]">No customers match.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[#77839a]">Box before the name: empty = not offered, blue ✓ = offer sent (email copied or downloaded), green ✓ with a green row = sold. Red row = not offered within the limit, white = not active in the Customer Master. Offer limit: {rules.offer_days} days (stars {rules.offer_days_star}). Ctrl + Z undoes the last tick.</p>

        </div>
        <div className="flex flex-col gap-4 lg:sticky lg:top-4">
        <aside className="rounded-[14px] border border-[#e4e9f1] bg-white p-4" aria-label="Offered today">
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
        <aside className="rounded-[14px] border border-[#e4e9f1] bg-white p-4" aria-label="Offered yesterday, not accepted">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#1b2943]">Offered {yday.date ? `on ${shortDate(yday.date)}` : 'yesterday'}, not accepted</h3>
            <span className="rounded-full bg-[#e8a33d] px-2 py-0.5 text-xs font-bold text-white">{yday.rows.filter((r) => !isCrossed(r)).length}</span>
          </div>
          <p className="mb-2 text-[11px] text-[#77839a]">No sale yet. Press ✕ to cross a customer out.</p>
          {yday.rows.length ? (
            <ul className="max-h-[40vh] space-y-1 overflow-auto text-sm">
              {yday.rows.map((r) => (
                <li key={r.customer_id} className="flex items-center justify-between gap-2">
                  <button className={`min-w-0 truncate text-left hover:underline ${isCrossed(r) ? 'text-[#a0aabb] line-through' : 'text-[#1b2943]'}`} onClick={() => jumpTo(r.customer_id)}>{r.customer}</button>
                  <button onClick={() => toggleCross(r)} className="shrink-0 rounded px-1.5 text-xs text-[#77839a] hover:bg-[#f1f2f5]"
                    aria-label={`${isCrossed(r) ? 'Bring back' : 'Cross out'} ${r.customer}`} title={isCrossed(r) ? 'Bring back' : 'Cross out'}>{isCrossed(r) ? '↺' : '✕'}</button>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-[#77839a]">Nothing pending.</p>}
        </aside>
        </div>
        </div>


      {showIntro && <InstructionsDialog onClose={() => dismissIntro(false)} onPermanent={() => dismissIntro(true)} />}
      {showMyFormats && <MyFormats formats={formats} onClose={() => setShowMyFormats(false)} onError={onError} notify={notify} reload={reload} />}
      {showReview && <ReviewDay offers={todayOffers} me={data.me} serverLead={data.report_lead} today={data.today} scorecard={data.scorecard} target={data.target} companyAverage={data.company_average}
        onClose={() => setShowReview(false)} onError={onError} onEdited={() => reload()} onOpenTargets={() => setShowTarget(true)}
        onConfirmed={() => { setShowReview(false); notify('Today is saved. Thank you.'); reload(); }} />}
      {editCustomer && (
        <Modal title={`Sold · ${shortName(editCustomer.name)}`} onClose={() => setEditing(null)} width="max-w-[760px]">
          <EntryEditor customerName={editCustomer.name} lines={drafts[editCustomer.id]?.lines || [emptyLine()]} note="" products={data.products} busy={busyId === editCustomer.id}
            onChange={({ lines }) => setDrafts((d) => ({ ...d, [editCustomer.id]: { lines } }))}
            onSave={() => saveEntry(editCustomer, drafts[editCustomer.id]?.lines || [emptyLine()])}
            onCancel={() => cancelEditor(editCustomer)} />
        </Modal>
      )}
      {mailCustomer && (
        <EmailOffer customer={mailCustomer} offer={offerOf[mailCustomer.id]} tpl={data.template} user={data.me} products={data.products} formats={formats} columns={COLUMN_LABELS}
          onClose={() => setMailFor(null)} onError={onError}
          onCustomerChanged={() => reload()}
          onMarked={() => { setMailFor(null); notify(`Offered: ${shortName(mailCustomer.name)}`); reload(); }} />
      )}
      {showTarget && <MyBoard data={data} offeredCount={offeredCount} soldCount={soldCount} todayValue={todayValue} onClose={() => setShowTarget(false)} />}
      {withdrawCustomer && (
        <EmailOffer withdraw customer={withdrawCustomer} eventId={withdrawEvent?.id ?? null} eventItems={withdrawEvent?.items || null} offer={offerOf[withdrawCustomer.id]} tpl={data.template} user={data.me} products={data.products} formats={formats} columns={COLUMN_LABELS}
          onClose={() => setWithdrawFor(null)} onError={onError} onCustomerChanged={() => reload()}
          onMarked={() => { setWithdrawFor(null); notify(`Offer withdrawn: ${shortName(withdrawCustomer.name)}`); reload(); }} />
      )}
      {showMeeting && <Modal title="Meetings" onClose={() => setShowMeeting(false)} width="max-w-5xl"><Meetings data={data} onError={onError} notify={notify} reload={reload} /></Modal>}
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
      <tr id={`cust-${c.id}`} className={`align-middle ${sold ? 'bg-[#dcf3e5]' : entry ? 'bg-[#e8f0ff]' : c.active === false ? 'bg-white' : 'bg-[#fdeaea]'}`}>
        <td className="px-3 py-2">
          <div className="flex items-start gap-2.5">
            <span role="img" aria-label={sold ? 'Sold today' : entry ? 'Offered today' : 'Not offered yet'} title={sold ? 'Sold today' : entry ? 'Offered today' : 'Not offered yet'}
              className={`mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border-2 text-[12px] font-bold leading-none text-white ${sold ? 'border-[#1f8a5b] bg-[#1f8a5b]' : entry ? 'border-[#2563eb] bg-[#2563eb]' : 'border-[#b9c2d3] bg-white'}`}>{entry ? '✓' : ''}</span>
            <div className="min-w-0">
          <div className="font-medium text-[#1b2943]">{c.name} {c.active === false && <span className="ml-1 rounded-full border border-[#d5d9e2] bg-[#f3f4f7] px-1.5 py-0.5 align-middle text-[10px] font-normal text-[#77839a]" title="Not active in the Customer Master">Not active</span>} {c.is_star && <span title="Star customer" className="text-amber-500">★</span>} {(entry?.events || []).length > 1 && <span className="ml-1 rounded-full bg-[#dbe7ff] px-1.5 py-0.5 align-middle text-[10px] font-semibold text-[#2563eb]" title="This customer was offered more than once today">{entry.events.length} offers</span>}</div>
          {(c.bought || []).length > 0 && <div className="text-[9px] italic leading-3 text-[#8a96aa]">{c.bought.slice(0, 3).join(' · ')}</div>}
            </div>
          </div>
        </td>
        <td className="px-3 py-2 text-right tabular-nums">{daysAgoText(c.days_offer)}{c.last_offer && c.days_offer !== null && c.days_offer > 0 && <div className="text-xs text-[#9aa5b5]">{shortDate(c.last_offer)}</div>}</td>
        <td className="px-3 py-2 text-center">
          <button className={`rounded-[9px] border px-2 py-1 text-sm ${!c.email_to ? 'opacity-60' : ''}`} onClick={onEmail} aria-label={`Email offer to ${c.name}`} title="Email offer (O)">✉</button>
          {entry && (
            <div className="mt-1 flex flex-col items-center gap-1">
              <select aria-label={`Type of deal for ${c.name}`} value={entry.quote?.deal_type || ''} onChange={(e) => e.target.value && onDeal(e.target.value)}
                className="rounded border border-[#e4e9f1] bg-white px-1 py-0.5 text-[11px] text-[#4c5a71]">
                <option value="">Deal type…</option>
                {formats.filter((f) => f.kind === 'offer').map((d) => <option key={d.key} value={d.key}>{d.name}</option>)}
              </select>
              {(entry.events || []).map((ev) => {
                const what = (ev.items || []).map((i) => i.product).filter(Boolean).slice(0, 2).join(', ');
                const fmt = formats.find((f) => f.key === ev.deal_type)?.name;
                return (
                  <div key={ev.id} className="flex max-w-[190px] items-center gap-1.5 text-[10.5px] leading-3 text-[#4c5a71]">
                    <span className="truncate" title={ev.subject || ''}>{ev.sent_at}{fmt ? ` · ${fmt}` : ''}{what ? ` · ${what}` : ''}</span>
                    <button disabled={busy} onClick={() => onWithdraw(ev.id)} className="shrink-0 text-[#c0392b] underline" aria-label={`Withdraw the ${ev.sent_at} offer to ${c.name}`}>Withdraw</button>
                  </div>
                );
              })}
              {!(entry.events || []).length && !entry.sold && <button disabled={busy} onClick={() => onWithdraw(null)} className="text-[11px] text-[#c0392b] underline">Withdraw offer</button>}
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
    </>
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
