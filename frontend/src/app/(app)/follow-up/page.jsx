'use client';
import { useEffect, useState, useCallback } from 'react';
import { formatCurrency, formatDate } from '@/lib/utils';
import { useToast } from '@/lib/toast';
import { CustomerCombobox } from '@/components/CustomerCombobox';
const STATUS_CONFIG = {
    PENDING: { label: 'Pending', cls: 'bg-blue-50 text-blue-700 border border-blue-200' },
    PARTIAL: { label: 'Partial', cls: 'bg-amber-50 text-amber-700 border border-amber-200' },
    FULFILLED: { label: 'Fulfilled', cls: 'bg-green-50 text-green-700 border border-green-200' },
    BROKEN: { label: 'Broken', cls: 'bg-red-50 text-red-700 border border-red-200' },
};
export default function FollowUpPage() {
    const [commitments, setCommitments] = useState([]);
    const [reminders, setReminders] = useState([]);
    const [loading, setLoading] = useState(true);
    const [view, setView] = useState('all');
    const [search, setSearch] = useState('');
    const [showDoneReminders, setShowDoneReminders] = useState(false);
    const [showFulfilledCommitments, setShowFulfilledCommitments] = useState(false);
    const [updatingId, setUpdatingId] = useState(null);
    const [addingReminder, setAddingReminder] = useState(false);
    const [addingCommitment, setAddingCommitment] = useState(false);
    const [customers, setCustomers] = useState([]);
    const defaultDue = new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0];
    const [editingReminder, setEditingReminder] = useState(null);
    const [reminderForm, setReminderForm] = useState({
        customerId: '', title: '', note: '',
        triggerType: 'fixed_date',
        dueAt: defaultDue,
        triggerOffset: 0,
        recurrenceEnabled: false,
        recurrenceType: 'weekly',
        recurrenceDaysOfWeek: [],
        recurrenceDayOfMonth: new Date().getDate(),
        recurrenceInterval: 1,
        reminderMode: 'ongoing',
        reminderEndDate: '',
    });
    const [commitmentForm, setCommitmentForm] = useState({ customerId: '', amount: '', promisedDate: defaultDue, committedBy: '', note: '' });
    const [saving, setSaving] = useState(false);
    const [commitmentFilter, setCommitmentFilter] = useState('');
    const [reminderFilter, setReminderFilter] = useState('');
    const { toast } = useToast();
    const load = useCallback(async () => {
        setLoading(true);
        const [cRes, rRes] = await Promise.all([
            fetch('/api/commitments'),
            fetch(`/api/reminders?showDone=${showDoneReminders}`),
        ]);
        if (cRes.ok)
            setCommitments((await cRes.json()).map(c => ({ ...c, customer: c.customer || { id: c.customerId, name: c.customerName || 'Customer unavailable' }, invoice: c.invoice || (c.invoiceId || c.invoiceNumber ? { id: c.invoiceId, invoiceNumber: c.invoiceNumber || '' } : null) })));
        if (rRes.ok) {
            const raw = await rRes.json();
            setReminders(Array.isArray(raw) ? raw.map(r => ({ ...r, customer: r.customer || { id: r.customerId, name: r.customerName || 'Customer unavailable' }, isDone: Boolean(r.isDone), matchingInvoices: Array.isArray(r.matchingInvoices) ? r.matchingInvoices : [] })) : []);
        }
        setLoading(false);
    }, [showDoneReminders]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => {
        fetch('/api/customers?pageSize=1000').then(async (r) => {
            const raw = await r.json();
            const c = Array.isArray(raw) ? raw : raw.customers || [];
            setCustomers(c.filter(x => x && x.id).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))));
        }).catch(() => { });
    }, []);
    async function updateCommitmentStatus(id, status) {
        setUpdatingId(id);
        await fetch('/api/commitments', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, status }),
        });
        setUpdatingId(null);
        toast(`Commitment marked as ${status.toLowerCase()}`);
        load();
    }
    async function toggleReminderDone(r) {
        await fetch('/api/reminders', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: r.id, isDone: !r.isDone }),
        });
        toast(r.isDone ? 'Reminder reopened' : 'Reminder marked done', 'info');
        load();
    }
    async function deleteReminder(id) {
        await fetch(`/api/reminders?id=${id}`, { method: 'DELETE' });
        toast('Reminder deleted', 'info');
        load();
    }
    async function handleAddReminder() {
        if (!reminderForm.customerId || !reminderForm.title) {
            toast('Customer and title are required', 'error');
            return;
        }
        if (reminderForm.triggerType === 'fixed_date' && !reminderForm.dueAt) {
            toast('Due date is required for fixed-date reminders', 'error');
            return;
        }
        setSaving(true);
        const recurrence = reminderForm.triggerType === 'relative_to_due_date' ? {
            mode: reminderForm.reminderMode,
            ...(reminderForm.reminderEndDate ? { endDate: reminderForm.reminderEndDate } : {}),
        } : reminderForm.recurrenceEnabled ? {
            type: reminderForm.recurrenceType,
            interval: reminderForm.recurrenceInterval,
            ...(reminderForm.recurrenceType === 'weekly' ? { daysOfWeek: reminderForm.recurrenceDaysOfWeek } : {}),
            ...(reminderForm.recurrenceType === 'monthly' ? { dayOfMonth: reminderForm.recurrenceDayOfMonth } : {}),
        } : undefined;
        const body = {
            customerId: reminderForm.customerId,
            title: reminderForm.title,
            note: reminderForm.note || null,
            triggerType: reminderForm.triggerType,
            dueAt: reminderForm.triggerType === 'fixed_date' ? reminderForm.dueAt : undefined,
            triggerOffset: reminderForm.triggerType === 'relative_to_due_date' ? reminderForm.triggerOffset : undefined,
            recurrence,
        };
        if (editingReminder) {
            // Edit mode
            const patchBody = { id: editingReminder.id };
            if (body.title !== editingReminder.title)
                patchBody.title = body.title;
            if (body.note !== editingReminder.note)
                patchBody.note = body.note;
            if (body.dueAt && body.dueAt !== editingReminder.dueAt)
                patchBody.dueAt = body.dueAt;
            if (recurrence)
                patchBody.recurrence = recurrence;
            await fetch('/api/reminders', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patchBody),
            });
        }
        else {
            await fetch('/api/reminders', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
        }
        setSaving(false);
        setReminderForm({
            customerId: '', title: '', note: '',
            triggerType: 'fixed_date', dueAt: defaultDue, triggerOffset: 0,
            recurrenceEnabled: false, recurrenceType: 'weekly',
            recurrenceDaysOfWeek: [], recurrenceDayOfMonth: new Date().getDate(),
            recurrenceInterval: 1,
            reminderMode: 'ongoing', reminderEndDate: '',
        });
        setAddingReminder(false);
        setEditingReminder(null);
        toast(editingReminder ? 'Reminder updated' : 'Reminder set');
        load();
    }
    function startEditReminder(r) {
        const rec = r.recurrence;
        setReminderForm({
            customerId: r.customer?.id || r.customerId || '',
            title: r.title,
            note: r.note || '',
            triggerType: r.triggerType || 'fixed_date',
            dueAt: r.dueAt?.split('T')[0] || defaultDue,
            triggerOffset: r.triggerOffset ?? 0,
            recurrenceEnabled: !!r.recurrence && !('mode' in (r.recurrence || {})),
            recurrenceType: r.recurrence?.type || 'weekly',
            recurrenceDaysOfWeek: r.recurrence?.daysOfWeek || [],
            recurrenceDayOfMonth: r.recurrence?.dayOfMonth || new Date().getDate(),
            recurrenceInterval: r.recurrence?.interval || 1,
            reminderMode: rec?.mode || 'ongoing',
            reminderEndDate: rec?.endDate || '',
        });
        setEditingReminder(r);
        setAddingReminder(true);
    }
    async function handleAddCommitment() {
        if (!commitmentForm.customerId || !commitmentForm.amount || !commitmentForm.promisedDate) {
            toast('Customer, amount and date are required', 'error');
            return;
        }
        setSaving(true);
        await fetch('/api/commitments', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                customerId: commitmentForm.customerId,
                amount: parseFloat(commitmentForm.amount),
                promisedDate: commitmentForm.promisedDate,
                committedBy: commitmentForm.committedBy,
                note: commitmentForm.note,
            }),
        });
        setSaving(false);
        setCommitmentForm({ customerId: '', amount: '', promisedDate: defaultDue, committedBy: '', note: '' });
        setAddingCommitment(false);
        toast('Commitment recorded');
        load();
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const filteredCommitments = commitments.filter(c => {
        if (!showFulfilledCommitments && (c.status === 'FULFILLED'))
            return false;
        if (search && !(c.customer?.name || c.customerName || '').toLowerCase().includes(search.toLowerCase()) &&
            !((c.invoice?.invoiceNumber || '').toLowerCase().includes(search.toLowerCase())))
            return false;
        return true;
    });
    const filteredReminders = reminders.filter(r => {
        if (search && !(r.customer?.name || r.customerName || '').toLowerCase().includes(search.toLowerCase()) &&
            !r.title.toLowerCase().includes(search.toLowerCase()))
            return false;
        return true;
    });
    const displayCommitments = filteredCommitments.filter(c => {
        if (commitmentFilter && c.status !== commitmentFilter)
            return false;
        return true;
    });
    const isOngoing = (r) => r.triggerType === 'relative_to_due_date' && (r.recurrence?.mode === 'ongoing');
    const displayReminders = filteredReminders.filter(r => {
        if (reminderFilter === 'OVERDUE' && !(!r.isDone && new Date(r.dueAt) < today))
            return false;
        if (reminderFilter === 'TODAY' && !(!r.isDone && new Date(r.dueAt).toDateString() === new Date().toDateString()))
            return false;
        return true;
    });
    const activeReminders = displayReminders.filter(r => !r.isDone && !isOngoing(r));
    const ongoingReminders = displayReminders.filter(r => isOngoing(r));
    const doneReminders = displayReminders.filter(r => r.isDone && !isOngoing(r));
    const pendingCommitments = filteredCommitments.filter(c => c.status === 'PENDING');
    const brokenCommitments = filteredCommitments.filter(c => c.status === 'BROKEN');
    const overdueCommitments = pendingCommitments.filter(c => new Date(c.promisedDate) < today);
    const overdueReminders = activeReminders.filter(r => new Date(r.dueAt) < today);
    const todayReminders = activeReminders.filter(r => {
        const d = new Date(r.dueAt);
        return d.toDateString() === new Date().toDateString();
    });
    const totalPending = pendingCommitments.reduce((s, c) => s + c.amount, 0);
    return (<div className="p-4 md:p-5 flex flex-col gap-3 h-full overflow-y-auto bg-[#f4f3ef]">
      {/* Stats */}
      <div className="followup-kpis grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2">
        <StatCard label="Active Commitments" value={pendingCommitments.length} sub={`${overdueCommitments.length} past due`} borderClass="border-l-blue-500" valueClass="text-blue-700" onClick={() => setCommitmentFilter(f => f === 'PENDING' ? '' : 'PENDING')} active={commitmentFilter === 'PENDING'}/>
        <StatCard label="Total Committed" value={formatCurrency(totalPending)} sub="pending amount" borderClass="border-l-gray-400" valueClass="text-gray-800"/>
        <StatCard label="Broken" value={brokenCommitments.length} sub="needs follow-up" borderClass="border-l-red-500" valueClass="text-red-700" onClick={() => setCommitmentFilter(f => f === 'BROKEN' ? '' : 'BROKEN')} active={commitmentFilter === 'BROKEN'}/>
        <StatCard label="Overdue Reminders" value={overdueReminders.length} sub="past due date" borderClass="border-l-amber-500" valueClass="text-amber-700" onClick={() => setReminderFilter(f => f === 'OVERDUE' ? '' : 'OVERDUE')} active={reminderFilter === 'OVERDUE'}/>
        <StatCard label="Due Today" value={todayReminders.length} sub="reminders" borderClass="border-l-orange-400" valueClass="text-orange-700" onClick={() => setReminderFilter(f => f === 'TODAY' ? '' : 'TODAY')} active={reminderFilter === 'TODAY'}/>
        <StatCard label="Total Reminders" value={displayReminders.length} sub={`${activeReminders.length + ongoingReminders.length} active`} borderClass="border-l-green-500" valueClass="text-green-700" onClick={() => setReminderFilter('')} active={!reminderFilter}/>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 bg-white border border-[#e0ddd4] rounded-lg px-3 py-2 shadow-sm">
        {/* View tabs */}
        <div className="flex border border-[#c5c2ae] rounded-md overflow-hidden text-[12px]">
          {[['all', 'All'], ['commitments', 'Commitments'], ['reminders', 'Reminders']].map(([k, l]) => (<button key={k} onClick={() => setView(k)} className={`px-3 py-1.5 font-medium transition-colors ${view === k ? 'bg-[#18181b] text-white' : 'bg-white text-gray-600 hover:bg-[#f4f3ef]'}`}>
              {l}
            </button>))}
        </div>

        {/* Search */}
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/>
          </svg>
          <input type="text" placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} className={`pl-8 pr-3 py-1.5 border rounded-full text-[12.5px] w-48 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-gray-300'}`}/>
        </div>

        {/* Right side */}
        <div className="ml-auto flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11.5px] text-gray-500 cursor-pointer">
            <input type="checkbox" checked={showDoneReminders} onChange={e => setShowDoneReminders(e.target.checked)} className="accent-[#1b4f99]"/>
            Done reminders
          </label>
          <label className="flex items-center gap-1.5 text-[11.5px] text-gray-500 cursor-pointer">
            <input type="checkbox" checked={showFulfilledCommitments} onChange={e => setShowFulfilledCommitments(e.target.checked)} className="accent-[#1b4f99]"/>
            Fulfilled commitments
          </label>
          <button onClick={() => { setAddingCommitment(true); setCommitmentForm(f => ({ ...f, promisedDate: new Date().toISOString().split('T')[0] })); }} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] text-white rounded-lg text-[12px] font-medium transition-colors">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
            New Commitment
          </button>
          <button onClick={() => { setAddingReminder(true); setEditingReminder(null); setReminderForm({ customerId: '', title: '', note: '', triggerType: 'fixed_date', dueAt: new Date().toISOString().split('T')[0], triggerOffset: 0, recurrenceEnabled: false, recurrenceType: 'weekly', recurrenceDaysOfWeek: [], recurrenceDayOfMonth: new Date().getDate(), recurrenceInterval: 1, reminderMode: 'ongoing', reminderEndDate: '' }); }} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#18181b] hover:bg-[#2d2c28] text-white rounded-lg text-[12px] font-medium transition-colors">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/></svg>
            New Reminder
          </button>
        </div>
      </div>

      {/* Add/Edit reminder form */}
      {addingReminder && (<div className="bg-white border border-[#e0ddd4] rounded-xl p-5 shadow-sm">
          <h3 className="font-semibold text-[13px] text-gray-900 mb-3">{editingReminder ? 'Edit Reminder' : 'New Reminder'}</h3>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <CustomerCombobox customers={customers} value={reminderForm.customerId} onChange={id => setReminderForm(f => ({ ...f, customerId: id }))} label="Customer *" placeholder="Type to search…"/>
            </div>
            <div className="col-span-2">
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Title *</label>
              <input value={reminderForm.title} onChange={e => setReminderForm(f => ({ ...f, title: e.target.value }))} placeholder="e.g. Follow up on payment promise" className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
            </div>

            {/* Trigger Type */}
            <div className="col-span-2">
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Trigger</label>
              <div className="flex gap-2">
                <button type="button" onClick={() => setReminderForm(f => ({ ...f, triggerType: 'fixed_date' }))} className={`px-3 py-1.5 text-[12px] font-medium rounded-lg border transition-colors ${reminderForm.triggerType === 'fixed_date' ? 'bg-[#1b4f99] text-white border-[#1b4f99]' : 'bg-white text-gray-600 border-[#c5c2ae] hover:bg-[#f4f3ef]'}`}>
                  Fixed Date
                </button>
                <button type="button" onClick={() => setReminderForm(f => ({ ...f, triggerType: 'relative_to_due_date' }))} className={`px-3 py-1.5 text-[12px] font-medium rounded-lg border transition-colors ${reminderForm.triggerType === 'relative_to_due_date' ? 'bg-[#1b4f99] text-white border-[#1b4f99]' : 'bg-white text-gray-600 border-[#c5c2ae] hover:bg-[#f4f3ef]'}`}>
                  Relative to Due Date
                </button>
              </div>
            </div>

            {reminderForm.triggerType === 'fixed_date' ? (<div>
                <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Due Date *</label>
                <input type="date" value={reminderForm.dueAt} onChange={e => setReminderForm(f => ({ ...f, dueAt: e.target.value }))} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
              </div>) : (<>
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Offset from Due Date</label>
                  <div className="flex items-center gap-1">
                    <input type="number" value={reminderForm.triggerOffset} onChange={e => setReminderForm(f => ({ ...f, triggerOffset: parseInt(e.target.value) || 0 }))} className="w-20 border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
                    <span className="text-[11px] text-gray-500">days</span>
                  </div>
                  <p className="text-[10px] text-gray-400 mt-1">Negative = before due date, Positive = after due date</p>
                </div>
                {/* Mode selector */}
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Mode</label>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setReminderForm(f => ({ ...f, reminderMode: 'ongoing' }))} className={`px-3 py-1.5 text-[12px] font-medium rounded-lg border transition-colors ${reminderForm.reminderMode === 'ongoing' ? 'bg-[#1b4f99] text-white border-[#1b4f99]' : 'bg-white text-gray-600 border-[#c5c2ae] hover:bg-[#f4f3ef]'}`}>
                      Ongoing
                    </button>
                    <button type="button" onClick={() => setReminderForm(f => ({ ...f, reminderMode: 'one_time' }))} className={`px-3 py-1.5 text-[12px] font-medium rounded-lg border transition-colors ${reminderForm.reminderMode === 'one_time' ? 'bg-[#1b4f99] text-white border-[#1b4f99]' : 'bg-white text-gray-600 border-[#c5c2ae] hover:bg-[#f4f3ef]'}`}>
                      One-time
                    </button>
                  </div>
                  <p className="text-[10px] text-gray-400 mt-1">Ongoing = reappears when new invoices match; One-time = fires once</p>
                </div>
                {reminderForm.reminderMode === 'ongoing' && (<div>
                    <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">End Date (optional)</label>
                    <input type="date" value={reminderForm.reminderEndDate} onChange={e => setReminderForm(f => ({ ...f, reminderEndDate: e.target.value }))} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
                  </div>)}
              </>)}

            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Note</label>
              <input value={reminderForm.note} onChange={e => setReminderForm(f => ({ ...f, note: e.target.value }))} placeholder="Additional context" className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
            </div>

            {/* Recurrence toggle — only for fixed_date reminders */}
            {reminderForm.triggerType === 'fixed_date' && (<div className="col-span-2 border-t border-[#e0ddd4] pt-3 mt-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={reminderForm.recurrenceEnabled} onChange={e => setReminderForm(f => ({ ...f, recurrenceEnabled: e.target.checked }))} className="w-4 h-4 rounded accent-[#1b4f99]"/>
                  <span className="text-[12px] font-medium text-gray-700">Repeat (recurring reminder)</span>
                </label>
              </div>)}

            {reminderForm.triggerType === 'fixed_date' && reminderForm.recurrenceEnabled && (<>
                <div>
                  <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Repeat Every</label>
                  <div className="flex items-center gap-1">
                    <input type="number" min={1} value={reminderForm.recurrenceInterval} onChange={e => setReminderForm(f => ({ ...f, recurrenceInterval: Math.max(1, parseInt(e.target.value) || 1) }))} className="w-16 border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
                    <select value={reminderForm.recurrenceType} onChange={e => setReminderForm(f => ({ ...f, recurrenceType: e.target.value }))} className="border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100">
                      <option value="daily">Day(s)</option>
                      <option value="weekly">Week(s)</option>
                      <option value="monthly">Month(s)</option>
                      <option value="yearly">Year(s)</option>
                    </select>
                  </div>
                </div>

                {reminderForm.recurrenceType === 'weekly' && (<div>
                    <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">On Days</label>
                    <div className="flex gap-1">
                      {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, i) => (<button key={i} type="button" onClick={() => {
                            const days = reminderForm.recurrenceDaysOfWeek;
                            const idx = days.indexOf(i);
                            setReminderForm(f => ({
                                ...f,
                                recurrenceDaysOfWeek: idx >= 0 ? days.filter(d => d !== i) : [...days, i],
                            }));
                        }} className={`w-8 h-8 text-[11px] font-medium rounded-md border transition-colors ${reminderForm.recurrenceDaysOfWeek.includes(i) ? 'bg-[#1b4f99] text-white border-[#1b4f99]' : 'bg-white text-gray-600 border-[#c5c2ae] hover:bg-[#f4f3ef]'}`}>
                          {day}
                        </button>))}
                    </div>
                  </div>)}

                {reminderForm.recurrenceType === 'monthly' && (<div>
                    <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Day of Month</label>
                    <input type="number" min={1} max={28} value={reminderForm.recurrenceDayOfMonth} onChange={e => setReminderForm(f => ({ ...f, recurrenceDayOfMonth: Math.min(28, Math.max(1, parseInt(e.target.value) || 1)) }))} className="w-20 border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
                  </div>)}
              </>)}
          </div>
          <div className="flex gap-2 mt-3">
            <button onClick={() => setAddingReminder(false)} className="px-4 py-2 text-[12.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Cancel</button>
            <button onClick={handleAddReminder} disabled={saving} className="px-5 py-2 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[12.5px] font-medium rounded-lg">
              {saving ? 'Saving…' : 'Set Reminder'}
            </button>
          </div>
        </div>)}

      {/* Add commitment form */}
      {addingCommitment && (<div className="bg-white border border-[#e0ddd4] rounded-xl p-5 shadow-sm">
          <h3 className="font-semibold text-[13px] text-gray-900 mb-3">New Commitment</h3>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <CustomerCombobox customers={customers} value={commitmentForm.customerId} onChange={id => setCommitmentForm(f => ({ ...f, customerId: id }))} label="Customer *" placeholder="Type to search…"/>
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Amount (₹) *</label>
              <input type="number" value={commitmentForm.amount} onChange={e => setCommitmentForm(f => ({ ...f, amount: e.target.value }))} placeholder="0" className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Promise Date *</label>
              <input type="date" value={commitmentForm.promisedDate} onChange={e => setCommitmentForm(f => ({ ...f, promisedDate: e.target.value }))} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Committed By</label>
              <input value={commitmentForm.committedBy} onChange={e => setCommitmentForm(f => ({ ...f, committedBy: e.target.value }))} placeholder="Customer contact name" className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Note</label>
              <input value={commitmentForm.note} onChange={e => setCommitmentForm(f => ({ ...f, note: e.target.value }))} placeholder="Additional context" className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>
            </div>
          </div>
          <div className="flex gap-2 mt-3">
            <button onClick={() => setAddingCommitment(false)} className="px-4 py-2 text-[12.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Cancel</button>
            <button onClick={handleAddCommitment} disabled={saving} className="px-5 py-2 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[12.5px] font-medium rounded-lg">
              {saving ? 'Saving…' : 'Record Commitment'}
            </button>
          </div>
        </div>)}

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {loading ? (<div className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => (<div key={i} className="h-16 bg-white rounded-xl animate-pulse border border-[#e0ddd4]"/>))}
          </div>) : (<div className="space-y-3">
            {/* Commitments section */}
            {(view === 'all' || view === 'commitments') && displayCommitments.length > 0 && (<div>
                <div className="flex items-center gap-2 mb-2">
                  <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                  <h3 className="text-[12px] font-semibold uppercase tracking-[0.07em] text-gray-500">Commitments ({displayCommitments.length})</h3>
                </div>
                <div className="bg-white rounded-lg border border-[#e0ddd4] overflow-hidden shadow-sm">
                  <div className="overflow-x-auto max-h-[400px] overflow-y-auto">
                    <table className="w-full text-[12.5px] min-w-[700px]">
                      <thead className="sticky top-0 z-10">
                        <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
                          <th className="text-left px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Customer</th>
                          <th className="text-left px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Invoice</th>
                          <th className="text-right px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Amount</th>
                          <th className="text-center px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Promise Date</th>
                          <th className="text-left px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Committed By</th>
                          <th className="text-center px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Status</th>
                          <th className="text-right px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {displayCommitments.map(c => {
                    const isPastDue = c.status === 'PENDING' && new Date(c.promisedDate) < today;
                    return (<tr key={c.id} className={`hover:bg-[#fafaf7] transition-colors ${isPastDue ? 'bg-amber-50/40' : ''} ${c.status === 'FULFILLED' ? 'opacity-60' : ''}`}>
                              <td className="px-3 py-2 font-semibold text-gray-900">{c.customer?.name || c.customerName || 'Customer unavailable'}</td>
                              <td className="px-3 py-2">
                                {c.invoice ? (<span className="font-mono text-[11px] text-blue-700 bg-blue-50/60 px-1.5 py-0.5 rounded border border-blue-100">{c.invoice.invoiceNumber}</span>) : <span className="text-gray-300">—</span>}
                              </td>
                              <td className="px-3 py-2 text-right font-semibold text-gray-900 tabular-nums">{formatCurrency(c.amount)}</td>
                              <td className="px-3 py-2 text-center">
                                <span className={`text-[12px] font-medium ${isPastDue ? 'text-red-600 font-semibold' : 'text-gray-600'}`}>
                                  {isPastDue && '⚠ '}{formatDate(c.promisedDate)}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-gray-600 text-[12px]">{c.committedBy || <span className="text-gray-300">—</span>}</td>
                              <td className="px-3 py-2 text-center">
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${STATUS_CONFIG[c.status].cls}`}>
                                  {STATUS_CONFIG[c.status].label}
                                </span>
                              </td>
                              <td className="px-3 py-2">
                                <div className="flex items-center justify-end gap-1">
                                  {c.status === 'PENDING' && (<>
                                      <button onClick={() => updateCommitmentStatus(c.id, 'FULFILLED')} disabled={updatingId === c.id} className="px-2 py-1 text-[10.5px] bg-green-600 hover:bg-green-700 text-white rounded disabled:opacity-60">Fulfilled</button>
                                      <button onClick={() => updateCommitmentStatus(c.id, 'BROKEN')} disabled={updatingId === c.id} className="px-2 py-1 text-[10.5px] border border-red-200 text-red-600 rounded hover:bg-red-50 disabled:opacity-60">Broken</button>
                                    </>)}
                                  {c.status === 'BROKEN' && (<button onClick={() => updateCommitmentStatus(c.id, 'PENDING')} disabled={updatingId === c.id} className="px-2 py-1 text-[10.5px] border border-blue-200 text-blue-600 rounded hover:bg-blue-50 disabled:opacity-60">Reopen</button>)}
                                </div>
                              </td>
                            </tr>);
                })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>)}

            {/* Active reminders section */}
            {(view === 'all' || view === 'reminders') && activeReminders.length > 0 && (<div>
                <div className="flex items-center gap-2 mb-2">
                  <svg className="w-4 h-4 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/></svg>
                  <h3 className="text-[12px] font-semibold uppercase tracking-[0.07em] text-gray-500">Reminders ({activeReminders.length})</h3>
                </div>
                <ReminderList reminders={activeReminders} today={today} toggleReminderDone={toggleReminderDone} startEditReminder={startEditReminder} deleteReminder={deleteReminder}/>
              </div>)}

            {/* Done reminders section */}
            {(view === 'all' || view === 'reminders') && showDoneReminders && doneReminders.length > 0 && (<div>
                <div className="flex items-center gap-2 mb-2">
                  <svg className="w-4 h-4 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                  <h3 className="text-[12px] font-semibold uppercase tracking-[0.07em] text-gray-500">Done ({doneReminders.length})</h3>
                </div>
                <ReminderList reminders={doneReminders} today={today} toggleReminderDone={toggleReminderDone} startEditReminder={startEditReminder} deleteReminder={deleteReminder}/>
              </div>)}

            {/* Ongoing reminders section — always visible */}
            {(view === 'all' || view === 'reminders') && ongoingReminders.length > 0 && (<div>
                <div className="flex items-center gap-2 mb-2">
                  <svg className="w-4 h-4 text-teal-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
                  <h3 className="text-[12px] font-semibold uppercase tracking-[0.07em] text-gray-500">Ongoing ({ongoingReminders.length})</h3>
                </div>
                <p className="text-[11px] text-gray-400 mb-2">These reminders auto-reactivate when new invoices match the due date criteria. Marking one done only acknowledges the current instance.</p>
                <ReminderList reminders={ongoingReminders} today={today} toggleReminderDone={toggleReminderDone} startEditReminder={startEditReminder} deleteReminder={deleteReminder}/>
              </div>)}

            {(activeReminders.length === 0 && doneReminders.length === 0 && ongoingReminders.length === 0 && displayCommitments.length === 0) && !loading && (<div className="bg-white border border-[#e0ddd4] rounded-xl p-12 text-center">
                <div className="text-3xl mb-3">📋</div>
                <p className="text-[14px] font-semibold text-gray-700">No follow-ups</p>
                <p className="text-[12px] text-gray-400 mt-1">{search ? 'No results match your search' : 'Create reminders to track follow-ups, record commitments from the dashboard'}</p>
              </div>)}
          </div>)}
      </div>
    </div>);
}
function ReminderList({ reminders, today, toggleReminderDone, startEditReminder, deleteReminder }) {
    return (<div className="space-y-2">
      {reminders.map(r => {
            const due = new Date(r.dueAt);
            const overdue = !r.isDone && due < today;
            const dueToday = !r.isDone && due.toDateString() === today.toDateString();
            const diffDays = Math.ceil((due.getTime() - today.getTime()) / 86400000);
            const rec = r.recurrence;
            return (<div key={r.id} className={`bg-white border rounded-xl px-4 py-3 shadow-sm flex items-start gap-3 transition-all ${r.isDone ? 'border-[#e0ddd4] opacity-60' :
                    overdue ? 'border-red-200 bg-red-50/20' :
                        dueToday ? 'border-amber-200 bg-amber-50/20' :
                            'border-[#e0ddd4] hover:shadow-md'}`}>
            <input type="checkbox" checked={r.isDone} onChange={() => toggleReminderDone(r)} className="mt-0.5 w-4 h-4 rounded accent-[#1b4f99] cursor-pointer shrink-0"/>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`text-[13px] font-semibold ${r.isDone ? 'line-through text-gray-400' : 'text-gray-900'}`}>{r.title}</span>
                {!r.isDone && overdue && <span className="text-[10px] bg-red-100 text-red-700 border border-red-200 px-1.5 py-0.5 rounded font-semibold">Overdue</span>}
                {!r.isDone && dueToday && !overdue && <span className="text-[10px] bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.5 rounded font-semibold">Today</span>}
                {!r.isDone && diffDays > 0 && <span className="text-[10px] bg-gray-100 text-gray-600 border border-gray-200 px-1.5 py-0.5 rounded font-semibold">Triggers in {diffDays}d</span>}
                {r.triggerType === 'relative_to_due_date' && rec?.mode === 'one_time' && !r.isDone && (<span className="text-[10px] bg-purple-50 text-purple-700 border border-purple-200 px-1.5 py-0.5 rounded font-semibold">One-time</span>)}
                {r.triggerType === 'relative_to_due_date' && rec?.mode === 'ongoing' && (<span className="text-[10px] bg-teal-50 text-teal-700 border border-teal-200 px-1.5 py-0.5 rounded font-semibold">Ongoing</span>)}
              </div>
              <div className="flex gap-3 mt-0.5 text-[12px] flex-wrap">
                <span className="text-[#1b4f99] font-medium">{r.customer?.name || 'Customer unavailable'}</span>
                {r.triggerType === 'relative_to_due_date' ? (<span className="text-gray-500">{r.triggerOffset && r.triggerOffset < 0 ? `${Math.abs(r.triggerOffset)}d before` : `${r.triggerOffset}d after`} due date</span>) : (<span className="text-gray-500">Due: {new Date(r.dueAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</span>)}
                {r.recurrence && !('mode' in (r.recurrence || {})) && <span className="text-purple-600 font-medium">↻ {r.recurrence.type}</span>}
              </div>
              {r.note && <p className="mt-1 text-[11.5px] text-gray-500">{r.note}</p>}
              {r.matchingInvoices && r.matchingInvoices.length > 0 && (<div className="mt-3 bg-white border border-[#e0ddd4] rounded-lg overflow-hidden shadow-sm border-l-4 border-l-[#1b4f99]">
                  <div className="overflow-x-auto max-h-[240px] overflow-y-auto">
                    <table className="w-full min-w-[500px] text-[12px] border-collapse">
                      <thead className="sticky top-0 z-10">
                        <tr className="bg-[#f2f0ea] border-b border-[#e0ddd4]">
                          <th className="text-left px-3 py-1.5 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Invoice #</th>
                          <th className="text-center px-3 py-1.5 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Due Date</th>
                          <th className="text-right px-3 py-1.5 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Inv Amt</th>
                          <th className="text-right px-3 py-1.5 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Outstanding</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.matchingInvoices.map(inv => (<tr key={inv.id} className="border-b border-[#edecea] hover:bg-[#fafaf7]">
                            <td className="px-3 py-1.5 font-mono text-[#1b4f99] font-medium text-[11px]">{inv.invoiceNumber}</td>
                            <td className="px-3 py-1.5 text-center text-gray-500 text-[11px]">{new Date(inv.dueDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                            <td className="px-3 py-1.5 text-right text-gray-600 tabular-nums">₹{Number(inv.invoiceAmount).toLocaleString('en-IN')}</td>
                            <td className="px-3 py-1.5 text-right font-semibold text-gray-900 tabular-nums">₹{Number(inv.outstandingAmount).toLocaleString('en-IN')}</td>
                          </tr>))}
                      </tbody>
                    </table>
                  </div>
                </div>)}
            </div>
            <div className="flex flex-col gap-1 shrink-0">
              <button onClick={() => startEditReminder(r)} className="text-gray-300 hover:text-[#1b4f99] transition-colors p-1" title="Edit">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
              </button>
              <button onClick={() => deleteReminder(r.id)} className="text-gray-300 hover:text-red-500 transition-colors p-1" title="Delete">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
              </button>
            </div>
          </div>);
        })}
    </div>);
}
function StatCard({ label, value, sub, borderClass, valueClass, onClick, active }) {
    return (<div onClick={onClick} className={`border border-[#e0ddd4] border-l-4 ${borderClass} rounded-lg px-3 py-2.5 relative overflow-hidden
        ${onClick ? 'cursor-pointer hover:border-[#c5c2ae] hover:shadow-sm' : ''}
        ${active ? 'bg-[#1b4f99] border-l-[#1b4f99] border-[#1b4f99]' : 'bg-white'}
        transition-all`}>
      <p className={`text-[9.5px] font-semibold uppercase tracking-[0.07em] mb-1 ${active ? 'text-white/80' : 'text-gray-400'}`}>{label}</p>
      <p className={`text-[14px] font-semibold leading-none tabular-nums ${active ? 'text-white' : valueClass}`}>{value}</p>
      {sub && <p className={`text-[10px] mt-1 ${active ? 'text-white/70' : 'text-gray-400'}`}>{sub}</p>}
    </div>);
}
