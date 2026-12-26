'use client';
import { useState, useEffect } from 'react';
import { useToast } from '@/lib/shared/toast';
export function CommitmentModal({ customer, onClose, onSaved }) {
    const [amount, setAmount] = useState('');
    const [date, setDate] = useState('');
    const [committedBy, setCommittedBy] = useState('');
    const [note, setNote] = useState('');
    const [saving, setSaving] = useState(false);
    const { toast, toastWithUndo } = useToast();
    useEffect(() => {
        function onKey(e) { if (e.key === 'Escape')
            onClose(); }
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    async function handleSave() {
        if (!amount || !date) {
            toast('Amount and date are required', 'error');
            return;
        }
        setSaving(true);
        await fetch('/api/commitments', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                customerId: customer.id,
                amount: parseFloat(amount),
                promisedDate: date,
                committedBy,
                note,
            }),
        });
        setSaving(false);
        onClose();
        onSaved();
        // Undo: fetch the latest commitment for this customer and delete it
        toastWithUndo(`Commitment of ₹${parseFloat(amount).toLocaleString('en-IN')} recorded`, async () => {
            const res = await fetch(`/api/commitments?customerId=${customer.id}`);
            if (res.ok) {
                const list = await res.json();
                const match = list.find(c => Math.abs(c.amount - parseFloat(amount)) < 0.01 && c.promisedDate.startsWith(date));
                if (match) {
                    await fetch('/api/commitments', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: match.id, status: 'BROKEN' }) });
                    onSaved();
                }
            }
        });
    }
    return (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={(e) => { if (e.target === e.currentTarget)
        onClose(); }}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md">
        <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
          <h2 className="font-semibold text-gray-900">Record Commitment – {customer.name}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/>
            </svg>
          </button>
        </div>
        <div className="px-6 py-4 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Commitment Amount (₹)</label>
            <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" placeholder="0" autoFocus/>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Promised Payment Date</label>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"/>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Committed By</label>
            <input value={committedBy} onChange={(e) => setCommittedBy(e.target.value)} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" placeholder="Customer contact name"/>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Note</label>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"/>
          </div>
        </div>
        <div className="px-6 py-4 border-t border-gray-200 flex justify-end gap-3">
          <button onClick={onClose} className="px-4 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
          <button onClick={handleSave} disabled={saving} className="px-5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-medium rounded-lg">
            {saving ? 'Saving…' : 'Save Commitment'}
          </button>
        </div>
      </div>
    </div>);
}
