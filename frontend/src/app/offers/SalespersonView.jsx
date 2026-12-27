'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { salesApi } from '@/lib/offers/api';
import EntryEditor, { emptyLine } from './EntryEditor';
import EmailOffer from './EmailOffer';
import MyBoard from './MyBoard';
import MyFormats from './MyFormats';
import { mergeFormats, COLUMN_LABELS } from '@/lib/offers/defaultFormats';
import ProductInput from './ProductInput';
import ReviewDay from './ReviewDay';
import Meetings from './Meetings';
import { Modal, DetailsDialog, InstructionsDialog, btnGhost, btnPrimary, inputCls } from './Dialogs';
import { shortName, daysAgoText, shortDate, offeredItems, rupees, creditDays } from '@/lib/offers/util';
import DuesDialog from './DuesDialog';
import { FLAGS, Flag, FlagButton, PriorityHead, nextLevel } from '@/app/shared/PriorityFlag';

const FILTERS = [
  ['all', 'All'], ['overdue', 'Overdue'], ['no15', 'No offer 15+ days'], ['no30', 'No offer 30+ days'],
];

const UNASSIGNED_KEY = 'sales-show-unassigned';
const VIEW_KEY = 'sales-list-view';
const NO_COL_SORT = { key: null, dir: 'asc' };

// What the salesperson last chose for the customer list, kept on this device for each login until they change it.
function readView(key) {
  let v = {};
  try { v = JSON.parse(localStorage.getItem(key)) || {}; } catch { /* nothing saved, or storage is blocked */ }
  return {
    filter: FILTERS.some(([k]) => k === v.filter) ? v.filter : 'all',
    search: typeof v.search === 'string' ? v.search : '',
    stars: [1, 2, 3].includes(v.stars) ? v.stars : 0,
    colSort: ['name', 'priority', 'days_offer', 'status'].includes(v.colSort?.key) ? { key: v.colSort.key, dir: v.colSort.dir === 'desc' ? 'desc' : 'asc' } : NO_COL_SORT,
  };
}

/* Never offered first, then the oldest offer, with the most recently offered last. Ignored customers always go to the bottom.
   A sort picked in a column header is applied on top and keeps this order among equals. */
