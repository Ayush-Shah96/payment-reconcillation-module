'use client';
import { saleValue, saleUnit, saleNumber } from '@/lib/shared/money';
import { useEffect, useRef, useState } from 'react';
import { salesApi } from '@/lib/offers/api';
import { Modal, inputCls, labelCls, btnPrimary, btnGhost } from './Dialogs';
import { phoneLinks, wholeEmailText, copyRich } from '@/lib/offers/email';
import { isPhone, shortName, todayIsoLocal, offeredItems } from '@/lib/offers/util';
import { ScoreTiles } from './Scorecard';
import {
  COLUMNS, DEFAULT_REPORT_TEMPLATE, reportRows, reportTotals, offersSentRows, buildDayReport, downloadDayDraft,
  loadReportSettings, saveReportSettings,
} from '@/lib/offers/dayReport';

/* Step 1: the day's updates (and Confirm and save). Step 2: the draft email to the team lead. */
export default function ReviewDay({ offers, me, serverLead, today, scorecard, target, companyAverage, onConfirmed, onClose, onError, onOpenTargets, onEdited }) {
  const [step, setStep] = useState('day');
  const [busy, setBusy] = useState(false);
  const [, setDownloaded] = useState(false);
  const [copied, setCopied] = useState('');
  /* The team lead's name and emails come from the server (set by an admin, or saved by this person on any device), so they are already filled in. */
  const [settings, setSettings] = useState(() => {
    const local = loadReportSettings(me.id);
    return { ...local, lead: serverLead?.name || local.lead || 'Shaurya', to: serverLead?.to || local.to || 'shaurya@chemnine9.com', cc: serverLead?.cc || local.cc || 'aashil@chemnine9.com' };
  });
  const leadTimer = useRef(null);
  const pushLead = (st) => {
    clearTimeout(leadTimer.current);
    leadTimer.current = setTimeout(() => { salesApi('/report-lead', { method: 'PUT', body: { name: st.lead, to: st.to, cc: st.cc } }).catch(() => {}); }, 700);
  };
  useEffect(() => {                                   // first time on the server: move what this device remembered
    if (serverLead && !serverLead.name && !serverLead.to && !serverLead.cc && (settings.lead || settings.to || settings.cc)) pushLead(settings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const todayIso = today || todayIsoLocal();
  const allRows = reportRows(offers);
  const rows = allRows.filter((r) => r.status === 'Sold');
  const offeredRows = allRows.filter((r) => r.status === 'Offered');
  const cleanLine = (l) => ({ product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || '', pay: l.pay || '', freight: l.freight || '', notes: l.notes || '' });
  /* Edit a sold line right here: product, MT, rate or base freight. Saved when you leave the box. */
  async function saveCell(r, key, raw) {
    const value = String(raw).trim();
    const o = offers.find((x) => x.id === r.offerId);
    if (!o || String(r[key] ?? '') === value) return;
    if ((key === 'qty' || key === 'rate') && value !== '' && !(Number(value) >= 0)) { onError(`${key === 'qty' ? 'MT' : '₹/kg'} must be a number.`); return; }
    setBusy(true);
    try {
      if (r.status === 'Sold') {
        const lines = o.lines.map((l, i) => cleanLine(i === r.lineIndex ? { ...l, [key]: value } : l));
        await salesApi('/entries', { method: 'POST', body: { customer_id: o.customer_id, offered: true, lines, note: '' } });
      } else {                   // correcting what was offered never turns it into a sale
        const field = key === 'deliver' ? 'from' : key;
        const current = offeredItems(o);
        const items = current.length ? current.map((x, i) => (i === r.itemIndex ? { ...x, [field]: value } : x)) : [{ [field]: value }];
        await salesApi('/offers/details', { method: 'POST', body: { customer_id: o.customer_id, items } });
      }
      await (onEdited ? onEdited() : Promise.resolve());
    } catch (e) { onError(e.message); } finally { setBusy(false); }
  }
  const sentRows = offersSentRows(offers);
  const totals = reportTotals(offers);
  const phone = isPhone();

  const blanks = offers.filter((o) => o.sold).flatMap((o) => o.lines.map((l) => ({
    who: shortName(o.customer),
    missing: ['product', 'qty', 'rate'].filter((k) => l[k] === null || l[k] === '' || l[k] === undefined),
  }))).filter((x) => x.missing.length);

  const set = (k, v) => {
    const next = { ...settings, [k]: v };
    setSettings(next);
    setDownloaded(false);
    saveReportSettings(me.id, next);
    if (['lead', 'to', 'cc'].includes(k)) pushLead(next);
  };

  async function confirm() {
    setBusy(true);
    try { await salesApi('/day/confirm', { method: 'POST' }); onConfirmed(); } catch (e) { onError(e.message); } finally { setBusy(false); }
  }

  /* Sending the report also saves the day; the screen then shows how the day went. */
  async function sentToLead() {
    try { await salesApi('/day/confirm', { method: 'POST' }); } catch (e) { onError(e.message); }
    setStep('after');
  }

  if (step === 'after') {
    const sc = scorecard ? { ...scorecard, offered_today: totals.offered, sold_today: totals.sold } : null;
    return (
      <Modal title="Sent to your team lead" onClose={onConfirmed} width="max-w-5xl">
        <p role="status" className="mb-3 rounded-[9px] bg-[#e3f5ec] p-3 text-sm text-[#1f6f49]">✓ The day is saved and the report is ready for {settings.lead || 'your team lead'}{settings.to ? ` (${settings.to})` : ''}.</p>
        <p className="mb-3 text-sm text-[#4c5a71]"><b>{totals.offered}</b> offers sent today, <b>{totals.sold}</b> sold, <b>{totals.mt}</b> MT, value <b>{saleValue(totals.value)}</b>.</p>
        {sc && target && <div className="mb-4"><ScoreTiles sc={sc} target={target} companyAverage={companyAverage} compact /></div>}
        <div className="grid gap-4 lg:grid-cols-2">
          <section aria-label="Sold today">
            <h3 className="mb-1 text-sm font-semibold text-[#1b2943]">Sold today ({totals.sold})</h3>
            <ul className="space-y-1 rounded-[10px] border border-[#e4e9f1] p-3 text-sm">
              {rows.map((r) => <li key={r.id}><b>{r.customer}</b> · {r.product || '—'} · {r.qty || '—'} MT @ ₹{r.rate || '—'}/kg{r.value ? ` · ${saleValue(r.value)}` : ''}</li>)}
              {!rows.length && <li className="text-[#77839a]">No sales today.</li>}
            </ul>
          </section>
          <section aria-label="Offers sent">
            <h3 className="mb-1 text-sm font-semibold text-[#1b2943]">Offers sent, not sold yet ({sentRows.length})</h3>
            <ul className="space-y-1 rounded-[10px] border border-[#e4e9f1] p-3 text-sm">
              {sentRows.map((r, i) => <li key={i}><b>{r.customer}</b>{r.products ? ` · ${r.products}` : ''}</li>)}
              {!sentRows.length && <li className="text-[#77839a]">None.</li>}
            </ul>
          </section>
        </div>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {onOpenTargets && <button className={btnGhost} onClick={() => { onConfirmed(); onOpenTargets(); }}>Open my Targets</button>}
          <button className={btnPrimary} onClick={onConfirmed}>Done</button>
        </div>
      </Modal>
    );
  }

  if (step === 'day') {
    return (
      <Modal title="Review day" onClose={onClose} width="max-w-6xl" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        <p className="mb-3 text-sm text-[#4c5a71]">
          <b>{totals.offered}</b> offers sent, <b>{totals.sold}</b> sold, <b>{totals.mt}</b> MT, value <b>{saleValue(totals.value)}</b> (total price = ₹/kg + freight, × MT). Click a product, MT, ₹/kg, freight or dispatch to edit it here; the total and value update.
        </p>
        {blanks.length > 0 && (
          <p role="alert" className="mb-3 rounded-[9px] bg-[#fff8ea] p-3 text-sm text-[#8a5a10]">
            Blank boxes on {blanks.length} sold line{blanks.length === 1 ? '' : 's'}: {blanks.slice(0, 6).map((b) => `${b.who} (${b.missing.join(', ')})`).join('; ')}{blanks.length > 6 ? '…' : ''}
          </p>
        )}
        <div className="max-h-[55vh] overflow-auto rounded-[10px] border border-[#e4e9f1]">
          <table className="w-full min-w-[960px] text-left text-sm">
            <thead className="sticky top-0 bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]">
              <tr>{COLUMNS.map((c) => <th key={c.key} className={`px-3 py-2 ${c.num ? 'text-right' : '!text-left'}`}>{c.key === 'value' ? `Value (${saleUnit()})` : c.label}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-[#f0f2f6]">
              {rows.map((r) => (
                <tr key={r.id}>
                  {COLUMNS.map((c) => {
                    const editable = ['product', 'qty', 'rate', 'freight', 'deliver'].includes(c.key);
                    return (
                      <td key={c.key} className={`px-3 py-1.5 ${c.num ? 'text-right tabular-nums' : ''} ${c.key === 'date' ? 'whitespace-nowrap' : ''} ${c.key === 'status' ? 'text-[#1f8a5b]' : ''} ${c.key === 'value' ? 'font-semibold' : ''}`}>
                        {editable ? (
                          <input key={`${r.id}-${c.key}-${r[c.key]}`} defaultValue={r[c.key]} disabled={busy} inputMode={c.key === 'product' || c.key === 'deliver' ? 'text' : 'decimal'}
                            aria-label={`${c.label} for ${r.customer}`} placeholder={r.missing.includes(c.key) ? 'blank' : c.key === 'freight' ? 'E / ₹' : ''}
                            onBlur={(e) => saveCell(r, c.key, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                            className={`w-full rounded border border-transparent bg-transparent px-1.5 py-1 text-sm hover:border-[#d8dde8] focus:border-[#315bd6] focus:bg-white focus:outline-none ${c.num ? 'text-right' : ''} ${r.missing.includes(c.key) ? 'bg-[#fdf1f1] placeholder:text-[#c0392b]' : ''} ${c.key === 'product' ? 'min-w-[140px]' : c.key === 'deliver' ? 'min-w-[100px]' : c.key === 'freight' ? 'min-w-[70px]' : 'min-w-[60px]'}`} />
                        ) : (r[c.key] === '' ? '' : c.key === 'value' ? saleNumber(r[c.key]) : r[c.key])}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={COLUMNS.length} className="px-3 py-8 text-center text-[#77839a]">No sales recorded today yet.</td></tr>}
            </tbody>
          </table>
        </div>
        <h3 className="mb-1 mt-4 text-sm font-semibold text-[#1b2943]">Offers sent, not sold yet ({sentRows.length})</h3>
        <div className="max-h-[24vh] overflow-auto rounded-[10px] border border-[#e4e9f1]">
          {offeredRows.length ? <table className="w-full min-w-[700px] text-left text-sm"><thead className="sticky top-0 bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-wide text-[#77839a]"><tr><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Product</th><th className="px-3 py-2">MT</th><th className="px-3 py-2">₹/kg</th><th className="px-3 py-2">Dispatch</th></tr></thead><tbody className="divide-y divide-[#f0f2f6]">
            {offeredRows.map((r) => <tr key={r.id}><td className="px-3 py-1.5 font-semibold">{r.customer}</td>{['product','qty','rate','deliver'].map((key) => <td key={key} className="px-2 py-1"><input key={`${r.id}-${key}-${r[key]}`} defaultValue={r[key]} disabled={busy} inputMode={key === 'product' || key === 'deliver' ? 'text' : 'decimal'} aria-label={`${key} for ${r.customer}`} onBlur={(e) => saveCell(r,key,e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} className="w-full min-w-[75px] rounded border border-transparent bg-transparent px-1.5 py-1 hover:border-[#d8dde8] focus:border-[#315bd6] focus:bg-white focus:outline-none" /></td>)}</tr>)}
          </tbody></table> : <div className="p-3 text-sm text-[#77839a]">None.</div>}
        </div>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button className={btnGhost} onClick={onClose}>Back to my list</button>
          <button className={btnGhost} disabled={offers.length === 0} onClick={() => setStep('send')}>Send to team lead</button>
          <button className={btnPrimary} disabled={busy || offers.length === 0} onClick={confirm}>{busy ? 'Saving…' : 'Confirm and save'}</button>
        </div>
      </Modal>
    );
  }

  const report = buildDayReport({ template: settings, lead: settings.lead, name: me.name, offers, todayIso });
  const links = phoneLinks({ to: settings.to, cc: settings.cc, subject: report.subject, text: report.text });
  const noTo = !settings.to.trim();

  return (
    <Modal title="Draft to team lead" onClose={onClose} width="max-w-6xl">
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-3">
        <label className={labelCls}>Team lead name<input className={inputCls} value={settings.lead} onChange={(e) => set('lead', e.target.value)} /></label>
        <label className={labelCls}>To (team lead email)<input className={inputCls} type="email" value={settings.to} onChange={(e) => set('to', e.target.value)} /></label>
        <label className={labelCls}>CC (optional)<input className={inputCls} value={settings.cc} onChange={(e) => set('cc', e.target.value)} /></label>
      </div>
      <details className="mb-3 rounded-[10px] border border-[#e4e9f1] p-3">
        <summary className="cursor-pointer text-sm text-[#315bd6]">Edit template</summary>
        <p className="my-2 text-xs text-[#77839a]">Filled in for you: {'{lead} {name} {date} {offered} {sold} {mt} {value} {table}'}</p>
        <label className={labelCls}>Email subject<input className={inputCls} value={settings.subject} onChange={(e) => set('subject', e.target.value)} /></label>
        <label className={labelCls}>Message<textarea rows={10} className={inputCls} value={settings.body} onChange={(e) => set('body', e.target.value)} /></label>
        <button className={btnGhost} onClick={() => { const next = { ...settings, ...DEFAULT_REPORT_TEMPLATE }; setSettings(next); saveReportSettings(me.id, next); }}>Reset to default</button>
      </details>
      <div className="mb-2 text-sm"><span className="inline-block w-16 text-[#77839a]">Subject</span> <b>{report.subject}</b></div>
      {/* The report HTML is built here from escaped values only. */}
      <div aria-label="Email preview" className="max-h-[40vh] overflow-auto rounded-[10px] border border-[#e4e9f1] bg-[#f8f9fb] p-4 text-sm leading-6"
        dangerouslySetInnerHTML={{ __html: report.html.replace(/^<html><body[^>]*>|<\/body><\/html>$/g, '') }} />
      <p className="mt-3 text-xs text-[#77839a]">
        {phone ? 'Opens a filled-in email for you to check and send. Phones send the table as plain lines.'
          : 'Copy email pastes it into Outlook with the table; Download .eml saves a draft to open in Outlook.'}
      </p>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button className={btnGhost} onClick={() => setStep('day')}>← Back to the day</button>
        {phone ? (
          <>
            <button className={btnGhost} onClick={() => navigator.clipboard?.writeText(wholeEmailText({ to: settings.to, cc: settings.cc, subject: report.subject, text: report.text }))}>Copy whole email</button>
            <a className={btnGhost} href={links.mailto} target="_blank" rel="noopener noreferrer" onClick={sentToLead}>Other email app</a>
            <a className={btnPrimary} href={links.outlook} target="_blank" rel="noopener noreferrer" onClick={sentToLead}>Open in Outlook</a>
          </>
        ) : (
          <>
            <button className={btnGhost} onClick={async () => { const ok = await copyRich({ html: report.html.replace(/^<html><body[^>]*>|<\/body><\/html>$/g, ''), text: report.text }); setCopied(ok ? 'ok' : 'failed'); setTimeout(() => setCopied(''), 2000); if (ok) sentToLead(); }}>{copied === 'ok' ? 'Copied ✓' : copied === 'failed' ? 'Copy blocked' : 'Copy email'}</button>
            <button className={btnGhost} onClick={async () => { const ok = await copyRich({ html: report.subject.replace(/&/g, '&amp;').replace(/</g, '&lt;'), text: report.subject }); setCopied(ok ? 'ok' : 'failed'); setTimeout(() => setCopied(''), 2000); }}>Copy subject</button>
            <button className={`${btnGhost} flex items-center gap-1.5`} title="Copy report as WhatsApp message (plain text without table formatting)"
              onClick={async () => {
                const waText = report.text;
                try { await navigator.clipboard.writeText(waText); setCopied('wa'); } catch { setCopied('wa-failed'); }
                setTimeout(() => setCopied(''), 2000);
              }}>
              <svg className="w-3.5 h-3.5 text-green-600" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
              {copied === 'wa' ? 'Copied ✓' : copied === 'wa-failed' ? 'Copy failed' : 'Copy as WhatsApp'}
            </button>
          <button className={btnPrimary} disabled={noTo}
            onClick={() => { downloadDayDraft({ to: settings.to, cc: settings.cc, report, name: me.name, todayIso }); setDownloaded(true); sentToLead(); }}>Download .eml</button>
          </>
        )}
      </div>
    </Modal>
  );
}
