'use client';
import { useState, useRef, useEffect, useCallback } from 'react';
import { useToast } from '@/lib/toast';
import MoreMenu from '@/components/upload/MoreMenu';
import { useCanUpload } from '@/lib/useCanUpload';

// ── People Directory Tab ───────────────────────────────────────────────────────
const ROLE_LABELS = {
    '': '—', SALES_TEAM: 'Sales Team',
    COLLECTION_HEAD: 'Colln Head', OPS_HEAD: 'Ops Head',
};
const ROLE_KEYS = ['', 'SALES_TEAM', 'COLLECTION_HEAD', 'OPS_HEAD'];
export default function PeopleDirectoryTab() {
    const [staff, setStaff] = useState([]);
    const [loading, setLoading] = useState(true);
    const [rowEdits, setRowEdits] = useState({});
    const [newForm, setNewForm] = useState({ name: '', email: '', phone: '', role: 'SALES_TEAM' });
    const [saving, setSaving] = useState(null);
    const [adding, setAdding] = useState(false);
    const [search, setSearch] = useState('');
    const peopleRef = useRef(null);
    const canUpload = useCanUpload();
    const { toast } = useToast();
    const load = useCallback(async () => {
        setLoading(true);
        const res = await fetch('/api/staff');
        if (res.ok) {
            const raw = await res.json();
            setStaff(Array.isArray(raw) ? raw : []);
        }
        setLoading(false);
    }, []);
    useEffect(() => { load(); }, [load]);
    async function handleAdd() {
        if (!newForm.name)
            return;
        setSaving('new');
        await fetch('/api/staff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newForm) });
        setSaving(null);
        setNewForm({ name: '', email: '', phone: '', role: 'SALES_TEAM' });
        toast('Person added');
        load();
    }
    async function handleSaveRow(s) {
        const e = rowEdits[s.id];
        if (!e)
            return;
        setSaving(s.id);
        await fetch('/api/staff', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: s.id, ...e }) });
        setSaving(null);
        setRowEdits(prev => { const n = { ...prev }; delete n[s.id]; return n; });
        toast('Updated');
        load();
    }
    async function handleDelete(id) {
        if (!window.confirm('Remove this person from the directory?'))
            return;
        await fetch(`/api/staff?id=${id}`, { method: 'DELETE' });
        toast('Removed', 'info');
        load();
    }
    function getRowEdit(s) {
        return rowEdits[s.id] ?? { name: s.name, email: s.email || '', phone: s.phone || '', role: s.role };
    }
    const filtered = staff.filter(s => !search || s.name.toLowerCase().includes(search.toLowerCase()));
    const inp = 'border border-[#c5c2ae] rounded px-1.5 py-1 text-[12px] focus:outline-none focus:border-[#1b4f99] focus:ring-1 focus:ring-blue-100 w-full bg-white';
    return (<div className="master-data-panel master-data-people bg-white border border-[#e0ddd4] rounded-xl shadow-sm overflow-hidden flex flex-col">
      {/* Header */}
      <div className="px-3 py-1.5 bg-[#f4f7ff] border-b border-[#e0ddd4] text-[11px] text-[#4c5a71]">People in this directory are your team members (salespeople, ops, collection heads). They are not system users — add them here to assign to customers. Changes save immediately on clicking Save.</div>
      <div className="px-3 py-2 border-b border-[#e0ddd4] flex flex-wrap items-center gap-3">
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/>
          </svg>
          <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search people…" className={`pl-8 pr-3 py-1.5 border rounded-full text-[12px] w-44 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 bg-white ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-[#c5c2ae]'}`}/>
        </div>
        <span className="text-[11.5px] text-gray-500">{staff.length} people</span>
        <div className="ml-auto flex gap-2">
          <button type="button" onClick={() => setAdding(v => !v)} className="h-8 px-3 rounded-lg bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12px] font-semibold">+ Person</button>
          <MoreMenu items={[
            ...(canUpload ? [{ label: 'Import from Excel', onClick: () => peopleRef.current?.click() }] : []),
            { label: 'Export to Excel', disabled: !staff.length, onClick: async () => {
              const { exportToExcel } = await import('@/lib/excel');
              exportToExcel(staff.map(s => ({ Name: s.name, Email: s.email || '', Phone: s.phone || '', Role: ROLE_LABELS[s.role] || s.role })), 'People_Directory', 'People Directory');
              toast('Exported');
            } },
          ]} />
        </div>
        <input ref={peopleRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" className="hidden" onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f)
                return;
            const fd = new FormData();
            fd.append('file', f);
            await fetch('/api/upload?type=people', { method: 'POST', body: fd });
            e.target.value = '';
            load();
        }}/>
      </div>

      {adding && (<div className="master-data-add-form px-4 py-3 bg-[#f9f9f7] border-b border-[#e0ddd4]">
        <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-2">Add New Person</p>
        <div className="flex items-center gap-2 flex-wrap">
          <input value={newForm.name} onChange={e => setNewForm({ ...newForm, name: e.target.value })} placeholder="Full name *" className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] w-40 bg-white"/>
          <input value={newForm.email} onChange={e => setNewForm({ ...newForm, email: e.target.value })} placeholder="email@company.com" className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] w-48 bg-white"/>
          <input value={newForm.phone} onChange={e => setNewForm({ ...newForm, phone: e.target.value })} placeholder="+91…" className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] w-28 bg-white"/>
          <select value={newForm.role} onChange={e => setNewForm({ ...newForm, role: e.target.value })} className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] bg-white w-36">
            {ROLE_KEYS.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </select>
          <button onClick={handleAdd} disabled={saving === 'new' || !newForm.name} className="px-3 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12px] font-medium rounded disabled:opacity-60">
            {saving === 'new' ? '…' : '+ Add'}
          </button>
        </div>
      </div>)}

      {/* v16-style inline editable table */}
      <div className="master-data-table-wrap overflow-x-auto overflow-y-auto flex-1" style={{ maxHeight: 'calc(100vh - 380px)' }}>
        {loading ? (<div className="text-center py-10 text-gray-400 text-[13px]">Loading…</div>) : (<table className="w-full text-[12px]">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
                <th className="text-left px-4 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] min-w-[160px]">Name</th>
                <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Phone</th>
                <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Email</th>
                <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Role</th>
                <th className="px-2 py-2 w-[100px]"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0efe9]">
              {filtered.map(s => {
                const e = getRowEdit(s);
                const dirty = !!rowEdits[s.id];
                return (<tr key={s.id} className={`${dirty ? 'bg-blue-50/20' : 'hover:bg-[#fafaf7]'} transition-colors`}>
                    <td className="px-4 py-1">
                      <input value={e.name} onChange={ev => setRowEdits(p => ({ ...p, [s.id]: { ...getRowEdit(s), ...p[s.id], name: ev.target.value } }))} className={inp} placeholder="Full name *" style={{ width: 160 }} required/>
                    </td>
                    <td className="px-2 py-1">
                      <input value={e.phone} onChange={ev => setRowEdits(p => ({ ...p, [s.id]: { ...getRowEdit(s), ...p[s.id], phone: ev.target.value } }))} className={inp} placeholder="+91…" style={{ width: 120 }}/>
                    </td>
                    <td className="px-2 py-1">
                      <input value={e.email} onChange={ev => setRowEdits(p => ({ ...p, [s.id]: { ...getRowEdit(s), ...p[s.id], email: ev.target.value } }))} className={inp} placeholder="email@company.com" style={{ width: 180 }}/>
                    </td>
                    <td className="px-2 py-1">
                      <select value={e.role} onChange={ev => setRowEdits(p => ({ ...p, [s.id]: { ...getRowEdit(s), ...p[s.id], role: ev.target.value } }))} className="border border-[#c5c2ae] rounded px-1.5 py-1 text-[12px] focus:outline-none focus:border-[#1b4f99] bg-white w-28">
                        {ROLE_KEYS.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                      </select>
                    </td>
                    <td className="px-2 py-1 text-right">
                      <div className="flex justify-end gap-1">
                        {dirty && (<button onClick={() => handleSaveRow(s)} disabled={saving === s.id} className="px-2 py-1 text-[10.5px] bg-[#1b4f99] text-white rounded disabled:opacity-60">
                            {saving === s.id ? '…' : 'Save'}
                          </button>)}
                        <button onClick={() => handleDelete(s.id)} className="px-2 py-1 text-[10.5px] border border-red-200 text-red-600 rounded hover:bg-red-50">✕</button>
                      </div>
                    </td>
                  </tr>);
            })}
            </tbody>
          </table>)}
      </div>
    </div>);
}
