'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { salesApi } from './api';
import EntryEditor, { emptyLine } from './EntryEditor';
import EmailOffer from './EmailOffer';
import { TemplateDialog, DetailsDialog, InstructionsDialog, btnGhost } from './Dialogs';
import ReviewDay from './ReviewDay';
import { ScorecardPopup } from './Scorecard';
import { shortName, daysAgoText, shortDate } from './util';

const FILTERS = [
  ['all', 'All'], ['overdue', 'Overdue'], ['no15', 'No offer 15+ days'], ['no30', 'No offer 30+ days'], ['product', 'Search by product'],
];

/* Oldest last offer first; never offered at the very top. Ignored customers are never flagged. */
function sortForVisit(list) {
  return [...list].sort((a, b) => {
    const da = a.days_offer === null ? Infinity : a.days_offer;
    const db = b.days_offer === null ? Infinity : b.days_offer;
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
  const [showReview, setShowReview] = useState(false);
  const [showIntro, setShowIntro] = useState(!data.prefs.hide_intro);
  const searchRef = useRef(null);
  const draftTimer = useRef(null);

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
  const star = data.scorecard?.stars;

  async function saveEntry(c, lines, offered = true) {
    setBusyId(c.id);
    try {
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
      await salesApi('/entries', { method: 'POST', body: { customer_id: c.id, offered: on, lines: on && entry?.sold ? entry.lines : [] } });
      await reload();
    } catch (e) { onError(e.message); } finally { setBusyId(''); }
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
  const detailsCustomer = detailsFor ? data.customers.find((c) => c.id === detailsFor) : null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#e4e9f1] bg-white p-4">
          <div>
            <div className="text-sm text-[#77839a]">Today · target {data.target.offers} offers, {data.target.sales} sold</div>
            <div className="text-lg font-semibold text-[#1b2943]">{offeredCount} offered · {todayOffers.filter((o) => o.sold).length} sold</div>
            {confirmed && <div className="text-sm text-[#1f8a5b]">✓ Today's entry is saved</div>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className={btnGhost} onClick={() => setShowIntro(true)}>Instructions</button>
            <button className={btnGhost} onClick={() => setShowTemplate(true)}>Offer template</button>
            <button className={btnGhost} onClick={() => setShowReview(true)}>Review day</button>
            <button className={btnGhost} disabled title="Coming soon">Edit past data (coming soon)</button>
          </div>
        </div>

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
                <th className="px-3 py-2 text-center">Meeting</th>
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
                    onMeeting={() => logMeeting(c)}
                    onEditorChange={(lines) => setDrafts((d) => ({ ...d, [c.id]: { lines } }))}
                    onSave={(lines) => saveEntry(c, lines)}
                    onCancel={() => cancelEditor(c)}
                    products={data.products}
                    savingEditor={busyId === c.id} />
                );
              })}
              {!customers.length && <tr><td colSpan={7} className="px-4 py-10 text-center text-sm text-[#77839a]">No customers match.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[#77839a]">Rows in light red have no offer within the limit ({rules.offer_days} days; stars {rules.offer_days_star} days). Offering today clears the red.</p>


      <ScorecardPopup data={data} meId={data.me.id} />

      {showIntro && <InstructionsDialog onClose={() => dismissIntro(false)} onPermanent={() => dismissIntro(true)} />}
      {showTemplate && <TemplateDialog template={data.template} onClose={() => setShowTemplate(false)} onError={onError}
        onSaved={() => { setShowTemplate(false); notify('Template saved.'); reload(); }} />}
      {showReview && <ReviewDay offers={todayOffers} me={data.me} today={data.today} onClose={() => setShowReview(false)} onError={onError}
        onConfirmed={() => { setShowReview(false); notify('Today is saved. Thank you.'); reload(); }} />}
      {mailCustomer && (
        <EmailOffer customer={mailCustomer} offer={offerOf[mailCustomer.id]} tpl={data.template} user={data.me} products={data.products}
          onClose={() => setMailFor(null)} onError={onError}
          onCustomerChanged={() => reload()}
          onMarked={() => { setMailFor(null); notify(`Offered: ${shortName(mailCustomer.name)}`); reload(); }} />
      )}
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

function CustomerRow({ c, entry, isRed, busy, editing, draftLines, onOffered, onSold, onEmail, onDetails, onMeeting, onEditorChange, onSave, onCancel, products, savingEditor }) {
  const sold = !!entry?.sold;
  return (
    <>
      <tr id={`cust-${c.id}`} className={`align-middle ${isRed ? 'bg-[#fdf1f1]' : ''}`}>
        <td className="px-3 py-2">
          <div className="font-medium text-[#1b2943]">{c.name} {c.is_star && <span title="Star customer" className="text-amber-500">★</span>}</div>
          {(c.bought || []).length > 0 && <div className="text-xs text-[#77839a]">{c.bought.slice(0, 3).join(' · ')}</div>}
          {c.owner && <div className="text-xs text-[#9aa5b5]">{c.owner}</div>}
        </td>
        <td className="px-3 py-2 text-right tabular-nums">{daysAgoText(c.days_offer)}{c.last_offer && c.days_offer !== null && c.days_offer > 0 && <div className="text-xs text-[#9aa5b5]">{shortDate(c.last_offer)}</div>}</td>
        <td className="px-3 py-2 text-center">
          <button className={`rounded-[9px] border px-2 py-1 text-sm ${!c.email_to ? 'opacity-60' : ''}`} onClick={onEmail} aria-label={`Email offer to ${c.name}`} title="Email offer (O)">✉</button>
        </td>
        <td className="px-3 py-2 text-center">
          <input type="checkbox" aria-label={`Offered ${c.name}`} className="h-4 w-4" checked={!!entry} disabled={busy}
            onChange={(e) => onOffered(e.target.checked)} />
        </td>
        <td className="px-3 py-2 text-center">
          <button disabled={busy} onClick={onSold} aria-label={`Sold ${c.name}`}
            className={`rounded-[9px] px-2.5 py-1 text-xs ${sold ? 'bg-[#1f8a5b] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>
            {sold ? '✓ Sold' : 'Sold'}
          </button>
        </td>
        <td className="px-3 py-2 text-center"><button disabled={busy} onClick={onMeeting} className="rounded-[9px] border px-2 py-1 text-xs border-[#e2e8f0]">Meeting</button></td>
        <td className="px-3 py-2 text-center"><button onClick={onDetails} className="rounded-[9px] border px-2 py-1 text-xs border-[#e2e8f0]">Details</button></td>
      </tr>
      {editing && (
        <tr>
          <td colSpan={7} className="px-3 pb-3">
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
