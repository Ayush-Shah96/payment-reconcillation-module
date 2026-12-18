'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { salesApi } from './api';
import { Modal, inputCls, labelCls, btnPrimary, btnGhost } from './Dialogs';
import { Marked } from './EmailOffer';
import { renderFormat, TOKEN_HELP, blankFields } from './offerFormats';
import { mergeFormats, COLUMN_LABELS } from './defaultFormats';

export const SAMPLE = {
  customer: { name: 'Cipla Ltd' }, user: { name: 'Umang' },
  items: [{ product: 'Acetone', qty: '', rate: '95.16', tanker: '16 MT', location: 'BNG', city: 'Bangalore', freight: '7', from: 'Kandla', note: '' },
    { product: 'Toluene', qty: '100-200', rate: '90', tanker: '10 MT', location: 'KKB-D-7', city: 'Kurkumbh', freight: '5.25', from: 'Hazira', note: 'valid poison licence mandatory' }],
  form: { contact: 'Sir/Madam', deliver: 'Mumbai', deliverTo: 'Vizag / Tunni plant', pay: '', delivery: '', notes: '', reason: 'stock no longer available', extra: {} },
  validity: { mode: 'hours', hours: '1' }, todayIso: new Date().toISOString().slice(0, 10), payText: '',
  signature: 'Regards,\nUmang\nChemnine LLP', offeredAt: 'today',
};

/* Admin / super admin: add, edit, hide or delete offer formats, the same way the Dashboard reminder templates are managed. */
export default function FormatsAdmin({ onError, notify, reload }) {
  const [info, setInfo] = useState(null);
  const [editing, setEditing] = useState(null);
  const load = () => salesApi('/formats').then(setInfo).catch((e) => onError(e.message));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!info) return <div className="text-sm text-[#77839a]">Loading formats…</div>;
  const formats = mergeFormats(info.rows, true);

  async function act(fn, ok) {
    try { await fn(); notify(ok); await load(); reload?.(); } catch (e) { onError(e.message); }
  }
  const blank = { key: null, name: '', kind: 'offer', hint: '', caption: '', payment: '', subject: '{{CUSTOMER_CODE}} : OFFER : {{PRODUCTS_UPPER}}', body: 'Dear {{CONTACT}},\n\nPlease find our offer as under:-\n\n{{OFFER_TABLE}}\n\nValidity : {{VALIDITY}}\n\n{{SIGNATURE}}', columns: ['item', 'qty', 'rate', 'payment'], delivery: '', active: true };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-3xl text-sm text-[#4c5a71]">These are the offer emails salespeople choose from. Edit any of them, add your own, or hide one you do not want. A built-in format can be reset to its default. Changes apply as soon as the salesperson reloads the Offers page.</p>
        <button className={btnPrimary} onClick={() => setEditing(blank)}>+ Add format</button>
      </div>
      {!info.stored && <p role="alert" className="rounded-[9px] bg-[#fff8ea] p-3 text-sm text-[#8a5a10]">Run <code>backend/migrations/20261219_sales_offer_formats.sql</code> and <code>20261220_sales_offer_format_caption.sql</code> once so changes can be saved. Until then the built-in formats are used.</p>}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {formats.map((f) => (
          <div key={f.key} className={`rounded-[14px] border bg-white p-4 ${f.active ? 'border-[#e4e9f1]' : 'border-dashed border-[#d6dce8] opacity-70'}`}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-semibold text-[#1b2943]">{f.name}</div>
                <div className="text-xs text-[#77839a]">{f.hint || (f.kind === 'withdraw' ? 'Withdrawal email' : 'Offer email')}</div>
              </div>
              <div className="flex flex-col items-end gap-1 text-[10px] font-semibold">
                {f.kind === 'withdraw' && <span className="rounded bg-[#fdf1f1] px-1.5 py-0.5 text-[#a23f3f]">WITHDRAWAL</span>}
                {f.builtin ? <span className="rounded bg-[#eef1f6] px-1.5 py-0.5 text-[#4c5a71]">BUILT-IN</span> : <span className="rounded bg-[#e3f5ec] px-1.5 py-0.5 text-[#1f8a5b]">YOURS</span>}
                {f.overridden && <span className="rounded bg-[#fff3d6] px-1.5 py-0.5 text-[#8a5a10]">EDITED</span>}
                {!f.active && <span className="rounded bg-[#eee] px-1.5 py-0.5 text-[#666]">HIDDEN</span>}
              </div>
            </div>
            <div className="mt-2 truncate text-xs text-[#4c5a71]">{f.subject}</div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button className={btnGhost} onClick={() => setEditing({ ...f })}>Edit</button>
              {f.builtin && f.overridden && <button className={btnGhost} onClick={() => window.confirm(`Reset "${f.name}" to the built-in wording?`) && act(() => salesApi(`/formats/${f.key}/reset`, { method: 'POST' }), 'Reset to default')}>Reset</button>}
              {f.builtin && !f.active && <button className={btnGhost} onClick={() => act(() => salesApi(`/formats/${f.key}`, { method: 'PUT', body: { ...f, active: true } }), 'Format shown again')}>Show again</button>}
              {f.active && <button className="rounded-[9px] border border-[#f1c8c8] px-3 text-[11.5px] font-semibold text-[#c0392b] hover:bg-[#fdf1f1]"
                onClick={() => window.confirm(f.builtin ? `Hide "${f.name}"? Salespeople will no longer see it. You can show it again later.` : `Delete "${f.name}"?`) && act(() => (f.builtin ? salesApi(`/formats/${f.key}`, { method: 'PUT', body: { ...f, active: false } }) : salesApi(`/formats/${f.key}`, { method: 'DELETE' })), f.builtin ? 'Format hidden' : 'Format deleted')}>{f.builtin ? 'Hide' : 'Delete'}</button>}
            </div>
          </div>
        ))}
      </div>
      {editing && <FormatEditor format={editing} columns={COLUMN_LABELS} onClose={() => setEditing(null)}
        onSave={(f) => act(async () => {
          if (f.key) await salesApi(`/formats/${f.key}`, { method: 'PUT', body: { ...f, active: f.active !== false } });
          else await salesApi('/formats', { method: 'POST', body: f });
          setEditing(null);
        }, 'Format saved')} />}
    </div>
  );
}

