'use client';
import { useState, useEffect } from 'react';
import { useToast } from '@/lib/shared/toast';
import { BLANK_LOCATION, BLANK_LOCATION_LABEL } from '@/lib/shared/utils';

export default function LocationGroupModal({ cust, onClose, onSaved }) {
    const { toast } = useToast();
    const [allLocs, setAllLocs] = useState([]);
    const [groups, setGroups] = useState([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [picker, setPicker] = useState(null);
    function openPicker(gi, el) {
        if (picker?.gi === gi) {
            setPicker(null);
            return;
        }
        const r = el.getBoundingClientRect();
        const dropH = 224;
        const spaceBelow = window.innerHeight - r.bottom - 12;
        const openUp = spaceBelow < dropH && r.top > dropH;
        setPicker({
            gi,
            top: openUp ? Math.max(8, r.top - dropH - 8) : r.bottom + 6,
            left: r.left,
            width: r.width,
        });
    }
    useEffect(() => {
        ;
        (async () => {
            try {
                const res = await fetch(`/api/customers/groups?id=${cust.id}`);
                if (!res.ok)
                    throw new Error('Failed to load');
                const data = await res.json();
                const locs = Array.isArray(data.locations) ? data.locations : [];
                setAllLocs(locs);
                const existing = Array.isArray(data.groups) ? data.groups : [];
                setGroups(existing.map((g) => ({
                    id: g.id,
                    name: g.name,
                    locations: Array.isArray(g.locationTags) ? g.locationTags : [],
                    nameTouched: true,
                })));
            }
            catch {
                toast('Failed to load location data', 'error');
            }
            finally {
                setLoading(false);
            }
        })();
    }, [cust.id, toast]);
    const unassigned = allLocs.filter(l => !groups.some(g => g.locations.includes(l)));
    // Human-readable label for the BLANK pseudo-tag (raw sentinel is stored in DB).
    const locLabel = (l) => (l === BLANK_LOCATION ? BLANK_LOCATION_LABEL : l);
    function addGroup() {
        const name = `${cust.name} (${unassigned.map(locLabel).join(', ')})`;
        setGroups(prev => [...prev, { name, locations: [...unassigned], nameTouched: false }]);
    }
    function renameGroup(idx, name) {
        setGroups(prev => prev.map((g, i) => i === idx ? { ...g, name, nameTouched: true } : g));
    }
    function toggleLoc(idx, loc) {
        setGroups(prev => {
            const next = prev.map((g, i) => i === idx
                ? { ...g, locations: g.locations.includes(loc) ? g.locations.filter(l => l !== loc) : [...g.locations, loc] }
                : { ...g, locations: g.locations.filter(l => l !== loc) }); // a location can only be in one group
            // Auto-update the name until the user types their own
            return next.map((g, i) => {
                if (i !== idx || g.nameTouched)
                    return g;
                return { ...g, name: `${cust.name} (${g.locations.map(locLabel).join(', ')})` };
            });
        });
    }
    function removeGroup(idx) {
        setGroups(prev => prev.filter((_, i) => i !== idx));
    }
    async function save() {
        setSaving(true);
        try {
            const res = await fetch('/api/customers/groups', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    parentId: cust.id,
                    groups: groups.map(g => ({ id: g.id, name: g.name.trim(), locations: g.locations })),
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                toast(data.error || 'Failed to save groups', 'error');
                setSaving(false);
                return;
            }
            toast(`Saved ${data.groups.length} group(s)` + (data.reassigned ? ` · ${data.reassigned} invoice(s) re-routed` : ''));
            onSaved();
        }
        catch {
            toast('Failed to save groups', 'error');
            setSaving(false);
        }
    }
    return (<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-[640px] max-h-[82vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3.5 border-b border-[#e0ddd4] bg-[#f4f3ef] flex items-center justify-between shrink-0">
          <div>
            <h3 className="text-[14px] font-semibold text-gray-900">Split <span className="text-[#1b4f99]">{cust.name}</span> by location</h3>
            <p className="text-[11px] text-gray-500 mt-0.5">
              Each group becomes its own customer line item with its own emails &amp; SREPs. A location can only belong to one group.
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 p-1">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
          {loading ? (<div className="space-y-3">
              {Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-16 bg-gray-100 rounded-lg animate-pulse"/>)}
            </div>) : allLocs.length === 0 ? (<p className="text-[12px] text-gray-500 bg-gray-50 border border-gray-200 rounded-lg px-4 py-6 text-center">
              No location/branch tags found for this customer's invoices. Upload files with a Branch/Location column to enable splitting.
            </p>) : (<div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-gray-500">
                  {allLocs.length} location(s): <span className="font-medium text-gray-700">{allLocs.map(locLabel).join(', ')}</span>
                </span>
                <button onClick={addGroup} className="flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600 font-medium">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/></svg>
                  + Add group
                </button>
              </div>

              {groups.length === 0 && (<p className="text-[11.5px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  No groups yet. Add a group, then tick which locations belong in it. Unticked locations stay under <b>{cust.name}</b>.
                </p>)}

              {groups.map((g, gi) => (<div key={gi} className="border border-[#e0ddd4] rounded-xl bg-white">
                  <div className="flex items-center gap-2 px-3 py-2 bg-[#f9f9f7] border-b border-[#e0ddd4] rounded-t-xl">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 whitespace-nowrap">Group {gi + 1} Name</span>
                    <input value={g.name} onChange={e => renameGroup(gi, e.target.value)} className="flex-1 min-w-0 border border-[#c5c2ae] rounded px-2 py-1 text-[12px] focus:outline-none focus:border-[#1b4f99] bg-white" placeholder="Group name"/>
                    {(<button onClick={() => removeGroup(gi)} title="Remove group" className="text-red-400 hover:text-red-600 p-1">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                      </button>)}
                  </div>
                  <div className="px-3 py-2.5">
                    <div>
                      <button onClick={e => openPicker(gi, e.currentTarget)} className="w-full flex items-center justify-between border border-[#c5c2ae] rounded-lg px-3 py-2 bg-white text-[12px] hover:border-[#1b4f99] transition-colors">
                        <span className={g.locations.length ? 'text-gray-800' : 'text-gray-400'}>
                          {g.locations.length ? g.locations.map(locLabel).join(', ') : 'Select locations…'}
                        </span>
                        <svg className="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/></svg>
                      </button>
                      {picker?.gi === gi && (<div className="fixed z-[60] max-h-56 overflow-y-auto bg-white border border-[#c5c2ae] rounded-lg shadow-xl" style={{ top: picker.top, left: picker.left, width: picker.width }}>
                          <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 bg-[#f9f9f7] border-b border-[#e0ddd4] sticky top-0">
                            Locations
                          </div>
                          {allLocs.map(loc => {
                        const isChecked = g.locations.includes(loc);
                        const ownedElsewhere = groups.some((og, oi) => oi !== gi && og.locations.includes(loc));
                        return (<button key={loc} onClick={() => toggleLoc(gi, loc)} className={`w-full flex items-center gap-2 px-3 py-1.5 text-[12px] hover:bg-[#f4f3ef] ${isChecked ? 'text-gray-900' : ownedElsewhere ? 'text-gray-300' : 'text-gray-600'}`}>
                                <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${isChecked ? 'bg-[#1b4f99] border-[#1b4f99] text-white' : 'border-[#c5c2ae]'}`}>
                                  {isChecked && <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7"/></svg>}
                                </span>
                                {locLabel(loc)}
                                {ownedElsewhere && <span className="ml-auto text-[10px] text-gray-400 italic">in another group</span>}
                              </button>);
                    })}
                        </div>)}
                    </div>
                  </div>
                </div>))}
            </div>)}
        </div>

        <div className="px-5 py-3 border-t border-[#e0ddd4] bg-[#f9f9f7] flex items-center justify-between shrink-0">
          <span className="text-[11px] text-gray-500">
            {unassigned.length > 0
            ? <><b>{unassigned.map(locLabel).join(', ')}</b> stay under <b>{cust.name}</b> (unassigned)</>
            : 'All locations assigned to groups'}
          </span>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-3.5 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">
              Cancel
            </button>
            <button onClick={save} disabled={saving || loading || allLocs.length === 0} className="px-4 py-1.5 text-[12px] bg-[#1b4f99] hover:bg-[#163d80] text-white font-semibold rounded-lg disabled:opacity-50">
              {saving ? 'Saving…' : 'Save groups'}
            </button>
          </div>
        </div>
      </div>
    </div>);
}
