'use client';
import { useMemo, useState } from 'react';
import { salesApi } from './api';
import { Modal, inputCls, labelCls, btnPrimary, btnGhost } from './Dialogs';
import { buildEmail, buildEml, downloadEml, phoneLinks, wholeEmailText, OPEN, CLOSE } from './email';
import { shortName, isPhone, timeHasPassed, time12, todayIsoLocal } from './util';

const VALID_KEY = 'c9-sales-validity';
function loadValidity() {
  try { return JSON.parse(localStorage.getItem(VALID_KEY)) || { mode: 'hours', hours: '4', time: '18:00' }; } catch { return { mode: 'hours', hours: '4', time: '18:00' }; }
}

/* Shows the email: typed values in bold italics, empty boxes as red [brackets]. */
function Marked({ text }) {
  const parts = String(text).split(new RegExp(`(${OPEN}[\\s\\S]*?${CLOSE})`, 'g'));
  return parts.map((p, i) => {
    if (p.startsWith(OPEN)) {
      return <b key={i} className="text-[#1b3c8c]"><i>{p.slice(1, -1)}</i></b>;
    }
    return <span key={i}>{p.split(/(\[[^\]]+\])/g).map((q, j) => (
      /^\[[^\]]+\]$/.test(q) ? <span key={j} className="font-medium text-[#c0392b]">{q}</span> : <span key={j}>{q}</span>
    ))}</span>;
  });
}

