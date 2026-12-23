'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { salesApi } from './api';
import ProductInput from './ProductInput';
import PlaceInput from './PlaceInput';
import PayInput from './PayInput';
import { Modal, inputCls, labelCls, btnPrimary, btnGhost } from './Dialogs';
import { inputFields, markedToHtml } from './offerFormats';
import { COLUMN_LABELS } from './defaultFormats';
import { buildEmail, buildEml, downloadEml, phoneLinks, wholeEmailText, copyRich, markedToHtml as emailHtml } from './email';
import { shortName, shortDate, isPhone, timeHasPassed, time12, todayIsoLocal, densityFor } from './util';

const VALID_KEY = 'c9-sales-validity';
const OFFER_FORMAT_ORDER = ['bt', 'delivered', 'exworks', 'cipla', 'direct'];
function loadValidity() {
  try { return JSON.parse(localStorage.getItem(VALID_KEY)) || { mode: 'hours', hours: '4', time: '18:00' }; } catch { return { mode: 'hours', hours: '4', time: '18:00' }; }
}

/* Shows the email as it will look: styled text, real tables, typed values highlighted, empty boxes as red [brackets]. */
export function Marked({ text }) {
  return <div className="text-sm leading-6" dangerouslySetInnerHTML={{ __html: markedToHtml(text, true) }} />;
}

