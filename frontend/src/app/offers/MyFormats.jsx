'use client';
import { useState } from 'react';
import { salesApi } from '@/lib/offers/api';
import { Modal, btnPrimary, btnGhost, inputCls } from './Dialogs';
import { FormatEditor, FormatPreview } from './FormatsAdmin';
import { COLUMN_LABELS } from '@/lib/offers/defaultFormats';

const BLANK = { key: null, name: '', kind: 'offer', hint: '', caption: '', payment: '', subject: '{{CUSTOMER_CODE}} : OFFER : {{PRODUCTS_UPPER}}',
  body: 'Dear {{CONTACT}},\n\nPlease find our offer as under:-\n\n{{EACH_ITEM}}Item : {{ITEM}}\nRate : @Rs.{{ITEM_RATE}}/Kg*\nQuantity : {{ITEM_QTY}}\n{{/EACH_ITEM}}\nValidity : {{VALIDITY}}\n\n{{SIGNATURE}}', columns: [], delivery: '' };

/* A salesperson's own offer formats. They show next to the standard ones in the Email offer window, for this person only. */
export default function MyFormats({ formats, onClose, onError, notify, reload }) {
  const [editing, setEditing] = useState(null);
  const [from, setFrom] = useState('');
  const [previewing, setPreviewing] = useState(null);
  const mine = formats.filter((f) => f.owner_id);
  const shared = formats.filter((f) => !f.owner_id);

  async function save(f) {
    try {
      const body = { name: f.name, kind: f.kind, hint: f.hint, subject: f.subject, body: f.body, columns: f.columns, delivery: f.delivery, payment: f.payment, caption: f.caption };
      if (f.key) await salesApi(`/my-formats/${f.key}`, { method: 'PUT', body });
      else await salesApi('/my-formats', { method: 'POST', body });
      setEditing(null); notify('Format saved.'); reload();
    } catch (e) { onError(e.message); }
  }
  async function remove(f) {
    if (!window.confirm(`Delete your format "${f.name}"?`)) return;
    try { await salesApi(`/my-formats/${f.key}`, { method: 'DELETE' }); notify('Format deleted.'); reload(); } catch (e) { onError(e.message); }
  }
  function copyOf(src) {
    setEditing({ ...BLANK, name: `${src.name} (mine)`, kind: src.kind, hint: src.hint || '', subject: src.subject, body: src.body, columns: [...(src.columns || [])], delivery: src.delivery || '', payment: src.payment || '', caption: src.caption || '' });
  }
  function startNew() {
    const src = shared.find((f) => f.key === from);
    setEditing(src ? { ...BLANK, name: `${src.name} (mine)`, kind: src.kind, hint: src.hint || '', subject: src.subject, body: src.body, columns: [...(src.columns || [])], delivery: src.delivery || '', payment: src.payment || '', caption: src.caption || '' } : { ...BLANK });
  }

  return (
    <Modal title="My offer formats" onClose={onClose} width="max-w-2xl">
      <p className="mb-3 text-sm text-[#4c5a71]">These are the formats you can use in the Email offer window. Preview any of them, or add one of your own. Only you see your own formats; the standard ones stay as they are.</p>
      <div className="mb-4 flex flex-wrap items-end gap-2 rounded-[10px] border border-[#e4e9f1] bg-[#f8f9fb] p-3">
        <label className="min-w-[200px] flex-1 text-[10.5px] font-semibold text-[#77839a]">Start from
          <select className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">A blank format</option>
            {shared.map((f) => <option key={f.key} value={f.key}>{f.name}</option>)}
          </select>
        </label>
        <button className={btnPrimary} onClick={startNew}>+ New format</button>
      </div>
      <h4 className="mb-1 text-xs font-extrabold uppercase tracking-wide text-[#77839a]">Standard formats</h4>
      <ul className="mb-4 space-y-2">
        {shared.map((f) => (
          <li key={f.key} className="flex items-center justify-between gap-2 rounded-[10px] border border-[#e4e9f1] p-3">
            <div className="min-w-0"><div className="truncate font-semibold text-[#1b2943]">{f.name}</div><div className="truncate text-xs text-[#77839a]">{f.hint || f.subject}</div></div>
            <div className="flex shrink-0 gap-2">
              <button className={btnGhost} onClick={() => setPreviewing(f)}>Preview</button>
              <button className={btnGhost} onClick={() => copyOf(f)} title="Start your own format from this one">Make my copy</button>
            </div>
          </li>
        ))}
      </ul>
      <h4 className="mb-1 text-xs font-extrabold uppercase tracking-wide text-[#77839a]">My formats</h4>
      {mine.length === 0 ? <p className="text-sm text-[#77839a]">You have not made any format yet. Press + New format above, or Make my copy on a standard one.</p> : (
        <ul className="space-y-2">
          {mine.map((f) => (
            <li key={f.key} className="flex items-center justify-between gap-2 rounded-[10px] border border-[#e4e9f1] p-3">
              <div className="min-w-0"><div className="truncate font-semibold text-[#1b2943]">{f.name}</div><div className="truncate text-xs text-[#77839a]">{f.subject}</div></div>
              <div className="flex shrink-0 gap-2">
                <button className={btnGhost} onClick={() => setPreviewing(f)}>Preview</button>
                <button className={btnGhost} onClick={() => setEditing({ ...f })}>Edit</button>
                <button className="rounded-[9px] border border-[#f1c8c8] px-3 text-[11.5px] font-semibold text-[#c0392b] hover:bg-[#fdf1f1]" onClick={() => remove(f)}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-end"><button className={btnGhost} onClick={onClose}>Close</button></div>
      {previewing && <FormatPreview format={previewing} onClose={() => setPreviewing(null)} />}
      {editing && <FormatEditor format={editing} columns={COLUMN_LABELS} onClose={() => setEditing(null)} onSave={save} />}
    </Modal>
  );
}
