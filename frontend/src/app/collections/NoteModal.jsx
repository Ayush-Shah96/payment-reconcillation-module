'use client';
import { useState, useEffect } from 'react';
import { useToast } from '@/lib/shared/toast';
export function NoteModal({ customer, invoice, onClose, onSaved }) {
    const [note, setNote] = useState(invoice ? (invoice.note || '') : (customer.note || ''));
    const [saving, setSaving] = useState(false);
    const { toastWithUndo } = useToast();
    const prevNote = invoice ? (invoice.note || '') : (customer.note || '');
    useEffect(() => {
        function onKey(e) { if (e.key === 'Escape')
            onClose(); }
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    async function handleSave() {
        setSaving(true);
        if (invoice) {
            await fetch('/api/invoices', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: invoice.id, note }),
            });
        }
        else {
            await fetch(`/api/customers/${customer.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ note }),
            });
        }
        setSaving(false);
        onClose();
        onSaved();
        toastWithUndo('Note saved', async () => {
            // Restore previous note
            if (invoice) {
                await fetch('/api/invoices', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: invoice.id, note: prevNote }) });
            }
            else {
                await fetch(`/api/customers/${customer.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: prevNote }) });
            }
            onSaved();
        });
    }
    return (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={(e) => { if (e.target === e.currentTarget)
        onClose(); }}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md">
        <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-gray-900 text-[15px]">
              {invoice ? 'Invoice Note' : 'Customer Note'}
            </h2>
            <p className="text-[12px] text-gray-400 mt-0.5">
              {customer.name}{invoice ? ` · ${invoice.invoiceNumber}` : ''}
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/>
            </svg>
          </button>
        </div>
        <div className="px-5 py-4">
          <label className="block text-[10.5px] font-semibold uppercase tracking-wide text-gray-400 mb-2">Note</label>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={4} autoFocus placeholder="Add a note…" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-[13px] focus:outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100 resize-none"/>
        </div>
        <div className="px-5 py-3 border-t border-gray-100 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 text-[13px] border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-600">Cancel</button>
          <button onClick={handleSave} disabled={saving} className="px-5 py-2 bg-gray-900 hover:bg-gray-800 disabled:opacity-60 text-white text-[13px] font-medium rounded-lg">
            {saving ? 'Saving…' : 'Save Note'}
          </button>
        </div>
      </div>
    </div>);
}