export default function EmailOffer({ customer, offer, tpl, user, products, formats: formatsProp = [], columns: columnsProp = {}, withdraw = false, eventId = null, eventItems = null, entryDate = null, onMarked, onClose, onError, onCustomerChanged }) {
  const todayIso = todayIsoLocal();
  const formats = formatsProp;
  const columns = Object.keys(columnsProp).length ? columnsProp : COLUMN_LABELS;
  const phone = isPhone();
  const savedLines = offer?.lines || [];
  const seed = savedLines.length ? savedLines : [{}];
  const blank = { product: '', qty: '', rate: '', tanker: '', location: '', city: '', freight: '', from: '', note: '', delivery: '', density: '' };
  // withdrawing one offer: start from what that offer said, so the withdrawal mail names the same products
  const startItems = withdraw && eventItems?.length ? eventItems.map((l) => ({ ...blank, ...l })) : null;
  const [step, setStep] = useState('form');
  const [section, setSection] = useState('formats');   // keyboard section: formats | products | details | validity
  const formRef = useRef(null);
  const [form, setForm] = useState({
    items: startItems || seed.map((l) => ({ product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', tanker: '', location: '', city: '', freight: '', from: '', note: '', delivery: '', density: '' })),
    extra: {},
    deliverTo: '',
    deliver: seed[0]?.deliver || customer.deliver_from || '',
    pay: seed[0]?.pay || customer.payment_terms || (/^advance$/i.test(customer.master_terms || '') ? 'A' : customer.master_terms) || '',
    freight: seed[0]?.freight || '',
    contact: customer.contact_name || 'Sir/Madam',
    notes: '',
    dealType: offer?.quote?.deal_type || '',
    delivery: '',
    reason: '',
    withdraw,
    offeredAt: entryDate ? `on ${shortDate(entryDate)}` : offer?.quote?.validity ? '' : 'earlier today',
  });
  // Keep the five customer-facing formats in the exact order used by the offer workflow.
  const offerFormats = formats
    .filter((f) => f.kind === 'offer' && OFFER_FORMAT_ORDER.includes(f.key))
    .sort((a, b) => OFFER_FORMAT_ORDER.indexOf(a.key) - OFFER_FORMAT_ORDER.indexOf(b.key));
  const withdrawFormats = formats.filter((f) => f.kind === 'withdraw');
  const format = withdraw
    ? (withdrawFormats.find((f) => f.key === form.wdKey) || withdrawFormats[0] || null)
    : (offerFormats.find((f) => f.key === form.dealType) || offerFormats[0] || null);
  const uses = (col) => (format?.columns || []).includes(col);
  const usesToken = (t) => new RegExp(`\\{\\{${t}(_UPPER)?\\}\\}`).test(`${format?.subject || ''}${format?.body || ''}${format?.caption || ''}`);
  const perKgFreight = format?.key === 'bt' || usesToken('ITEM_FREIGHT');
  const extraFields = useMemo(() => inputFields(format), [format]);
  const [validity, setValidity] = useState(loadValidity);
  const [editing, setEditing] = useState(false);
  const [emails, setEmails] = useState({ to: customer.email_to || '', cc: customer.email_cc || '' });
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const previewActionsRef = useRef(null);
  const editToRef = useRef(null);
  // Always start on the five format tabs, even when this customer has no saved email address.
  useEffect(() => {
    if (step !== 'form' || withdraw || !offerFormats.length) return undefined;
    const timer = setTimeout(() => {
      const first = document.getElementById(`fmt-${offerFormats[0].key}`);
      first?.focus();
      setSection('formats');
    }, 80);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, withdraw]);


  const setItem = (i, k, v) => setForm((f) => ({ ...f, items: f.items.map((x, j) => (j === i ? { ...x, [k]: v } : x)) }));
  const addItem = () => setForm((f) => ({ ...f, items: [...f.items, { product: '', qty: '', rate: '', tanker: '', location: '', city: '', freight: '', from: '', note: '', delivery: '', density: '' }] }));
  const removeItem = (i) => setForm((f) => ({ ...f, items: f.items.filter((_, j) => j !== i) }));
  const saveValidity = (v) => { setValidity(v); try { localStorage.setItem(VALID_KEY, JSON.stringify(v)); } catch { /* private mode */ } };

  const splitAddrs = (v) => String(v || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  // CC: the customer's CC list, the template CC and the salesman himself, once each.
  const cc = [...new Map([...splitAddrs(emails.cc), ...splitAddrs(tpl.cc), ...splitAddrs(user.email)].map((a) => [a.toLowerCase(), a])).values()].join(', ');
  const email = useMemo(() => buildEmail({
    tpl, customer: { ...customer, signature: customer.signature }, form: { ...form, format, columns }, user, validity, todayIso, products,
  }), [tpl, customer, form, format, columns, user, validity, todayIso, products]);
  const to = emails.to;
  const blanks = email.blanks;
  const passed = timeHasPassed(validity);

  async function mark(channel) {
    if (withdraw) {
      await salesApi(`/customers/${customer.id}/offer-withdraw`, {
        method: 'POST', body: { to, cc, subject: email.subject, reason: form.reason, channel, event_id: eventId, entry_date: entryDate },
      });
    } else {
      await salesApi(`/customers/${customer.id}/offer-email`, {
        method: 'POST',
        body: {
          items: form.items, to, cc, subject: email.subject, validity: email.valid, channel, deal_type: format?.key || form.dealType,
        },
      });
    }
    onMarked();
  }

  async function downloadDraft() {
    setBusy(true);
    try {
      const toHeader = splitAddrs(to).map((a) => `"${customer.name.replace(/["\\]/g, '')}" <${a}>`).join(', ');
      const eml = buildEml({ to: toHeader, cc, subject: email.subject, text: email.text, marked: email.marked });
      const safe = `${shortName(customer.name)} - ${todayIso}`.replace(/[\\/:*?"<>|]/g, '');
      downloadEml(`${withdraw ? 'Offer withdrawn' : 'Offer'} - ${safe}.eml`, eml);
      await mark('draft-download');
    } catch (e) { onError(e.message); } finally { setBusy(false); }
  }

  async function copyEmail(what) {
    const ok = what === 'subject'
      ? await copyRich({ html: email.subject.replace(/&/g, '&amp;').replace(/</g, '&lt;'), text: email.subject })
      : await copyRich({ html: emailHtml(email.marked), text: email.text });
    setCopied(ok ? what : 'failed');
    setTimeout(() => setCopied(''), 2000);
    if (ok && what !== 'subject' && withdraw) {              // copying the withdrawal mail withdraws the offer: the customer is unticked
      try { await mark('copy'); } catch (e) { onError(e.message); }
    } else if (ok && what !== 'subject') {           // copying the mail counts as sending the offer: the customer turns blue, the window stays open
      try {
        await salesApi(`/customers/${customer.id}/offer-email`, { method: 'POST', body: {
          items: form.items, to, cc, subject: email.subject, validity: email.valid, channel: 'copy', deal_type: format?.key || form.dealType } });
        onCustomerChanged?.();
      } catch (e) { onError(e.message); }
    }
  }

  async function saveEmails() {
    setBusy(true);
    try {
      await salesApi(`/customers/${customer.id}/details`, { method: 'PATCH', body: {
        to: emails.to, cc: emails.cc, contact: form.contact, pay: form.pay, deliver: form.deliver,
        signature: customer.signature || '',
      } });
      setEditing(false);
      onCustomerChanged();
    } catch (e) { onError(e.message); } finally { setBusy(false); }
  }

  const links = phoneLinks({ to, cc, subject: email.subject, text: email.text });
  useEffect(() => { if (step !== 'check') return; const t = setTimeout(() => previewActionsRef.current?.querySelector('button:not([disabled])')?.focus(), 60); return () => clearTimeout(t); }, [step]);

  if (step === 'form') {
    const ci = `${inputCls} !min-h-[30px] !py-1`;          // compact inputs and labels so the whole form fits without scrolling
    const lc = `${labelCls} !mb-1.5`;
    const perProductFrom = usesToken('ITEM_FROM') || form.items.length > 1;   // several products are usually dispatched from different places, so each row asks for its own
    const extraRow = perKgFreight || uses('tanker') || uses('location') || uses('delivered_ltr') || uses('freight_ltr') || perProductFrom || usesToken('ITEM_DELIVERY') || /\{\{ITEM(_NOTE)?\}\}/.test(format?.body || '');
    return (
      <Modal title={`${withdraw ? 'Withdraw offer' : 'Email offer'} · ${shortName(customer.name)}`} onClose={onClose} width="max-w-[940px]">
        <div ref={formRef} onKeyDown={(e) => {
          const active = document.activeElement;
          const fmtKeys = offerFormats.map((f) => f.key);
          const activeFormat = fmtKeys.find((key) => active?.id === `fmt-${key}`);
          const sectionNode = active?.closest('[data-section]');
          const currentSection = sectionNode?.getAttribute('data-section');
          const selectors = {
            products: '[data-section="products"] input:not([disabled]), [data-section="products"] select:not([disabled]), [data-section="products"] button:not([disabled])',
            details: '[data-section="details"] input:not([disabled]), [data-section="details"] select:not([disabled]), [data-section="details"] button:not([disabled])',
            validity: '[data-section="validity"] input:not([disabled]), [data-section="validity"] select:not([disabled]), [data-section="validity"] button:not([disabled])',
          };
          const moveTo = (name, selector) => {
            setSection(name);
            requestAnimationFrame(() => formRef.current?.querySelector(selector)?.focus());
          };
          const focusNext = (name) => {
            const items = [...(formRef.current?.querySelectorAll(selectors[name]) || [])]
              .filter((el) => el.tabIndex >= 0 && !el.disabled && !el.closest('[aria-hidden="true"]'));
            const index = items.indexOf(active);
            if (index >= 0 && index < items.length - 1) {
              setSection(name);
              items[index + 1]?.focus();
            } else {
              document.getElementById('preview-btn')?.focus();
            }
          };

          // The five format tabs form a closed keyboard loop. Enter confirms the focused format.
          if (activeFormat && e.key === 'Tab') {
            e.preventDefault();
            const index = fmtKeys.indexOf(activeFormat);
            const next = e.shiftKey ? (index - 1 + fmtKeys.length) % fmtKeys.length : (index + 1) % fmtKeys.length;
            const target = document.getElementById(`fmt-${fmtKeys[next]}`);
            target?.focus();
            target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
            return;
          }
          if (activeFormat && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
            e.preventDefault();
            const index = fmtKeys.indexOf(activeFormat);
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? fmtKeys.length - 1
              : e.key === 'ArrowLeft' ? (index - 1 + fmtKeys.length) % fmtKeys.length
              : (index + 1) % fmtKeys.length;
            const target = document.getElementById(`fmt-${fmtKeys[next]}`);
            target?.focus();
            target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
            return;
          }
          if (activeFormat && e.key === 'Enter') {
            e.preventDefault();
            setForm((f) => ({ ...f, dealType: activeFormat }));
            moveTo('products', '[data-section="products"] input, [data-section="products"] select');
            return;
          }

          // Payment-term buttons must select the term and let PayInput focus its Days field.
          // Do not let the generic Enter handler jump to Offer Validity afterwards.
          if (currentSection === 'details' && active?.matches?.('[data-pay-type]') && e.key === 'Enter') {
            e.preventDefault();
            active.click();
            return;
          }

          // Tab walks forward through the active section. The end of Delivery goes
          // straight to Preview email (Offer Validity remains mouse-accessible).
          if (['products', 'details', 'validity'].includes(currentSection) && e.key === 'Tab') {
            const items = [...(formRef.current?.querySelectorAll(selectors[currentSection]) || [])]
              .filter((el) => el.tabIndex >= 0 && !el.disabled && !el.closest('[aria-hidden="true"]'));
            if (items.length) {
              e.preventDefault();
              const index = items.indexOf(active);
              if (e.shiftKey) {
                items[index <= 0 ? items.length - 1 : index - 1]?.focus();
              } else if (index >= 0 && index < items.length - 1) {
                items[index + 1]?.focus();
              } else if (currentSection === 'details' || currentSection === 'validity') {
                document.getElementById('preview-btn')?.focus();
              } else {
                items[0]?.focus();
              }
            }
            return;
          }
          if (['products', 'details', 'validity'].includes(currentSection) && e.key === 'Enter') {
            e.preventDefault();
            if (active?.tagName === 'BUTTON') active.click();
            if (currentSection === 'products') {
              moveTo('details', '[data-section="details"] input, [data-section="details"] select, [data-section="details"] button');
            } else if (currentSection === 'details') {
              // Enter from Days (or any other delivery field) advances one field at a time.
              focusNext('details');
            } else {
              document.getElementById('preview-btn')?.focus();
            }
          }
        }}>
        {!withdraw && (
          <div className="mb-2">
            <div className="mb-1 flex items-center gap-2"><span className="text-[9px] font-bold uppercase tracking-widest text-[#9aa5b5]">① Format</span><span className="text-[9px] text-[#9aa5b5]">{section === 'formats' ? '— Tab / ← → to browse · Enter to continue' : ''}</span></div>
            {!offerFormats.length && <p role="alert" className="mb-2 rounded-[9px] bg-[#fdf1f1] p-2 text-sm text-[#a23f3f]">No offer format is available. Ask an admin to show or add one in Offers &gt; Offer formats.</p>}
            <div data-section="formats" className="flex flex-wrap items-center border-b border-[#e0ddd4]" role="radiogroup" aria-label="Offer format">
              {offerFormats.map((d) => (
                <button key={d.key} id={`fmt-${d.key}`} type="button" role="radio" aria-checked={format?.key === d.key} title={d.hint}
                  onClick={() => { setForm((f) => ({ ...f, dealType: d.key })); setSection('formats'); }}
                  className={`border-b-2 px-3 py-1.5 text-[12px] font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-[#315bd6] focus:ring-offset-1 ${format?.key === d.key ? 'border-[#1b4f99] bg-[#eaf1ff] text-[#123d83] font-bold shadow-[inset_0_-2px_0_#1b4f99]' : 'border-transparent text-gray-500 hover:bg-[#f3f6fc] hover:text-gray-800'}`}>
                  {d.name}
                </button>
              ))}
              {format?.hint && <span className="ml-auto hidden max-w-[320px] truncate pl-3 text-[10.5px] text-gray-400 md:block" title={format.hint}>{format.hint}</span>}
            </div>
          </div>
        )}
        {withdraw && withdrawFormats.length > 1 && (
          <label className={lc}>Withdrawal format
            <select className={ci} value={format?.key || ''} onChange={(e) => setForm({ ...form, wdKey: e.target.value })}>{withdrawFormats.map((f) => <option key={f.key} value={f.key}>{f.name}</option>)}</select>
          </label>
        )}
        {withdraw && (
          <label className={lc}>Reason (optional, goes in the email)
            <input className={ci} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. stock no longer available" />
          </label>
        )}
        <div data-section="products">
          <div className="mb-1 flex items-center gap-2"><span className="text-[9px] font-bold uppercase tracking-widest text-[#9aa5b5]">② Products</span><span className="text-[9px] text-[#9aa5b5]">{section === 'products' ? '— Tab through fields · Enter when done' : ''}</span></div>
        {form.items.map((it, i) => (
          <div key={i} className="mb-0.5 grid grid-cols-2 gap-x-3 sm:grid-cols-12">
            <label className={`${lc} col-span-2 ${extraRow ? 'sm:col-span-5' : 'sm:col-span-6'}`}>{i ? `Product ${i + 1}` : 'Product (name or code)'}
              <ProductInput value={it.product} products={products} onChange={(v) => setItem(i, 'product', v)} placeholder="Type a few letters, Tab to pick" data-prod />
            </label>
            <label className={`${lc} sm:col-span-2`}>Quantity (MT / range)<input className={ci} value={it.qty} onChange={(e) => setItem(i, 'qty', e.target.value)} /></label>
            <label className={`${lc} sm:col-span-2`}>Price (₹/kg)<input className={ci} inputMode="decimal" value={it.rate} onChange={(e) => setItem(i, 'rate', e.target.value)} /></label>
            <label className={`${lc} col-span-2 sm:col-span-3`}>Dispatch point (Ex-port)<PlaceInput value={it.from} onChange={(v) => setItem(i, 'from', v)} placeholder={form.deliver || 'e.g. Kandla'} label="Ex-port / dispatch point" /></label>
            {uses('tanker') && <label className={`${lc} sm:col-span-2`}>Tanker size<input className={ci} value={it.tanker} onChange={(e) => setItem(i, 'tanker', e.target.value)} placeholder="16 MT" /></label>}
            {uses('location') && <label className={`${lc} sm:col-span-3`}>Location (depot code)<input className={ci} value={it.location} onChange={(e) => setItem(i, 'location', e.target.value)} placeholder="e.g. BNG, KKB-D-22" /></label>}
            {uses('delivered_ltr') && <label className={`${lc} sm:col-span-3`}>Delivered to (city)<input className={ci} value={it.city} onChange={(e) => setItem(i, 'city', e.target.value)} placeholder="e.g. Bangalore" /></label>}
            {perKgFreight && !uses('freight_ltr') && <label className={`${lc} sm:col-span-2`}>Freight (₹/kg)<input className={ci} inputMode="decimal" value={it.freight} onChange={(e) => setItem(i, 'freight', e.target.value)} placeholder="Transport" /></label>}
            {uses('freight_ltr') && <label className={`${lc} sm:col-span-2`}>Freight (₹/kg)<input className={ci} inputMode="decimal" value={it.freight} onChange={(e) => setItem(i, 'freight', e.target.value)} /></label>}
            {(uses('basic_ltr') || uses('delivered_ltr') || uses('freight_ltr')) && <label className={`${lc} sm:col-span-2`}>Density (kg/ltr)<input className={ci} inputMode="decimal" value={it.density} onChange={(e) => setItem(i, 'density', e.target.value)} placeholder={densityFor(it.product) ?? 'needed'} title="Rate and freight are typed per KG and shown per litre (× density)" /></label>}
            {usesToken('ITEM_DELIVERY') && <label className={`${lc} col-span-2 sm:col-span-5`}>Delivery (this product)<input className={ci} value={it.delivery} onChange={(e) => setItem(i, 'delivery', e.target.value)} placeholder={form.delivery || String(format?.delivery || '').replace(/\{\{[^}]*\}\}/g, '').replace(/\(\s*\)/g, '').trim() || 'blank = format default'} /></label>}
            <label className={`${lc} col-span-2 ${i > 0 ? 'sm:col-span-11' : 'sm:col-span-12'}`}>Note on this product (optional)<input className={ci} value={it.note} onChange={(e) => setItem(i, 'note', e.target.value)} placeholder="Optional product-specific note" /></label>
            {i > 0 && <div className="flex items-end pb-1.5 sm:col-span-1"><button className={`${btnGhost} !min-h-[30px]`} onClick={() => removeItem(i)} aria-label={`Remove product ${i + 1}`}>×</button></div>}
          </div>
        ))}
        </div>{/* end products section */}
        <button className="mb-2 text-[12px] text-[#315bd6]" tabIndex={-1} onClick={addItem}>+ Add another product</button>
        {!withdraw && (<>
          <div className="mb-1 mt-1 flex items-center gap-2"><span className="text-[9px] font-bold uppercase tracking-widest text-[#9aa5b5]">③ Delivery</span><span className="text-[9px] text-[#9aa5b5]">{section === 'details' ? '— Tab through fields' : ''}</span></div>
          <div data-section="details" className="grid grid-cols-1 gap-x-3 sm:grid-cols-3">
            {!perProductFrom && (
              <label className={lc}>Location from
                <PlaceInput value={form.deliver} onChange={(v) => setForm((f) => ({ ...f, deliver: v }))} extra={[customer.deliver_from]} label="Location from" />
              </label>
            )}
            {(uses('loc_to') || usesToken('LOCATION_TO')) && (
              <label className={lc}>Location to
                <PlaceInput value={form.deliverTo} onChange={(v) => setForm((f) => ({ ...f, deliverTo: v }))} extra={[customer.deliver_from]} placeholder="Buyer plant, e.g. Vizag" label="Location to" />
              </label>
            )}
            <div className={`${lc} sm:col-span-2`}>Payment terms
              <PayInput value={form.pay} onChange={(v) => setForm((f) => ({ ...f, pay: v }))} />
            </div>
            <label className={lc}>Delivery (all products)<input className={ci} value={form.delivery} onChange={(e) => setForm({ ...form, delivery: e.target.value })} placeholder={String(format?.delivery || '').includes('{{') ? '' : (format?.delivery || '')} /></label>
            {extraFields.map((x) => (
              <label key={x.label} className={lc}>{x.label}
                <input className={ci} value={form.extra[x.label] ?? ''} placeholder={x.def} onChange={(e) => setForm({ ...form, extra: { ...form.extra, [x.label]: e.target.value } })} />
              </label>
            ))}
            <label className={`${lc} sm:col-span-3`}>Extra note (optional)<input className={ci} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
          </div>
        </>
        )}
        <div className="mb-1 flex items-center gap-2"><span className="text-[9px] font-bold uppercase tracking-widest text-[#9aa5b5]">④ Offer validity</span><span className="text-[9px] text-[#9aa5b5]">{section === 'validity' ? '— Tab through options' : ''}</span></div>
        <div data-section="validity" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-[#e4e9f1] px-3 py-2">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Offer valid</span>
          <button className={`${validity.mode === 'hours' ? btnPrimary : btnGhost} !min-h-[28px] !px-2.5`} onClick={() => saveValidity({ ...validity, mode: 'hours' })}>Hours</button>
          <button className={`${validity.mode === 'time' ? btnPrimary : btnGhost} !min-h-[28px] !px-2.5`} onClick={() => saveValidity({ ...validity, mode: 'time' })}>Till a time today</button>
          {validity.mode === 'time'
            ? <input type="time" className={`${ci} !w-32`} value={validity.time} onChange={(e) => saveValidity({ ...validity, time: e.target.value })} />
            : <input inputMode="numeric" className={`${ci} !w-16`} value={validity.hours} onChange={(e) => saveValidity({ ...validity, hours: e.target.value })} aria-label="Hours" />}
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-[#4c5a71]">{email.valid}</span>
        </div>
        </div>{/* end formRef */}
        {/* EMAIL — always last, no tab, just clickable ─── */}
        <div className="mt-2 rounded-lg border border-[#cfd9ee] bg-[#f6f9ff] px-3 py-2">
          {!to.trim() ? (
            <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
              <label className={lc}>To (email IDs, comma separated)
                <input id="email-to-field" tabIndex={-1} className={`${ci} !border-[#e0a3a3] !bg-[#fff8f8]`} value={emails.to} placeholder="buyer@company.com, purchase@company.com" autoComplete="off"
                  onChange={(e) => setEmails({ ...emails, to: e.target.value })} />
              </label>
              <label className={lc}>CC (you are added automatically)
                <input tabIndex={-1} className={ci} value={emails.cc} placeholder="optional" autoComplete="off" onChange={(e) => setEmails({ ...emails, cc: e.target.value })} />
              </label>
              <p className="col-span-2 text-[10.5px] text-[#a23f3f]">No email ID for this customer yet. Add one for this preview, then use Change emails to save it to the customer.</p>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-[11.5px] text-[#4c5a71]">
              <span className="font-semibold text-[#1b2943]">To:</span>
              <span className="truncate">{to}</span>
              {cc && <><span className="text-[#c5cddc]">|</span><span className="font-semibold text-[#1b2943]">CC:</span><span className="truncate max-w-[200px]">{cc}</span></>}
              <button tabIndex={-1} className="ml-auto shrink-0 text-[11px] text-[#315bd6] underline" onClick={() => setEmails({ ...emails, to: '' })}>Change</button>
            </div>
          )}
        </div>
        <div className="mt-2 flex justify-end gap-2">
          <button className={btnGhost} onClick={onClose}>Close</button>
          {withdraw && <button className={`${btnGhost} !text-[#c0392b]`} disabled={busy} title="Unticks the offer without sending a withdrawal mail"
            onClick={async () => { setBusy(true); try { await mark('no-email'); } catch (e) { onError(e.message); } finally { setBusy(false); } }}>Withdraw without email</button>}
          <button id="preview-btn" className={btnPrimary} onKeyDown={(e) => { if (e.key === 'Tab') { e.preventDefault(); if (e.shiftKey) { const items = [...(formRef.current?.querySelectorAll('[data-section="validity"] button, [data-section="validity"] input') || [])].filter((el) => el.tabIndex >= 0); items[items.length - 1]?.focus(); } else { const first = offerFormats[0]; if (first) { setSection('formats'); document.getElementById(`fmt-${first.key}`)?.focus(); } } } }} onClick={() => setStep('check')}>Preview email</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Preview email · ${shortName(customer.name)}`} onClose={onClose} width="max-w-[980px]">
      {editing ? (
        <div className="mb-3 rounded-[10px] border border-[#e4e9f1] p-3">
          <label className={labelCls}>Contact name<input className={inputCls} value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} /></label>
          <label className={labelCls}>To (emails, comma separated)<input ref={editToRef} className={inputCls} value={emails.to} onChange={(e) => setEmails({ ...emails, to: e.target.value })} /></label>
          <label className={labelCls}>CC (emails, comma separated)<input className={inputCls} value={emails.cc} onChange={(e) => setEmails({ ...emails, cc: e.target.value })} /></label>
          <div className="flex justify-end"><button className={btnPrimary} disabled={busy} onClick={saveEmails}>Done</button></div>
        </div>
      ) : (
        <div className="mb-3 space-y-1 text-sm">
          <div><span className="inline-block w-16 text-[#77839a]">To</span> {to ? <><b>{customer.name}</b> &lt;{to}&gt;</> : <span className="text-[#c0392b]">No email yet. Press Change emails or add it in Master data &gt; Customer Directory.</span>}</div>
          <div><span className="inline-block w-16 text-[#77839a]">CC</span> {cc || '—'}</div>
          {/* Quick actions: Download, Copy, Copy Subject — at the top for fast access */}
          <div ref={previewActionsRef} onKeyDown={(e) => {
            if (e.key !== 'Tab') return;
            const items = [...(previewActionsRef.current?.querySelectorAll('button:not([disabled])') || [])];
            if (!items.length) return;
            const i = items.indexOf(document.activeElement);
            const n = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i < 0 || i === items.length - 1 ? 0 : i + 1);
            e.preventDefault(); items[n]?.focus();
          }} className="mb-2 flex flex-wrap gap-2">
            <button className={btnGhost} disabled={busy} onClick={downloadDraft} title="Download as .eml to open in Outlook">⬇ Download</button>
            <button className={btnGhost} onClick={() => copyEmail('body')}>{copied === 'body' ? '✓ Copied' : '⎘ Copy email'}</button>
            <button className={btnGhost} onClick={async () => { const ok = await copyRich({ html: `<b>${email.subject.replace(/&/g,'&amp;').replace(/</g,'&lt;')}</b>`, text: email.subject }); setCopied(ok ? 'subj' : 'failed'); setTimeout(() => setCopied(''), 2000); }}>{copied === 'subj' ? '✓ Copied' : '⎘ Copy subject'}</button>
          </div>
          <div><span className="inline-block w-16 text-[#77839a]">Subject</span> <b>{email.subject}</b></div>
        </div>
      )}
      <div className="max-h-[60vh] overflow-auto rounded-[10px] border border-[#e4e9f1] bg-[#f8f9fb] p-4 text-sm leading-6">
        <Marked text={email.marked} />
      </div>
      {blanks.length > 0 && (
        <p role="alert" className="mt-3 rounded-[9px] bg-[#fdf1f1] p-3 text-sm text-[#a23f3f]">Left blank: <b>{blanks.join(', ')}</b>. The email shows it in [brackets]. Press ← Change details to fill it in.</p>
      )}
      {passed && (
        <p role="alert" className="mt-3 rounded-[9px] bg-[#fff8ea] p-3 text-sm text-[#8a5a10]">{time12(validity.time)} has already passed today. Press ← Change details to pick a later time.</p>
      )}
      <p className="mt-3 text-xs text-[#77839a]">Words in <b><i>bold italics</i></b> come from your offer boxes. {!editing && <button className="text-[#315bd6]" onClick={() => { setEditing(true); requestAnimationFrame(() => editToRef.current?.focus()); }}>Change emails or contact name</button>}</p>

      {phone ? (
        <div className="mt-4 space-y-2">
          <p className="text-sm text-[#4c5a71]">Open in Outlook: a new email opens with To, CC, subject and text filled in. Check it and press Send. This also ticks <b>Offered</b>. Phones show the email without bold.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <a className={btnPrimary} href={links.outlook} target="_blank" rel="noopener noreferrer" onClick={() => mark('phone-outlook')}>Open in Outlook</a>
            <a className={btnGhost} href={links.mailto} target="_blank" rel="noopener noreferrer" onClick={() => mark('phone-mailto')}>Other email app</a>
            <button className={btnGhost} disabled={busy || !to} onClick={downloadDraft}>Download .eml</button>
            <button className={btnGhost} onClick={() => copyEmail('body')}>{copied === 'body' ? 'Copied ✓' : 'Copy email'}</button>
            <button className={btnGhost} onClick={() => navigator.clipboard?.writeText(wholeEmailText({ to, cc, subject: email.subject, text: email.text }))}>Copy whole email</button>
            <button className={btnGhost} onClick={() => setStep('form')}>← Change details</button>
          </div>
          {links.android && <p className="text-xs text-[#77839a]">On Android, if the phone asks which app to use, pick Outlook and tap Always.</p>}
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-[#77839a]">Download saves the email as an .eml draft addressed to the company, with you in CC. Open the file and Outlook shows it ready to send. It ticks <b>Offered</b>, and so does Copy email. You can offer the same customer again later; every offer is kept and can be withdrawn on its own.</p>
          <div className="flex flex-wrap gap-2">
            <button className={btnGhost} onClick={() => setStep('form')}>← Change details</button>
            <button className={btnGhost} onClick={() => copyEmail('subject')}>{copied === 'subject' ? 'Copied ✓' : 'Copy subject'}</button>
            <button className={btnGhost} onClick={() => copyEmail('body')} title="Copies the email with its formatting, ready to paste into Outlook">{copied === 'body' ? 'Copied ✓' : copied === 'failed' ? 'Copy blocked' : 'Copy email'}</button>
            <button className={btnPrimary} disabled={busy || !to} onClick={downloadDraft}>{busy ? 'Saving…' : withdraw ? 'Download withdrawal .eml' : 'Download .eml'}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
