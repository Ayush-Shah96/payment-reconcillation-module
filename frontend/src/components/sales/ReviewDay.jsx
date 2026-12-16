'use client';
import { useState } from 'react';
import { salesApi } from './api';
import { Modal, inputCls, labelCls, btnPrimary, btnGhost } from './Dialogs';
import { phoneLinks, wholeEmailText } from './email';
import { isPhone, shortName, todayIsoLocal } from './util';
import {
  COLUMNS, DEFAULT_REPORT_TEMPLATE, reportRows, reportTotals, buildDayReport, downloadDayDraft,
  loadReportSettings, saveReportSettings,
} from './dayReport';

/* Step 1: the day's updates (and Confirm and save). Step 2: the draft email to the team lead. */
export default function ReviewDay({ offers, me, today, onConfirmed, onClose, onError }) {
  const [step, setStep] = useState('day');
  const [busy, setBusy] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [settings, setSettings] = useState(() => loadReportSettings(me.id));
  const todayIso = today || todayIsoLocal();
  const rows = reportRows(offers);
  const totals = reportTotals(offers);
  const phone = isPhone();

  const blanks = offers.filter((o) => o.sold).flatMap((o) => o.lines.map((l) => ({
    who: shortName(o.customer),
    missing: ['product', 'qty', 'rate', 'deliver', 'pay', 'freight'].filter((k) => l[k] === null || l[k] === '' || l[k] === undefined),
  }))).filter((x) => x.missing.length);

  const set = (k, v) => {
    const next = { ...settings, [k]: v };
    setSettings(next);
    setDownloaded(false);
    saveReportSettings(me.id, next);
  };

  async function confirm() {
    setBusy(true);
    try { await salesApi('/day/confirm', { method: 'POST' }); onConfirmed(); } catch (e) { onError(e.message); } finally { setBusy(false); }
  }

  if (step === 'day') {
    return (
      <Modal title="Review day" onClose={onClose} width="max-w-6xl">
        <p className="mb-3 text-sm text-[#4c5a71]">
          <b>{totals.offered}</b> offered today, <b>{totals.sold}</b> sold, <b>{totals.mt}</b> MT, value <b>{totals.value} Cr</b>.
        </p>
        {blanks.length > 0 && (
          <p role="alert" className="mb-3 rounded-[9px] bg-[#fff8ea] p-3 text-sm text-[#8a5a10]">
            Blank boxes on {blanks.length} sold line{blanks.length === 1 ? '' : 's'}: {blanks.slice(0, 6).map((b) => `${b.who} (${b.missing.join(', ')})`).join('; ')}{blanks.length > 6 ? '…' : ''}
          </p>
        )}
        <div className="max-h-[55vh] overflow-auto rounded-[10px] border border-[#e4e9f1]">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="sticky top-0 bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]">
              <tr>{COLUMNS.map((c) => <th key={c.key} className={`px-3 py-2 ${c.num ? 'text-right' : '!text-left'}`}>{c.label}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-[#f0f2f6]">
              {rows.map((r) => (
                <tr key={r.id}>
                  {COLUMNS.map((c) => (
                    <td key={c.key} className={`px-3 py-2 ${c.num ? 'text-right tabular-nums' : ''} ${c.key === 'date' ? 'whitespace-nowrap' : ''} ${c.key === 'status' && r.status === 'Sold' ? 'text-[#1f8a5b]' : ''}`}>
                      {r.missing.includes(c.key) ? <span className="text-[#c0392b]">blank</span> : r[c.key]}
                    </td>
                  ))}
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={COLUMNS.length} className="px-3 py-8 text-center text-[#77839a]">Nothing recorded today yet.</td></tr>}
            </tbody>
          </table>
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
          : 'Downloads the email as a draft. Open the file, check it in Outlook and press Send.'}
      </p>
      {downloaded && <p role="status" className="mt-2 text-sm text-[#1f8a5b]">✓ Draft downloaded.</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button className={btnGhost} onClick={() => setStep('day')}>← Back to the day</button>
        {phone ? (
          <>
            <button className={btnGhost} onClick={() => navigator.clipboard?.writeText(wholeEmailText({ to: settings.to, cc: settings.cc, subject: report.subject, text: report.text }))}>Copy whole email</button>
            <a className={btnGhost} href={links.mailto} target="_blank" rel="noopener noreferrer">Other email app</a>
            <a className={btnPrimary} href={links.outlook} target="_blank" rel="noopener noreferrer">Open in Outlook</a>
          </>
        ) : (
          <button className={btnPrimary} disabled={noTo}
            onClick={() => { downloadDayDraft({ to: settings.to, cc: settings.cc, report, name: me.name, todayIso }); setDownloaded(true); }}>Download draft</button>
        )}
      </div>
    </Modal>
  );
}