export function FormatEditor({ format, columns, onClose, onSave }) {
  const [f, setF] = useState({ ...format });
  const bodyRef = useRef(null);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const insert = (t) => {
    const el = bodyRef.current;
    const a = el ? el.selectionStart : f.body.length; const b = el ? el.selectionEnd : f.body.length;
    set('body', f.body.slice(0, a) + t + f.body.slice(b));
    requestAnimationFrame(() => { if (el) { el.focus(); el.selectionStart = el.selectionEnd = a + t.length; } });
  };
  const move = (i, d) => setF((x) => { const c = [...x.columns]; const j = i + d; if (j < 0 || j >= c.length) return x; [c[i], c[j]] = [c[j], c[i]]; return { ...x, columns: c }; });
  const toggle = (k) => setF((x) => ({ ...x, columns: x.columns.includes(k) ? x.columns.filter((c) => c !== k) : [...x.columns, k] }));
  const preview = useMemo(() => renderFormat(f, { ...SAMPLE, columns, items: SAMPLE.items.map((i) => ({ ...i })) }), [f, columns]);
  const hasTable = /\{\{OFFER_TABLE\}\}/.test(f.body);
  return (
    <Modal title={f.key ? `Edit format · ${format.name}` : 'Add format'} onClose={onClose} width="max-w-7xl">
      <div className="grid gap-5 lg:grid-cols-2">
        <div>
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <label className={labelCls}>Name<input className={inputCls} value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Ex Works" /></label>
            <label className={labelCls}>Kind
              <select className={inputCls} value={f.kind} onChange={(e) => set('kind', e.target.value)}><option value="offer">Offer email</option><option value="withdraw">Withdrawal email</option></select>
            </label>
          </div>
          <label className={labelCls}>Short description (shown on the button)<input className={inputCls} value={f.hint || ''} onChange={(e) => set('hint', e.target.value)} /></label>
          <label className={labelCls}>Subject<input className={`${inputCls} font-mono`} value={f.subject} onChange={(e) => set('subject', e.target.value)} /></label>
          <label className={labelCls}>Message body
            <textarea ref={bodyRef} rows={16} className={`${inputCls} py-2 font-mono leading-5`} value={f.body} onChange={(e) => set('body', e.target.value)} />
          </label>
          <div className="mb-3">
            <div className="mb-1 text-[10.5px] font-semibold text-[#77839a]">Click a token to put it in the body</div>
            <div className="flex flex-wrap gap-1">
              {TOKEN_HELP.map(([t, d]) => <button key={t} type="button" title={d} onClick={() => insert(t)} className="rounded border border-[#c9d1de] bg-white px-2 py-0.5 font-mono text-[10px] hover:bg-[#315bd6] hover:text-white">{t}</button>)}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <label className={labelCls}>Default delivery text (when left blank)<input className={inputCls} value={f.delivery || ''} onChange={(e) => set('delivery', e.target.value)} /></label>
            <label className={labelCls}>Default Payment Terms (when left blank)<input className={inputCls} value={f.payment || ''} onChange={(e) => set('payment', e.target.value)} /></label>
          </div>
        </div>
        <div>
          {hasTable ? (
          <fieldset className="mb-3 rounded-[10px] border border-[#e4e9f1] p-3">
            <legend className="px-1 text-xs font-medium text-[#4c5a71]">Table columns (order as shown)</legend>
            <label className={labelCls}>Heading row above the table (optional; one line per row)
              <textarea rows={2} className={`${inputCls} py-2 font-mono`} value={f.caption || ''} onChange={(e) => set('caption', e.target.value)} />
            </label>
            <div className="space-y-1">
              {f.columns.map((k, i) => (
                <div key={k} className="flex items-center gap-2 text-sm">
                  <span className="w-44">{columns[k] || k}</span>
                  <button type="button" className={btnGhost} onClick={() => move(i, -1)} aria-label="Move up">↑</button>
                  <button type="button" className={btnGhost} onClick={() => move(i, 1)} aria-label="Move down">↓</button>
                  <button type="button" className="text-xs text-[#c0392b]" onClick={() => toggle(k)}>remove</button>
                </div>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {Object.entries(columns).filter(([k]) => !f.columns.includes(k)).map(([k, l]) => (
                <button key={k} type="button" onClick={() => toggle(k)} className="rounded-full border border-[#e4e9f1] px-2 py-0.5 text-xs text-[#4c5a71] hover:bg-[#f4f7ff]">+ {l}</button>
              ))}
            </div>
          </fieldset>
          ) : <p className="mb-3 rounded-[9px] bg-[#f4f7ff] p-3 text-xs text-[#4c5a71]">This format has no table, so it is sent as lines of text. Put {'{{OFFER_TABLE}}'} in the body to add a table.</p>}
          <div className="mb-1 text-xs font-medium text-[#4c5a71]">Preview with sample values</div>
          <div className="max-h-[60vh] overflow-auto rounded-[10px] border border-[#e4e9f1] bg-[#f8f9fb] p-4 text-sm leading-6">
            <div className="mb-2 border-b border-[#e4e9f1] pb-2"><b>Subject:</b> {preview.subject}</div>
            <Marked text={preview.body} />
          </div>
          {blankFields(preview.body).length > 0 && <p className="mt-2 text-xs text-[#77839a]">Red [brackets] are boxes the salesperson has not filled in.</p>}
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button className={btnGhost} onClick={onClose}>Cancel</button>
        <button className={btnPrimary} onClick={() => onSave(f)}>Save format</button>
      </div>
    </Modal>
  );
}

/* Read-only view of a format as the salesperson's email will look, with sample values. */
export function FormatPreview({ format, onClose }) {
  const preview = useMemo(() => renderFormat(format, { ...SAMPLE, columns: COLUMN_LABELS, items: SAMPLE.items.map((i) => ({ ...i })) }), [format]);
  return (
    <Modal title={`Preview · ${format.name}`} onClose={onClose} width="max-w-3xl">
      <p className="mb-2 text-xs text-[#77839a]">Sample values. In a real email, anything you leave empty is left out.</p>
      <div className="max-h-[65vh] overflow-auto rounded-[10px] border border-[#e4e9f1] bg-[#f8f9fb] p-4 text-sm leading-6">
        <div className="mb-2 border-b border-[#e4e9f1] pb-2"><b>Subject:</b> {preview.subject}</div>
        <Marked text={preview.body} />
      </div>
      <div className="mt-3 flex justify-end"><button className={btnGhost} onClick={onClose}>Close</button></div>
    </Modal>
  );
}
