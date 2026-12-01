'use client';
import { useEffect, useState, useCallback } from 'react';
import { useToast } from '@/lib/toast';
import { CustomerCombobox } from '@/components/CustomerCombobox';
const isOverdue = (r) => !r.isDone && new Date(r.dueAt) < new Date();
const isDueToday = (r) => {
    const d = new Date(r.dueAt);
    const t = new Date();
    return !r.isDone && d.toDateString() === t.toDateString();
};
export default function RemindersPage() {
    const [reminders, setReminders] = useState([]);
    const [customers, setCustomers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [showDone, setShowDone] = useState(false);
    const [addingFor, setAddingFor] = useState('');
    const defaultDue = new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0];
    const [form, setForm] = useState({ customerId: '', title: '', note: '', dueAt: defaultDue });
    const [saving, setSaving] = useState(false);
    const [filter, setFilter] = useState('all');
    const { toast } = useToast();
    const load = useCallback(async () => {
        setLoading(true);
        const res = await fetch(`/api/reminders?showDone=${showDone}`);
        if (res.ok) {
            const raw = await res.json();
            setReminders(Array.isArray(raw) ? raw.map((r) => ({ ...r, customer: r.customer || (r.customerName ? { name: r.customerName, id: r.customerId } : null), isDone: Boolean(r.isDone), dueAt: r.dueAt || null })) : []);
        }
        setLoading(false);
    }, [showDone]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => {
        fetch('/api/customers?pageSize=1000').then(async (r) => { const raw = await r.json(); const c = Array.isArray(raw) ? raw : (raw.customers || []); setCustomers(c.filter(x => x && x.id).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))); });
    }, []);
    async function handleAdd() {
        if (!form.customerId || !form.title || !form.dueAt) {
            toast('Fill all required fields', 'error');
            return;
        }
        setSaving(true);
        await fetch('/api/reminders', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form),
        });
        setSaving(false);
        setForm({ customerId: '', title: '', note: '', dueAt: '' });
        setAddingFor('');
        toast('Reminder set');
        load();
    }
    async function toggleDone(r) {
        await fetch('/api/reminders', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: r.id, isDone: !r.isDone }) });
        toast(r.isDone ? 'Reopened' : 'Marked done', 'info');
        load();
    }
    async function deleteReminder(id) {
        await fetch(`/api/reminders?id=${id}`, { method: 'DELETE' });
        toast('Reminder deleted', 'info');
        load();
    }
    const filtered = reminders.filter(r => {
        if (filter === 'today')
            return isDueToday(r);
        if (filter === 'overdue')
            return isOverdue(r);
        return true;
    });
    const overdueCount = reminders.filter(isOverdue).length;
    const todayCount = reminders.filter(isDueToday).length;
    return (<div className="p-4 md:p-5 flex flex-col gap-3 h-full overflow-hidden bg-[#f4f3ef]">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-[15px] font-semibold text-gray-900 tracking-tight">Follow-up Reminders</h2>
          <p className="text-[12px] text-gray-500 mt-0.5">
            {overdueCount > 0 && <span className="text-red-600 font-medium">{overdueCount} overdue · </span>}
            {todayCount > 0 && <span className="text-amber-600 font-medium">{todayCount} due today · </span>}
            {reminders.length} total
          </p>
        </div>
        <button onClick={() => { setAddingFor('new'); setForm(f => ({ ...f, dueAt: new Date().toISOString().split('T')[0] })); }} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#18181b] hover:bg-[#2d2c28] text-white rounded-lg text-[12px] font-medium transition-colors">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/></svg>
          New Reminder
        </button>
      </div>

      {/* Filter chips */}
      <div className="flex items-center gap-2 flex-wrap">
        {[['all', 'All'], ['today', `Due Today ${todayCount > 0 ? `(${todayCount})` : ''}`], ['overdue', `Overdue ${overdueCount > 0 ? `(${overdueCount})` : ''}`]].map(([k, l]) => (<button key={k} onClick={() => setFilter(k)} className={`px-3 py-1 rounded-full text-[12px] font-medium border transition-colors ${filter === k ? 'bg-[#18181b] text-white border-[#18181b]' : 'bg-white text-gray-600 border-[#c5c2ae] hover:border-gray-400'}`}>
            {l}
          </button>))}
        <label className="ml-auto flex items-center gap-2 text-[12px] text-gray-500 cursor-pointer">
          <input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} className="accent-[#1b4f99]"/>
          Show completed
        </label>
      </div>

      {/* Add form */}
      {addingFor === 'new' && (<div className="bg-white border border-[#e0ddd4] rounded-xl p-5 shadow-sm">
          <h3 className="font-semibold text-[13px] text-gray-900 mb-3">New Reminder</h3>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <CustomerCombobox customers={customers} value={form.customerId} onChange={id => setForm(f => ({ ...f, customerId: id }))} label="Customer *" placeholder="Type to search (e.g. JSW)…"/>
            </div>
            <div className="col-span-2">
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Reminder Title *</label>
              <input value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} placeholder="e.g. Follow up on payment promise" className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Due Date *</label>
              <input type="date" value={form.dueAt} onChange={e => setForm(f => ({ ...f, dueAt: e.target.value }))} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Note (optional)</label>
              <input value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} placeholder="Additional context" className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            <button onClick={() => setAddingFor('')} className="px-4 py-2 text-[12.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Cancel</button>
            <button onClick={handleAdd} disabled={saving} className="px-5 py-2 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[12.5px] font-medium rounded-lg">
              {saving ? 'Saving…' : 'Set Reminder'}
            </button>
          </div>
        </div>)}

      {/* Reminders list */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {loading ? (<div className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => (<div key={i} className="h-16 bg-white rounded-xl animate-pulse border border-[#e0ddd4]"/>))}
          </div>) : filtered.length === 0 ? (<div className="bg-white border border-[#e0ddd4] rounded-xl p-12 text-center">
            <div className="text-3xl mb-3">🔔</div>
            <p className="text-[14px] font-semibold text-gray-700">No reminders</p>
            <p className="text-[12px] text-gray-400 mt-1">{filter !== 'all' ? 'No reminders match this filter' : 'Create reminders to track follow-ups'}</p>
          </div>) : (<div className="space-y-2">
            {filtered.map(r => {
                const overdue = isOverdue(r);
                const today = isDueToday(r);
                return (<div key={r.id} className={`bg-white border rounded-xl px-4 py-3 shadow-sm flex items-start gap-3 transition-all ${r.isDone ? 'border-[#e0ddd4] opacity-60' :
                        overdue ? 'border-red-200 bg-red-50/20' :
                            today ? 'border-amber-200 bg-amber-50/20' :
                                'border-[#e0ddd4] hover:shadow-md'}`}>
                  <input type="checkbox" checked={r.isDone} onChange={() => toggleDone(r)} className="mt-0.5 w-4 h-4 rounded accent-[#1b4f99] cursor-pointer shrink-0"/>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`text-[13px] font-semibold ${r.isDone ? 'line-through text-gray-400' : 'text-gray-900'}`}>{r.title}</span>
                      {overdue && !r.isDone && <span className="text-[10.5px] bg-red-100 text-red-700 border border-red-200 px-1.5 py-0.5 rounded font-semibold">Overdue</span>}
                      {today && !r.isDone && !overdue && <span className="text-[10.5px] bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.5 rounded font-semibold">Today</span>}
                    </div>
                    <div className="flex gap-3 mt-0.5 text-[12px] flex-wrap">
                      <span className="text-[#1b4f99] font-medium">{r.customer?.name || 'Customer unavailable'}</span>
                      <span className="text-gray-500">Due: {new Date(r.dueAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</span>
                    </div>
                    {r.note && <p className="mt-1 text-[11.5px] text-gray-500">{r.note}</p>}
                  </div>
                  <button onClick={() => deleteReminder(r.id)} className="text-gray-300 hover:text-red-500 transition-colors shrink-0 p-1">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                  </button>
                </div>);
            })}
          </div>)}
      </div>
    </div>);
}