function sortForVisit(list) {
  const age = (c) => (c.days_offer == null ? Infinity : c.days_offer);
  return [...list].sort((a, b) => {
    if (a.is_ignored !== b.is_ignored) return a.is_ignored ? 1 : -1;
    if (age(a) !== age(b)) return age(a) > age(b) ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export default function SalespersonView({ data, reload, onError, notify }) {
  const rules = data.rules;
  const todayOffers = data.offers_today || [];
  const offerOf = useMemo(() => Object.fromEntries(todayOffers.map((o) => [o.customer_id, o])), [todayOffers]);

  const viewKey = `${VIEW_KEY}:${data.me.id}`;
  const [saved] = useState(() => readView(viewKey));
  const [filter, setFilter] = useState(saved.filter);
  const [search, setSearch] = useState(saved.search);
  const [stars, setStars] = useState(saved.stars);        // 0 = every priority, else only that many stars
  const [productQ, setProductQ] = useState('');
  const [colSort, setColSort] = useState(saved.colSort);
  useEffect(() => {
    try { localStorage.setItem(viewKey, JSON.stringify({ filter, stars, search, colSort })); } catch { /* the choice lasts for this visit */ }
  }, [viewKey, filter, stars, search, colSort]);
  const [showUnassigned, setShowUnassigned] = useState(() => { try { return localStorage.getItem(UNASSIGNED_KEY) !== '0'; } catch { return true; } });
  const [editing, setEditing] = useState(null);           // customer id with the sold editor open
  const [drafts, setDrafts] = useState(() => data.draft || {});
  const [busyId, setBusyId] = useState('');
  const [mailFor, setMailFor] = useState(null);
  const [duesFor, setDuesFor] = useState(null);        // what the customer owes, shown before the offer window
  const [detailsFor, setDetailsFor] = useState(null);
  const [showMyFormats, setShowMyFormats] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [showMeeting, setShowMeeting] = useState(false);
  const formats = useMemo(() => mergeFormats(data.format_rows || []), [data.format_rows]);
  const [showTarget, setShowTarget] = useState(true); // initial target popup; Enter or Start work dismisses it
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const undoStack = useRef([]);
  const [showIntro, setShowIntro] = useState(false);
  const [yCrossed, setYCrossed] = useState({});
  const [yEdit, setYEdit] = useState(null);             // { id, lines }: a previous-day entry being changed
  const [yBusy, setYBusy] = useState('');
  const [offerEdit, setOfferEdit] = useState(null);     // { id, name, date, items }: what was offered, being corrected
  const [offerBusy, setOfferBusy] = useState(false);
  const [openRow, setOpenRow] = useState('');           // the one customer expanded in the Offers Panel
  const searchRef = useRef(null);
  const [focusedCust, setFocusedCust] = useState(null);  // keyboard: highlighted customer id
  const [customerLocked, setCustomerLocked] = useState(false); // Enter locks a company before its actions are navigated
  const tableRef = useRef(null);
  const sortedDisplayRef = useRef([]);  // kept in sync so the keydown handler can read it without being in its dep array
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
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S') && !mailFor && !duesFor && !detailsFor) {
        e.preventDefault(); setShowReview(true);
      }
      // After searching, Tab moves through matching customers before entering that customer's actions.
      if (e.target === searchRef.current && e.key === 'Tab' && !mailFor && !duesFor && !detailsFor && !editing) {
        const list = sortedDisplayRef.current;
        if (list.length) {
          e.preventDefault();
          const idx = list.findIndex((c) => c.id === focusedCust);
          const next = e.shiftKey ? (idx <= 0 ? list.length - 1 : idx - 1) : (idx < 0 || idx >= list.length - 1 ? 0 : idx + 1);
          const nextId = list[next]?.id;
          setFocusedCust(nextId);
          requestAnimationFrame(() => { const row = document.getElementById(`cust-${nextId}`); row?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); row?.focus(); });
        }
      }
      if (e.key === 'Enter' && e.target.closest?.('[data-stars]')) return;   // Enter on a star only sets the star
      // ↑/↓ or Tab/Shift+Tab: navigate customer rows; when a customer is focused, Tab cycles Email→Sold→Edit
      if (!typing && !mailFor && !duesFor && !detailsFor && !editing) {
        const list = sortedDisplayRef.current;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (!list.length) return;
          e.preventDefault();
          const idx = list.findIndex((c) => c.id === focusedCust);
          const next = e.key === 'ArrowUp' ? Math.max(0, idx - 1) : Math.min(list.length - 1, idx < 0 ? 0 : idx + 1);
          const nextId = list[next]?.id;
          setFocusedCust(nextId);
          setCustomerLocked(false);
          const row = document.getElementById(`cust-${nextId}`);
          row?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          row?.focus();
        }
        // Tab when a customer is focused: cycle through Email → Sold → Edit and back; Tab with no focus moves rows
        if (e.key === 'Tab') {
          if (!focusedCust) {
            if (!list.length) return;
            e.preventDefault();
            const nextId = e.shiftKey ? list[list.length - 1]?.id : list[0]?.id;
            setFocusedCust(nextId);
            document.getElementById(`cust-${nextId}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          } else if (!customerLocked && document.activeElement?.id === `cust-${focusedCust}`) {
            // Before Enter locks a company, Tab continues through the matching customer rows.
            e.preventDefault();
            const idx = list.findIndex((c) => c.id === focusedCust);
            const next = e.shiftKey ? (idx <= 0 ? list.length - 1 : idx - 1) : (idx >= list.length - 1 ? 0 : idx + 1);
            const nextId = list[next]?.id;
            setFocusedCust(nextId);
            const row = document.getElementById(`cust-${nextId}`);
            row?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            row?.focus();
          } else {
            // After Enter locks the company, Tab cycles Email→Sold→Edit within that company.
            const sections = [`email-btn-${focusedCust}`, `sold-btn-${focusedCust}`, `edit-btn-${focusedCust}`];
            const active = document.activeElement?.id;
            const ci = sections.indexOf(active);
            if (ci >= 0 || sections.some((id) => document.getElementById(id))) {
              e.preventDefault();
              const next = e.shiftKey ? (ci <= 0 ? sections.length - 1 : ci - 1) : (ci >= sections.length - 1 ? 0 : ci + 1);
              document.getElementById(sections[next])?.focus();
            }
          }
        }
        // Enter: on focused customer open Email; on Email btn open email; on Sold btn open sold; on Edit btn open details
        if (e.key === 'Enter') {
          const active = document.activeElement?.id;
          if (active === `cust-${focusedCust}`) { e.preventDefault(); setCustomerLocked(true); document.getElementById(`email-btn-${focusedCust}`)?.focus(); }
          else if (active === `email-btn-${focusedCust}`) { e.preventDefault(); setDuesFor(focusedCust); }
          else if (active === `sold-btn-${focusedCust}`) { e.preventDefault(); const c = list.find((x) => x.id === focusedCust); if (c) openSoldRef.current?.(c); }
          else if (active === `edit-btn-${focusedCust}`) { e.preventDefault(); setDetailsFor(focusedCust); }
          else if (focusedCust) { e.preventDefault(); setDuesFor(focusedCust); }
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mailFor, duesFor, detailsFor, editing, focusedCust]); // openSold read via inline call, stable because it only uses state setters

  const customers = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = data.customers.filter((c) => {
      if (!q) return true;
      if (c.name.toLowerCase().includes(q) || (c.owner || '').toLowerCase().includes(q)) return true;
      // Also match by product: check if query matches any product name/code, then filter by customers who buy it
      const matchedProductNames = (data.products || []).filter((x) => x.name.toLowerCase().includes(q) || (x.code || '').toLowerCase() === q).map((x) => x.name.toLowerCase());
      if (matchedProductNames.length) return [...(c.bought || []), ...(c.sold_products || [])].some((x) => matchedProductNames.includes(String(x).toLowerCase()));
      return false;
    });
    if (filter === 'overdue') list = list.filter((c) => c.overdue_offer && !c.offered_today);
    if (filter === 'no15') list = list.filter((c) => !c.is_ignored && (c.days_offer === null || c.days_offer >= 15));
    if (filter === 'no30') list = list.filter((c) => !c.is_ignored && (c.days_offer === null || c.days_offer >= 30));
    if (stars) list = list.filter((c) => c.priority === stars);
    // An unassigned customer already offered today stays listed, so the row does not vanish from under the salesperson.
    if (!showUnassigned) list = list.filter((c) => !c.unassigned || offerOf[c.id]);
    return sortForVisit(list);
  }, [data.customers, data.products, search, filter, stars, showUnassigned, offerOf]);

  const starCounts = useMemo(() => {                    // customers behind each priority button
    const shown = data.customers.filter((c) => showUnassigned || !c.unassigned || offerOf[c.id]);
    return shown.reduce((n, c) => ({ ...n, [c.priority]: n[c.priority] + 1 }), { 0: shown.length, 1: 0, 2: 0, 3: 0 });
  }, [data.customers, showUnassigned, offerOf]);

  const myOffers = todayOffers.filter((o) => String(o.salesperson_id) === String(data.me.id));
  // Each chemical offered to a customer is one offer: five chemicals to one customer are five.
  const offeredCount = myOffers.reduce((t, o) => t + (o.offer_count || 1), 0);
  const confirmed = !!data.day_confirmed;
  const soldCount = myOffers.reduce((t, o) => t + (o.sold_count || 0), 0);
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

  /* Each click moves 1 -> 2 -> 3 -> 1. The icon changes at once; the save waits for the clicking to stop, so only the final
     level is sent and the row does not move between clicks. */
  const [picked, setPicked] = useState({});
  const starSaves = useRef({});
  function cycleStars(c) {
    const level = nextLevel(picked[c.id] ?? c.priority);
    setPicked((p) => ({ ...p, [c.id]: level }));
    clearTimeout(starSaves.current[c.id]?.timer);
    const save = async () => {
      delete starSaves.current[c.id];
      try {
        await salesApi(`/customers/${c.id}/star`, { method: 'POST', body: { level } });
        notify(`${shortName(c.name)}: ${FLAGS[level].name} flag`);
        await reload();
      } catch (e) { onError(e.message); }
      if (!starSaves.current[c.id]) setPicked(({ [c.id]: _done, ...rest }) => rest);
    };
    starSaves.current[c.id] = { save, timer: setTimeout(save, 700) };
  }
  // Leaving the screen before the pause ends still saves.
  useEffect(() => () => Object.values(starSaves.current).forEach(({ timer, save }) => { clearTimeout(timer); save(); }), []);

  function toggleUnassigned() {
    const next = !showUnassigned;
    setShowUnassigned(next);
    try { localStorage.setItem(UNASSIGNED_KEY, next ? '1' : '0'); } catch { /* the choice lasts for this visit */ }
  }

  const openSoldRef = useRef(null);
  function openSold(c) {
    const entry = offerOf[c.id];
    const typed = drafts[c.id]?.lines?.some((l) => l.product || l.qty || l.rate);          // an untouched empty box does not count
    const lines = typed ? drafts[c.id].lines : entry?.sold ? entry.lines.map(toEditable) : soldFromOffer(entry);
    setDrafts((d) => ({ ...d, [c.id]: { lines } }));
    setEditing(c.id);
  }
  openSoldRef.current = openSold;  // keep ref in sync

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

  const yPending = yday.rows.filter((r) => !r.sold && !r.sold_later && !isCrossed(r) && !offerOf[r.customer_id]?.sold);
  const yPendingCount = yPending.reduce((t, r) => t + Math.max(1, offeredItems(r).filter((i) => !i.sold).length), 0);
  const todayPanelCount = todayOffers.reduce((t, o) => t + (o.offer_count || 1), 0);
  const yRow = yEdit ? yday.rows.find((r) => r.customer_id === yEdit.id) : null;

  // Changes the entry on its own date, so yesterday's figures are corrected and today's stay as they are.
  async function savePrevious(row, lines, offered = true) {
    setYBusy(row.customer_id);
    try {
      await salesApi('/entries', { method: 'POST', body: { customer_id: row.customer_id, entry_date: yday.date, offered, lines: lines.map(cleanLine) } });
      setYEdit(null);
      notify(`Saved for ${shortDate(yday.date)}: ${shortName(row.customer)}`);
      await reload();
    } catch (e) { onError(e.message); } finally { setYBusy(''); }
  }

  function editOffer(customerId, name, entry, date = null) {
    const items = offeredItems(entry).map((x) => ({ ...x, product: x.product || '', qty: x.qty ?? '', rate: x.rate ?? '', freight: x.freight || '', from: x.from || '' }));
    setOfferEdit({ id: customerId, name, date, items: items.length ? items : [{ product: '', qty: '', rate: '', freight: '', from: '' }] });
  }

  async function saveOffer() {
    setOfferBusy(true);
    try {
      await salesApi('/offers/details', { method: 'POST', body: { customer_id: offerEdit.id, entry_date: offerEdit.date, items: offerEdit.items } });
      notify(`Offer updated: ${shortName(offerEdit.name)}`);
      setOfferEdit(null);
      await reload();
    } catch (e) { onError(e.message); } finally { setOfferBusy(false); }
  }

  async function dismissIntro(permanent) {
    setShowIntro(false);
    if (permanent) { try { await salesApi('/prefs', { method: 'PUT', body: { hide_intro: true } }); } catch { /* keep going */ } }
  }

  function jumpTo(cid) {
    document.getElementById(`cust-${cid}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const mailCustomer = mailFor ? data.customers.find((c) => c.id === mailFor) : null;
  const duesCustomer = duesFor ? data.customers.find((c) => c.id === duesFor) : null;
  const detailsCustomer = detailsFor ? data.customers.find((c) => c.id === detailsFor) : null;

  const sortedDisplayCustomers = (() => {
    const displayList = [...customers];
    if (colSort.key) {
      displayList.sort((a, b) => {
        let va = a[colSort.key], vb = b[colSort.key];
        if (colSort.key === 'status') { va = offerOf[a.id]?.sold ? 2 : offerOf[a.id] ? 1 : 0; vb = offerOf[b.id]?.sold ? 2 : offerOf[b.id] ? 1 : 0; }
        // Never offered counts as the oldest possible offer.
        if (va == null) va = colSort.key === 'days_offer' ? Infinity : colSort.dir === 'asc' ? Infinity : -Infinity;
        if (vb == null) vb = colSort.key === 'days_offer' ? Infinity : colSort.dir === 'asc' ? Infinity : -Infinity;
        if (typeof va === 'string') return colSort.dir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
        return colSort.dir === 'asc' ? (va > vb ? 1 : va < vb ? -1 : 0) : (va < vb ? 1 : va > vb ? -1 : 0);
      });
    }
    return displayList;
  })();
  sortedDisplayRef.current = sortedDisplayCustomers;  // keep ref in sync for the keydown handler

  return (
    <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#e4e9f1] bg-white p-4" style={{ marginRight: rightPanelOpen ? '260px' : '20px' }}>
          <div>
            {confirmed && <div className="text-sm text-[#1f8a5b]">✓ Today's entry is saved</div>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="rounded-[10px] bg-[#315bd6] px-3 py-2 text-sm font-semibold text-white hover:bg-[#2748ad]" onClick={() => setShowTarget(true)}>Targets</button>
            <button className={btnGhost} onClick={() => setShowIntro(true)}>Instructions</button>
            <button className={btnGhost} onClick={() => setShowMyFormats(true)}>My formats</button>
            <button className="rounded-[10px] bg-[#1f8a5b] px-3 py-2 text-sm font-semibold text-white hover:bg-[#187049]" onClick={() => setShowReview(true)}>Review the Day</button>
            <button className={btnGhost} onClick={() => setShowMeeting(true)}>Meetings</button>
          </div>
        </div>

        <div className="relative flex gap-0 items-start">
        {/* Collapsible right sidebar toggle button */}
        {!rightPanelOpen && <button onClick={() => setRightPanelOpen(true)} title="Open offers panel" aria-label="Open offers panel"
          data-offers-sidebar-toggle className="fixed right-0 top-1/3 z-30 flex h-16 w-5 items-center justify-center rounded-l-lg border border-r-0 border-[#c8d0e0] bg-white shadow-md text-[#4c5a71] hover:bg-[#f4f7ff] transition-colors" style={{top:'33vh'}}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M8 2L4 6l4 4"/></svg>
        </button>}
        <div className="flex min-w-0 flex-1 flex-col gap-4" style={{ marginRight: rightPanelOpen ? '260px' : '20px', transition: 'margin-right 0.2s' }}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative basis-full">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9aa5b5] pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
            <input ref={searchRef} value={search} onChange={(e) => { setSearch(e.target.value); setFocusedCust(null); setCustomerLocked(false); }} placeholder="Search customers or products (press /)" aria-label="Search customers or products"
              className="w-full rounded-[10px] border border-[#e4e9f1] bg-white pl-9 pr-8 py-2 text-sm" />
            {search && <button onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#9aa5b5] hover:text-[#4c5a71]" aria-label="Clear search">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
            </button>}
          </div>
          <div className="flex w-full flex-wrap items-end gap-x-5 gap-y-2.5 rounded-[14px] border border-[#e4e9f1] bg-white px-3 py-2.5">
            <ToolGroup label="Show" name="Filter">
              {FILTERS.map(([k, l]) => <Segment key={k} on={filter === k} onClick={() => setFilter(k)}>{l}</Segment>)}
            </ToolGroup>
            <button type="button" role="switch" aria-checked={showUnassigned} onClick={toggleUnassigned} className="ml-auto flex h-[34px] items-center gap-2 text-xs font-medium text-[#4c5a71]" title="Off: only your own customers">
              <span className={`relative inline-block h-4 w-7 rounded-full transition-colors ${showUnassigned ? 'bg-[#315bd6]' : 'bg-[#c8d0de]'}`}>
                <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${showUnassigned ? 'left-3.5' : 'left-0.5'}`} />
              </span>
              Show unassigned
            </button>
          </div>
        <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white w-full">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] tracking-wide text-[#77839a]">
              <tr>
                <th className="w-[92px] px-2 py-2 !text-left">
                  <PriorityHead level={stars} onLevel={setStars} counts={starCounts} dir={colSort.key === 'priority' ? colSort.dir : null}
                    onSort={(dir) => setColSort(dir ? { key: 'priority', dir } : NO_COL_SORT)} />
                </th>
                <th className="px-3 py-2 !text-left cursor-pointer select-none" onClick={() => setColSort(cs => cs.key === 'name' ? { key: 'name', dir: cs.dir === 'asc' ? 'desc' : 'asc' } : { key: 'name', dir: 'asc' })}>
                  Customer {colSort.key === 'name' ? (colSort.dir === 'asc' ? '↑' : '↓') : <span className="text-[#c0c8d8]">↕</span>}
                </th>
                <th className="px-3 py-2 text-right cursor-pointer select-none" onClick={() => setColSort(cs => cs.key === 'days_offer' ? { key: 'days_offer', dir: cs.dir === 'asc' ? 'desc' : 'asc' } : { key: 'days_offer', dir: 'asc' })}>
                  Last offer {colSort.key === 'days_offer' ? (colSort.dir === 'asc' ? '↑' : '↓') : <span className="text-[#c0c8d8]">↕</span>}
                </th>
                <th className="px-3 py-2 text-right" title="Credit limit (red) and exposure (purple), as on the Credit Limit tab">Credit</th>
                <th className="px-3 py-2 text-center">Email</th>
                <th className="px-3 py-2 text-center cursor-pointer select-none" onClick={() => setColSort(cs => cs.key === 'status' ? { key: 'status', dir: cs.dir === 'asc' ? 'desc' : 'asc' } : { key: 'status', dir: 'asc' })}>
                  Sold {colSort.key === 'status' ? (colSort.dir === 'asc' ? '↑' : '↓') : <span className="text-[#c0c8d8]">↕</span>}
                </th>
                <th className="px-3 py-2 text-center">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0f2f6]">
              {sortedDisplayCustomers.map((c) => {
                const entry = offerOf[c.id];
                const busy = busyId === c.id;
                return (
                  <CustomerRow key={c.id} c={c} entry={entry} busy={busy}
                    focused={focusedCust === c.id}
                    onClick={() => setFocusedCust(c.id)}
                    editing={editing === c.id} draftLines={drafts[c.id]?.lines}
                    onOffered={(on) => toggleOffered(c, on)}
                    onSold={() => openSold(c)}
                    onEmail={() => { setFocusedCust(c.id); setDuesFor(c.id); }}
                    onDetails={() => setDetailsFor(c.id)}
                    level={picked[c.id] ?? c.priority} onStars={() => cycleStars(c)}
                    onDeal={(k) => setDeal(c, k)} formats={formats}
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
        <p className="text-xs text-[#77839a]">Row colour: blue = offered today, green = sold today, red = not active in the Customer Master, white = active. Priority flag (click to change): {[3, 2, 1].map((n) => <span key={n} className="mr-2 inline-flex items-center gap-0.5 align-middle"><Flag level={n} size={12} />{FLAGS[n].hint.toLowerCase()}</span>)} Offer limit: {rules.offer_days} days (Red {rules.offer_days_star}). Ctrl + Z undoes the last offer change.</p>

        </div>
        {/* Collapsible right sidebar */}
        <div className={`offers-right-sidebar fixed right-0 top-0 z-20 flex flex-col border-l border-[#e4e9f1] bg-white shadow-lg transition-all duration-200 ${rightPanelOpen ? 'visible' : 'invisible pointer-events-none'}`}
          style={{ width: rightPanelOpen ? '256px' : '0', overflow: 'hidden', bottom: 0 }}
          aria-label="Offers sidebar" aria-hidden={!rightPanelOpen}>
          <div className="flex h-full w-[256px] flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between border-b border-[#e4e9f1] px-3 py-2.5">
              <span className="text-[11px] font-extrabold uppercase tracking-[.08em] text-[#5676cb]">Offers Panel</span>
              <button onClick={() => setRightPanelOpen(false)} className="rounded p-1 text-[#77839a] hover:bg-[#f4f7ff]" aria-label="Close panel">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 1l12 12M13 1L1 13"/></svg>
              </button>
            </div>
            <aside className="flex max-h-[45%] shrink-0 flex-col border-b border-[#e4e9f1]" aria-label="Offered today">
              <PanelHead title="Offered today" count={todayPanelCount} tone="bg-[#315bd6]" />
              {todayOffers.length ? (
                <ul className="min-h-0 flex-1 overflow-auto px-2 pb-2">
                  {todayOffers.map((o) => {
                    const c = data.customers.find((x) => x.id === o.customer_id);
                    const key = `today:${o.customer_id}`;
                    const busy = busyId === o.customer_id;
                    return (
                      <PanelRow key={o.id} name={o.customer} sold={o.sold} lines={offeredItems(o)} open={openRow === key}
                        onToggle={() => { const open = openRow !== key; setOpenRow(open ? key : ''); if (open) jumpTo(o.customer_id); }}>
                        {c && <PanelButton primary disabled={busy} onClick={() => openSold(c)} label={`${o.sold ? 'Edit sale' : 'Mark sold'} for ${o.customer} today`}>{o.sold ? 'Edit sale' : 'Mark sold'}</PanelButton>}
                        {c && !o.sold && <PanelButton disabled={busy} onClick={() => editOffer(c.id, o.customer, o)} label={`Edit today's offer to ${o.customer}`}>Edit</PanelButton>}
                        {c && o.sold && <PanelButton disabled={busy} label={`Not sold ${o.customer} today`}
                          onClick={() => { if (window.confirm(`Mark ${shortName(o.customer)} as not sold today?`)) saveEntry(c, []); }}>Not sold</PanelButton>}
                      </PanelRow>
                    );
                  })}
                </ul>
              ) : <p className="px-3 pb-3 text-[12px] text-[#77839a]">No offers yet today.</p>}
            </aside>
            <aside className="flex min-h-0 flex-1 flex-col" aria-label="Offered yesterday">
              <PanelHead title={`Offered ${yday.date ? `on ${shortDate(yday.date)}` : 'yesterday'}`} count={yPendingCount} tone="bg-[#e8a33d]" hint="Not sold yet" />
              {yday.rows.length ? (
                <ul className="min-h-0 flex-1 overflow-auto px-2 pb-20">
                  {yday.rows.map((r) => {
                    const key = `before:${r.customer_id}`;
                    const busy = yBusy === r.customer_id;
                    const crossed = !r.sold && isCrossed(r);
                    return (
                      <PanelRow key={r.customer_id} name={r.customer} sold={r.sold} lines={offeredItems(r)} crossed={crossed} open={openRow === key}
                        soldSince={!r.sold && (r.sold_later || !!offerOf[r.customer_id]?.sold)}
                        onToggle={() => { const open = openRow !== key; setOpenRow(open ? key : ''); if (open) jumpTo(r.customer_id); }}>
                        <PanelButton primary disabled={busy} onClick={() => setYEdit({ id: r.customer_id, lines: r.sold ? r.lines.map(toEditable) : soldFromOffer(r) })}
                          label={`${r.sold ? 'Edit sale' : 'Mark sold'} for ${r.customer}`}>{r.sold ? 'Edit sale' : 'Mark sold'}</PanelButton>
                        {!r.sold && <PanelButton disabled={busy} onClick={() => editOffer(r.customer_id, r.customer, r, yday.date)} label={`Edit offer ${r.customer}`}>Edit</PanelButton>}
                        {r.sold && <PanelButton disabled={busy} label={`Not sold ${r.customer}`}
                          onClick={() => { if (window.confirm(`Mark ${shortName(r.customer)} as not sold on ${shortDate(yday.date)}?`)) savePrevious(r, []); }}>Not sold</PanelButton>}
                        {!r.sold && <PanelButton onClick={() => toggleCross(r)} label={`${crossed ? 'Bring back' : 'Cross out'} ${r.customer}`}>{crossed ? 'Bring back' : 'Cross out'}</PanelButton>}
                      </PanelRow>
                    );
                  })}
                </ul>
              ) : <p className="px-3 text-[12px] text-[#77839a]">No offers on an earlier day.</p>}
            </aside>
          </div>
        </div>
        </div>
      {showIntro && <InstructionsDialog onClose={() => dismissIntro(false)} onPermanent={() => dismissIntro(true)} />}
      {showMyFormats && <MyFormats formats={formats} onClose={() => setShowMyFormats(false)} onError={onError} notify={notify} reload={reload} />}
      {showReview && <ReviewDay offers={todayOffers} me={data.me} serverLead={data.report_lead} today={data.today} scorecard={data.scorecard} target={data.target} companyAverage={data.company_average}
        onClose={() => setShowReview(false)} onError={onError} onEdited={() => reload()} onOpenTargets={() => setShowTarget(true)}
        onConfirmed={() => { setShowReview(false); notify('Today is saved. Thank you.'); reload(); }} />}
      {editCustomer && (
        <Modal title={`Sold · ${shortName(editCustomer.name)}`} onClose={() => setEditing(null)} width="max-w-[760px]">
          <EntryEditor creditDays={creditDays(editCustomer)} customerName={editCustomer.name} lines={drafts[editCustomer.id]?.lines || [emptyLine()]} note="" products={data.products} busy={busyId === editCustomer.id}
            onChange={({ lines }) => setDrafts((d) => ({ ...d, [editCustomer.id]: { lines } }))}
            onSave={() => saveEntry(editCustomer, drafts[editCustomer.id]?.lines || [emptyLine()])}
            onCancel={() => cancelEditor(editCustomer)} />
        </Modal>
      )}
      {yRow && (
        <Modal title={`Sold on ${shortDate(yday.date)} · ${shortName(yRow.customer)}`} onClose={() => setYEdit(null)} width="max-w-[760px]">
          <EntryEditor creditDays={creditDays(data.customers.find((c) => c.id === yRow.customer_id))} customerName={yRow.customer} lines={yEdit.lines} note="" products={data.products} busy={yBusy === yRow.customer_id}
            onChange={({ lines }) => setYEdit({ id: yRow.customer_id, lines })}
            onSave={() => savePrevious(yRow, yEdit.lines)}
            onCancel={() => setYEdit(null)} />
        </Modal>
      )}
      {offerEdit && (
        <Modal title={`Edit offer${offerEdit.date ? ` of ${shortDate(offerEdit.date)}` : ''} · ${shortName(offerEdit.name)}`} onClose={() => setOfferEdit(null)} width="max-w-[760px]">
          <OfferEditor items={offerEdit.items} products={data.products} busy={offerBusy} onChange={(items) => setOfferEdit((o) => ({ ...o, items }))}
            onSave={saveOffer} onCancel={() => setOfferEdit(null)} />
        </Modal>
      )}
      {duesCustomer && (
        <DuesDialog key={duesCustomer.id} customer={duesCustomer} onClose={() => setDuesFor(null)}
          onContinue={() => { setDuesFor(null); setMailFor(duesCustomer.id); }} />
      )}
      {mailCustomer && (
        <EmailOffer customer={mailCustomer} offer={offerOf[mailCustomer.id]} tpl={data.template} user={data.me} products={data.products} formats={formats} columns={COLUMN_LABELS}
          onClose={() => setMailFor(null)} onError={onError}
          onCustomerChanged={() => reload()}
          onMarked={() => { setMailFor(null); notify(`Offered: ${shortName(mailCustomer.name)}`); reload(); }} />
      )}
      {showTarget && <MyBoard data={data} offeredCount={offeredCount} soldCount={soldCount} todayValue={todayValue} onClose={() => { setShowTarget(false); setTimeout(() => searchRef.current?.focus(), 50); }} />}
      {showMeeting && <Modal title="Meetings" onClose={() => setShowMeeting(false)} width="max-w-5xl"><Meetings data={data} onError={onError} notify={notify} reload={reload} /></Modal>}
      {detailsCustomer && (
        <DetailsDialog customer={detailsCustomer} onClose={() => setDetailsFor(null)} onError={onError}
          onSaved={() => { setDetailsFor(null); notify('Saved to customer.'); reload(); }} />
      )}
    </div>
    </div>
  );
}

function ToolGroup({ label, name, children }) {
  return (
    <div role="group" aria-label={name}>
      <div className="mb-1 text-[9.5px] font-bold uppercase tracking-widest text-[#8a96aa]">{label}</div>
      <div className="flex flex-wrap gap-0.5 rounded-[10px] border border-[#e4e9f1] bg-[#f4f6fa] p-0.5">{children}</div>
    </div>
  );
}

function Segment({ on, children, ...rest }) {
  return (
    <button type="button" aria-pressed={on} {...rest}
      className={`flex h-[28px] items-center whitespace-nowrap rounded-[8px] px-3 text-xs font-medium transition-colors ${on ? 'bg-[#315bd6] text-white shadow-sm' : 'text-[#4c5a71] hover:bg-white'}`}>{children}</button>
  );
}

function PanelHead({ title, count, tone, hint }) {
  return (
    <div className="flex shrink-0 items-center justify-between px-3 py-2.5">
      <h3 className="text-[12px] font-semibold text-[#1b2943]">{title}</h3>
      <span className={`rounded-full px-2 py-0.5 text-xs font-bold text-white ${tone}`} title={hint}>{count}</span>
    </div>
  );
}

/* A customer in the Offers Panel: the name until it is expanded, then each chemical and the actions. Several chemicals to one
   customer are several offers, so the name carries the number and each one has its own line. */
function PanelRow({ name, sold, soldSince, crossed, lines, open, onToggle, children }) {
  const items = (lines || []).filter((l) => l.product || l.qty || l.rate);
  const many = items.length > 1;
  const soldItems = items.filter((l) => l.sold).length;
  return (
    <li className={`rounded-lg ${open ? 'my-1 border border-[#d9e2f5] bg-[#f6f9ff]' : many ? 'my-0.5 border border-[#f3d48a] bg-[#fff8e6]' : 'border border-transparent hover:bg-[#f4f6fa]'}`}>
      <button type="button" aria-expanded={open} onClick={onToggle} title={name} className="flex w-full items-center gap-1.5 px-1.5 py-1.5 text-left">
        <svg className={`h-3 w-3 shrink-0 text-[#9aa5b5] transition-transform ${open ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2l4 4-4 4" /></svg>
        <span className={`min-w-0 flex-1 text-[12px] leading-4 ${open ? 'font-semibold' : 'truncate'} ${crossed ? 'text-[#a0aabb] line-through' : 'text-[#1b2943]'}`}>{name}</span>
        {many && <span className="shrink-0 rounded-full bg-[#f59f00] px-1.5 text-[10px] font-bold leading-4 text-white">{items.length} offers</span>}
        {sold && <span className="shrink-0 rounded-full bg-[#e3f5ec] px-1.5 text-[10px] font-semibold leading-4 text-[#1f8a5b]">{many && soldItems < items.length ? `${soldItems} sold` : 'Sold'}</span>}
        {soldSince && <span className="shrink-0 text-[10px] text-[#1f8a5b]">sold since</span>}
      </button>
      {open && (
        <div className="px-2 pb-2 pl-4">
          {items.map((l, i) => (
            <div key={i} className={`mb-1 rounded-md border-l-[3px] px-1.5 py-1 text-[11px] leading-4 text-[#4c5a71] ${l.sold ? 'border-[#1f8a5b] bg-[#e3f5ec]' : 'border-[#315bd6] bg-[#e8efff]'}`}>
              <div className="flex items-center gap-1">
                <b className="min-w-0 flex-1 text-[#1b2943]">{many ? `${i + 1}. ` : ''}{l.product || 'Product not filled'}</b>
                <span className={`shrink-0 text-[9px] font-bold uppercase ${l.sold ? 'text-[#1f8a5b]' : 'text-[#315bd6]'}`}>{l.sold ? 'Sold' : 'Offered'}</span>
              </div>
              {(l.qty || l.rate) && <div>{[l.qty ? `${l.qty} MT` : '', l.rate ? `₹${l.rate}/kg` : ''].filter(Boolean).join(' · ')}</div>}
            </div>
          ))}
          <div className="flex flex-wrap gap-1.5 pt-0.5">{children}</div>
        </div>
      )}
    </li>
  );
}

function PanelButton({ primary, label, children, ...rest }) {
  const tone = primary ? 'bg-[#315bd6] text-white hover:bg-[#2748ad]' : 'border border-[#d5d9e2] bg-white text-[#4c5a71] hover:bg-[#f1f2f5]';
  return <button type="button" aria-label={label} className={`rounded-md px-2 py-1 text-[11px] font-semibold disabled:opacity-50 ${tone}`} {...rest}>{children}</button>;
}

/* Mark sold starts from what was offered. A range or other text in quantity or rate is left for the salesperson to fill. */
function soldFromOffer(entry) {
  const number = (v) => (String(v ?? '').trim() !== '' && Number.isFinite(Number(String(v).replace(/,/g, ''))) ? String(v) : '');
  const lines = offeredItems(entry).filter((x) => x.product || x.qty || x.rate)
    .map((x) => ({ ...emptyLine(), product: x.product || '', qty: number(x.qty), rate: number(x.rate), freight: x.freight || '', deliver: x.from || '' }));
  return lines.length ? lines : [emptyLine()];
}

function OfferEditor({ items, products, busy, onChange, onSave, onCancel }) {
  const set = (i, k, v) => onChange(items.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const label = 'block text-[10px] font-semibold uppercase tracking-wide text-gray-400';
  const input = `${inputCls} !min-h-[30px] !py-1 mt-1`;
  return (
    <div>
      {items.map((it, i) => (
        <div key={i} className="mb-2.5 grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg border border-[#d9e2f5] bg-[#f6f9ff] p-3 sm:grid-cols-6">
          <label className={`${label} col-span-2 sm:col-span-3`}>Product<div className="mt-1"><ProductInput value={it.product} products={products} onChange={(v) => set(i, 'product', v)} /></div></label>
          <label className={label}>Qty (MT)<input className={input} value={it.qty} onChange={(e) => set(i, 'qty', e.target.value)} /></label>
          <label className={label}>Rate (₹/kg)<input className={input} inputMode="decimal" value={it.rate} onChange={(e) => set(i, 'rate', e.target.value)} /></label>
          <label className={label}>Freight<input className={input} value={it.freight} onChange={(e) => set(i, 'freight', e.target.value)} /></label>
          <label className={`${label} col-span-2 sm:col-span-5`}>Dispatch from<input className={input} value={it.from} onChange={(e) => set(i, 'from', e.target.value)} /></label>
          {items.length > 1 && <div className="flex items-end justify-end"><button className={`${btnGhost} !min-h-[30px]`} onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label={`Remove product ${i + 1}`}>×</button></div>}
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button className="text-[12px] text-[#315bd6]" onClick={() => onChange([...items, { product: '', qty: '', rate: '', freight: '', from: '' }])}>+ Another product</button>
        <div className="flex gap-2">
          <button className={btnGhost} onClick={onCancel}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={onSave}>{busy ? 'Saving…' : 'Save offer'}</button>
        </div>
      </div>
      <p className="mt-2 text-[11px] text-[#77839a]">This corrects your record of the offer. It does not send a new email.</p>
    </div>
  );
}

function toEditable(l) {
  return { product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || '', pay: l.pay || '', freight: l.freight || '', notes: l.notes || '' };
}

function cleanLine(l) {
  return { product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || '', pay: l.pay || '', freight: l.freight || '', notes: l.notes || '' };
}

function CustomerRow({ c, entry, busy, editing, draftLines, onOffered, onSold, onEmail, onDetails, onDeal, level, onStars, formats, onEditorChange, onSave, onCancel, products, savingEditor, focused, onClick }) {
  const sold = !!entry?.sold;
  return (
    <>
      <tr id={`cust-${c.id}`} tabIndex={-1} onClick={onClick} className={`align-middle cursor-pointer focus:outline-none ${focused ? 'ring-2 ring-inset ring-[#315bd6]' : ''} ${sold ? 'bg-[#dcf3e5]' : entry ? 'bg-[#dbe8ff]' : c.active === false ? 'bg-[#fdeaea]' : 'bg-white'}`}>
        <td className="px-2 py-2 text-center">
          <FlagButton level={level} name={c.name} onClick={onStars} data-stars />
        </td>
        <td className="px-3 py-2">
          <div className="flex items-start gap-2.5">
            <span className="sr-only">{sold ? 'Sold today' : entry ? 'Offered today' : 'Not offered today'}</span>
            <div className="min-w-0">
          <div className="font-medium text-[#1b2943] flex items-center gap-1.5">{c.name} {c.active === false && <span className="ml-1 rounded-full border border-[#d5d9e2] bg-[#f3f4f7] px-1.5 py-0.5 align-middle text-[10px] font-normal text-[#77839a]" title="Not active in the Customer Master">Not active</span>}
              {(entry?.offer_count || 0) > 1 && <span className="shrink-0 whitespace-nowrap rounded-full bg-[#f59f00] px-1.5 py-0.5 text-[10px] font-bold text-white" title={offeredItems(entry).map((i) => i.product).filter(Boolean).join(', ')}>{entry.offer_count} offers</span>}</div>
          {(c.bought || []).length > 0 && <div className="text-[9px] italic leading-3 text-[#8a96aa]">{c.bought.slice(0, 3).join(' · ')}</div>}
            </div>
          </div>
        </td>
        <td className="px-3 py-2 text-right tabular-nums">{daysAgoText(c.days_offer)}{c.last_offer && c.days_offer !== null && c.days_offer > 0 && <div className="text-xs text-[#9aa5b5]">{shortDate(c.last_offer)}</div>}</td>
        <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap text-[12px] font-semibold leading-4">
          <div className="text-[#c0392b]" title="Credit limit">{rupees(c.credit_limit)}</div>
          <div className="text-[#7c3aed]" title="Expo (open outstanding)">{rupees(c.exposure)}</div>
        </td>
        <td className="px-3 py-2 text-center">
          <button id={`email-btn-${c.id}`} className={`rounded-[9px] border px-2 py-1 text-sm ${!c.email_to ? 'opacity-60' : ''}`} onClick={onEmail} aria-label={`Email offer to ${c.name}`} title="Email offer (Enter)">✉</button>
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
                  <div key={ev.id} className="max-w-[190px] truncate text-[10.5px] leading-3 text-[#4c5a71]" title={ev.subject || ''}>{ev.sent_at}{fmt ? ` · ${fmt}` : ''}{what ? ` · ${what}` : ''}</div>
                );
              })}
            </div>
          )}
        </td>
        <td className="px-3 py-2 text-center">
          <button disabled={busy} onClick={onSold} aria-label={`Sold ${c.name}`}
            id={`sold-btn-${c.id}`} className={`rounded-[9px] px-2.5 py-1 text-xs ${sold ? 'bg-[#1f8a5b] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>
            {sold ? '✓ Sold' : 'Sold'}
          </button>
        </td>
        <td className="px-3 py-2 text-center"><button id={`edit-btn-${c.id}`} onClick={onDetails} className="rounded-[9px] border px-2 py-1 text-xs border-[#315bd6] text-[#315bd6]">Edit</button></td>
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