export default function EmailOffer({ customer, offer, tpl, user, products, onMarked, onClose, onError, onCustomerChanged }) {
  const todayIso = todayIsoLocal();
  const phone = isPhone();
  const savedLines = offer?.lines || [];
  const seed = savedLines.length ? savedLines : [{}];
  const [step, setStep] = useState('form');
  const [form, setForm] = useState({
    items: seed.map((l) => ({ product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '' })),
    deliver: seed[0]?.deliver || customer.deliver_from || '',
    pay: seed[0]?.pay || customer.payment_terms || '',
    freight: seed[0]?.freight || '',
    contact: customer.contact_name || 'Sir/Madam',
    notes: '',
  });
  const [validity, setValidity] = useState(loadValidity);
  const [editing, setEditing] = useState(false);
  const [emails, setEmails] = useState({ to: customer.email_to || '', cc: customer.email_cc || '' });
  const [busy, setBusy] = useState(false);

  const setItem = (i, k, v) => setForm((f) => ({ ...f, items: f.items.map((x, j) => (j === i ? { ...x, [k]: v } : x)) }));
  const addItem = () => setForm((f) => ({ ...f, items: [...f.items, { product: '', qty: '', rate: '' }] }));
  const removeItem = (i) => setForm((f) => ({ ...f, items: f.items.filter((_, j) => j !== i) }));
  const saveValidity = (v) => { setValidity(v); try { localStorage.setItem(VALID_KEY, JSON.stringify(v)); } catch { /* private mode */ } };

  const cc = [emails.cc, tpl.cc].filter(Boolean).join(', ');
  const email = useMemo(() => buildEmail({
    tpl, customer: { ...customer, signature: customer.signature }, form, user, validity, todayIso, products,
  }), [tpl, customer, form, user, validity, todayIso, products]);
  const to = emails.to;
  const blanks = email.blanks;
  const passed = timeHasPassed(validity);

  async function mark(channel) {
    await salesApi(`/customers/${customer.id}/offer-email`, {
      method: 'POST',
      body: {
        items: form.items, to, cc, subject: email.subject, validity: email.valid, channel,
      },
    });
    onMarked();
  }

  async function downloadDraft() {
    setBusy(true);
    try {
      const eml = buildEml({ to, cc, subject: email.subject, text: email.text, marked: email.marked });
      const safe = `${shortName(customer.name)} - ${todayIso}`.replace(/[\\/:*?"<>|]/g, '');
      downloadEml(`Offer - ${safe}.eml`, eml);
      await mark('draft-download');
    } catch (e) { onError(e.message); } finally { setBusy(false); }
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

  if (step === 'form') {
    return (
      <Modal title={`Email offer · ${shortName(customer.name)}`} onClose={onClose} width="max-w-3xl">
        <p className="mb-3 text-sm text-[#77839a]">To and CC come from this customer's details. Fill the offer, then check the email.</p>
        {form.items.map((it, i) => (
          <div key={i} className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]">
            <label className={labelCls}>{i ? `Product ${i + 1}` : 'Product (name or code)'}
              <input className={inputCls} list="sales-products" value={it.product} onChange={(e) => setItem(i, 'product', e.target.value)} placeholder="e.g. C9" />
            </label>
            <label className={labelCls}>Quantity (MT)<input className={inputCls} inputMode="decimal" value={it.qty} onChange={(e) => setItem(i, 'qty', e.target.value)} /></label>
            <label className={labelCls}>Price (₹/kg)<input className={inputCls} inputMode="decimal" value={it.rate} onChange={(e) => setItem(i, 'rate', e.target.value)} /></label>
            <div className="flex items-end pb-3">{i > 0 && <button className={btnGhost} onClick={() => removeItem(i)} aria-label={`Remove product ${i + 1}`}>×</button>}</div>
          </div>
        ))}
        <datalist id="sales-products">{(products || []).map((p) => <option key={p.name} value={p.code ? `${p.code}` : p.name}>{p.name}</option>)}</datalist>
        <button className="mb-4 text-sm text-[#315bd6]" onClick={addItem}>+ Add another product</button>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className={labelCls}>Dispatch from
            <input className={inputCls} list="sales-places" value={form.deliver} onChange={(e) => setForm({ ...form, deliver: e.target.value })} />
            <datalist id="sales-places">{['Kandla', 'Hazira', 'Mumbai', 'JNPT', 'Local'].map((p) => <option key={p} value={p} />)}</datalist>
          </label>
          <label className={labelCls}>Payment terms (A · L · days)<input className={inputCls} value={form.pay} onChange={(e) => setForm({ ...form, pay: e.target.value })} /></label>
          <label className={labelCls}>Freight (₹ or E = Ex)<input className={inputCls} value={form.freight} onChange={(e) => setForm({ ...form, freight: e.target.value })} /></label>
        </div>
        <fieldset className="mb-4 rounded-[10px] border border-[#e4e9f1] p-3">
          <legend className="px-1 text-xs font-medium text-[#4c5a71]">Offer valid</legend>
          <div className="mb-2 flex gap-2">
            <button className={validity.mode === 'hours' ? btnPrimary : btnGhost} onClick={() => saveValidity({ ...validity, mode: 'hours' })}>For a number of hours</button>
            <button className={validity.mode === 'time' ? btnPrimary : btnGhost} onClick={() => saveValidity({ ...validity, mode: 'time' })}>Till a time today</button>
          </div>
          {validity.mode === 'time'
            ? <input type="time" className={inputCls} value={validity.time} onChange={(e) => saveValidity({ ...validity, time: e.target.value })} />
            : <input inputMode="numeric" className={inputCls} value={validity.hours} onChange={(e) => saveValidity({ ...validity, hours: e.target.value })} aria-label="Hours" />}
          <p className="mt-2 text-sm text-[#4c5a71]">{email.valid}</p>
        </fieldset>
        <div className="flex justify-end gap-2">
          <button className={btnGhost} onClick={onClose}>Close</button>
          <button className={btnPrimary} onClick={() => setStep('check')}>{phone ? 'Next: check the email' : 'Next: check the email'}</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Check the email · ${shortName(customer.name)}`} onClose={onClose} width="max-w-3xl">
      {editing ? (
        <div className="mb-3 rounded-[10px] border border-[#e4e9f1] p-3">
          <label className={labelCls}>To (emails, comma separated)<input className={inputCls} value={emails.to} onChange={(e) => setEmails({ ...emails, to: e.target.value })} /></label>
          <label className={labelCls}>CC (emails, comma separated)<input className={inputCls} value={emails.cc} onChange={(e) => setEmails({ ...emails, cc: e.target.value })} /></label>
          <div className="flex justify-end"><button className={btnPrimary} disabled={busy} onClick={saveEmails}>Done</button></div>
        </div>
      ) : (
        <div className="mb-3 space-y-1 text-sm">
          <div><span className="inline-block w-16 text-[#77839a]">To</span> {to || <span className="text-[#c0392b]">No email yet. Press Change emails.</span>}</div>
          <div><span className="inline-block w-16 text-[#77839a]">CC</span> {cc || '—'}</div>
          <div><span className="inline-block w-16 text-[#77839a]">Subject</span> <b>{email.subject}</b></div>
        </div>
      )}
      <div className="max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-[10px] border border-[#e4e9f1] bg-[#f8f9fb] p-4 text-sm leading-6">
        <Marked text={email.marked} />
      </div>
      {blanks.length > 0 && (
        <p role="alert" className="mt-3 rounded-[9px] bg-[#fdf1f1] p-3 text-sm text-[#a23f3f]">Left blank: <b>{blanks.join(', ')}</b>. The email shows it in [brackets]. Press ← Change details to fill it in.</p>
      )}
      {passed && (
        <p role="alert" className="mt-3 rounded-[9px] bg-[#fff8ea] p-3 text-sm text-[#8a5a10]">{time12(validity.time)} has already passed today. Press ← Change details to pick a later time.</p>
      )}
      <p className="mt-3 text-xs text-[#77839a]">Words in <b><i>bold italics</i></b> come from your offer boxes. {!editing && <button className="text-[#315bd6]" onClick={() => setEditing(true)}>Change emails or contact name</button>}</p>

      {phone ? (
        <div className="mt-4 space-y-2">
          <p className="text-sm text-[#4c5a71]">Open in Outlook: a new email opens with To, CC, subject and text filled in. Check it and press Send. This also ticks <b>Offered</b>. Phones show the email without bold.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <a className={btnPrimary} href={links.outlook} target="_blank" rel="noopener noreferrer" onClick={() => mark('phone-outlook')}>Open in Outlook</a>
            <a className={btnGhost} href={links.mailto} target="_blank" rel="noopener noreferrer" onClick={() => mark('phone-mailto')}>Other email app</a>
            <button className={btnGhost} onClick={() => navigator.clipboard?.writeText(wholeEmailText({ to, cc, subject: email.subject, text: email.text }))}>Copy whole email</button>
            <button className={btnGhost} onClick={() => setStep('form')}>← Change details</button>
          </div>
          {links.android && <p className="text-xs text-[#77839a]">On Android, if the phone asks which app to use, pick Outlook and tap Always.</p>}
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-[#77839a]">Confirm downloads the email as a draft. Open the file and Outlook shows it ready to send. It also ticks <b>Offered</b>.</p>
          <div className="flex gap-2">
            <button className={btnGhost} onClick={() => setStep('form')}>← Change details</button>
            <button className={btnPrimary} disabled={busy || !to} onClick={downloadDraft}>{busy ? 'Saving…' : 'Confirm and download draft'}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
