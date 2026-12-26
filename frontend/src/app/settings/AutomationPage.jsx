'use client';
import { useEffect, useState, useCallback } from 'react';
import { formatCurrency } from '@/lib/shared/utils';
import { fetchJson, safeJson } from '@/lib/shared/http';
import { useToast } from '@/lib/shared/toast';
export default function AutomationPage() {
    const [configs, setConfigs] = useState([]);
    const [customers, setCustomers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [running, setRunning] = useState(null);
    const [results, setResults] = useState({});
    const [showModal, setShowModal] = useState(null);
    const [selectedCustomers, setSelectedCustomers] = useState({});
    const [generatingDrafts, setGeneratingDrafts] = useState(false);
    const [settings, setSettings] = useState({});
    const [previewKey, setPreviewKey] = useState(null);
    const [runLog, setRunLog] = useState({});
    const [expandedLog, setExpandedLog] = useState(null);
    const { toast } = useToast();
    useEffect(() => {
        Promise.all([
            fetchJson('/api/automation/config', undefined, []),
            fetch('/api/customers?pageSize=1000').then(async (r) => {
                if (!r.ok) throw new Error(`Customers request failed (${r.status})`);
                const raw = await r.json();
                return Array.isArray(raw) ? raw : (Array.isArray(raw.customers) ? raw.customers : []);
            }),
            fetch('/api/settings').then(async r => { if (!r.ok) throw new Error(`Settings request failed (${r.status})`); return r.json(); }),
            fetch('/api/invoices?page=1&pageSize=5000&includePayments=false').then(async r => { if (!r.ok) throw new Error(`Invoices request failed (${r.status})`); return r.json(); }),
        ]).then(([cfgs, custs, sett, invoiceRaw]) => {
            const invoiceRows = Array.isArray(invoiceRaw.invoices) ? invoiceRaw.invoices : (Array.isArray(invoiceRaw.data) ? invoiceRaw.data : []);
            const byCustomer = new Map();
            for (const invoice of invoiceRows) {
                const cid = invoice.customerId || invoice.customer?.id;
                if (!cid) continue;
                if (!byCustomer.has(cid)) byCustomer.set(cid, []);
                byCustomer.get(cid).push({ ...invoice, daysOverdue: Number(invoice.daysOverdue || 0) });
            }
            setConfigs(Array.isArray(cfgs) ? cfgs : []);
            setCustomers(custs.filter(c => c && c.id).map(c => ({ ...c, invoices: byCustomer.get(c.id) || [] })));
            setSettings(sett && typeof sett === 'object' ? sett : {});
        }).catch(error => { console.error('Automation data load failed:', error); setConfigs([]); setCustomers([]); }).finally(() => setLoading(false));
    }, []);
    const automationLabels = {
        due: { label: 'Due Today', desc: 'Notify customers whose invoices are due today', color: 'blue' },
        followup: { label: 'Follow-up', desc: 'Follow up on overdue invoices', color: 'yellow' },
        srep15: { label: 'Sales Rep Alert', desc: 'Alert sales reps about 15+ day overdue invoices', color: 'orange' },
        head20: { label: 'Head Escalation', desc: 'Escalate 20+ day overdue to Collection Head', color: 'red' },
        watchlist: { label: 'Weekly Watchlist', desc: 'Send weekly watchlist every Monday', color: 'purple' },
    };
    function getEligibleCustomers(key) {
        const cfg = configs.find((c) => c.key === key);
        if (!cfg)
            return [];
        return customers.filter((c) => {
            if (key === 'due')
                return (Array.isArray(c.invoices) ? c.invoices : []).some((inv) => inv.daysOverdue === 0 && inv.daysOverdue >= 0);
            const days = cfg.daysOverdue ?? 0;
            return (Array.isArray(c.invoices) ? c.invoices : []).some((inv) => inv.daysOverdue >= days);
        });
    }
    function getDaysLabel(key) {
        if (key === 'followup') {
            return { prefix: 'Follow-up after:', suffix: 'days from due date' };
        }
        if (key === 'due') {
            return { prefix: 'Trigger at:', suffix: 'days overdue' };
        }
        return { prefix: 'Escalate at:', suffix: 'days overdue' };
    }
    async function updateConfig(id, data) {
        await fetch('/api/automation/config', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, ...data }),
        });
        const res = await fetch('/api/automation/config');
        setConfigs(await safeJson(res, []));
    }
    function buildEmlContent(subject, body, toName, fromEmail) {
        const fullHtml = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head>
<body style="font-family:Arial,sans-serif;font-size:13px;color:#18181b;max-width:700px;margin:0 auto;padding:20px">
${body}
</body></html>`;
        const textBody = body.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        const htmlB64 = btoa(unescape(encodeURIComponent(fullHtml)));
        const boundary = `----=_Part_${Date.now()}`;
        const lines = [
            'X-Unsent: 1',
            fromEmail ? `From: ${fromEmail}` : null,
            `To: ${toName}`,
            `Subject: ${subject}`,
            'MIME-Version: 1.0',
            `Content-Type: multipart/alternative; boundary="${boundary}"`,
            '',
            `--${boundary}`,
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: 7bit',
            '',
            textBody,
            '',
            `--${boundary}`,
            'Content-Type: text/html; charset=UTF-8',
            'Content-Transfer-Encoding: base64',
            '',
            htmlB64,
            '',
            `--${boundary}--`,
        ];
        return lines.filter(l => l !== null).join('\r\n');
    }
    function buildHtmlContent(subject, body) {
        return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head>
<body style="font-family:Arial,sans-serif;font-size:13px;color:#18181b;max-width:700px;margin:0 auto;padding:20px">
<h3>To: ${subject}</h3>
<hr/>
${body}
</body></html>`;
    }
    async function runAutomation(key, generateDrafts = false) {
        setRunning(key);
        const selected = Object.entries(selectedCustomers).filter(([, v]) => v).map(([k]) => k);
        const res = await fetch('/api/automation/run', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key, selectedCustomers: generateDrafts ? [] : selected, generateDrafts }),
        });
        const data = await safeJson(res, {});
        if (generateDrafts && data.drafts) {
            const draftClient = settings.email_draft_client || 'outlook';
            const fromEmail = settings.email_from;
            const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
            if (draftClient === 'outlook') {
                for (let i = 0; i < data.drafts.length; i++) {
                    const draft = data.drafts[i];
                    const emlContent = buildEmlContent(draft.subject, draft.body, draft.customerName, fromEmail);
                    const blob = new Blob([emlContent], { type: 'message/rfc822' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${draft.customerName.replace(/[^a-z0-9]/gi, '_')}_email.eml`;
                    a.click();
                    URL.revokeObjectURL(url);
                    if (i < data.drafts.length - 1)
                        await delay(500);
                }
            }
            else if (draftClient === 'outlook_web' || draftClient === 'outlook_pwa') {
                const draft = data.drafts[0];
                if (draft) {
                    const plainBody = draft.body.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
                    const shortBody = plainBody.length > 1000 ? plainBody.slice(0, 1000) + '…' : plainBody;
                    const a = document.createElement('a');
                    a.href = `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(draft.customerName)}&subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(shortBody)}`;
                    a.target = '_blank';
                    a.rel = 'noopener noreferrer';
                    a.style.display = 'none';
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                }
            }
            else if (draftClient === 'gmail_web') {
                const draft = data.drafts[0];
                if (draft) {
                    const plainBody = draft.body.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
                    const shortBody = plainBody.length > 1000 ? plainBody.slice(0, 1000) + '…' : plainBody;
                    const a = document.createElement('a');
                    a.href = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(draft.customerName)}&su=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(shortBody)}`;
                    a.target = '_blank';
                    a.rel = 'noopener noreferrer';
                    a.style.display = 'none';
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                }
            }
            else {
                for (let i = 0; i < data.drafts.length; i++) {
                    const draft = data.drafts[i];
                    const htmlContent = buildHtmlContent(draft.customerName, draft.body);
                    const blob = new Blob([htmlContent], { type: 'text/html' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${draft.customerName.replace(/[^a-z0-9]/gi, '_')}_email.html`;
                    a.click();
                    URL.revokeObjectURL(url);
                    if (i < data.drafts.length - 1)
                        await delay(500);
                }
            }
        }
        const sentCount = data.sent || 0;
        setResults((prev) => ({ ...prev, [key]: sentCount }));
        if (sentCount > 0) {
            toast(`${sentCount} email${sentCount !== 1 ? 's' : ''} sent`);
            // Fetch recent actions to show who was affected
            const since = new Date(Date.now() - 60000).toISOString();
            const actRes = await fetch(`/api/actions?limit=100`);
            if (actRes.ok) {
                const actData = await actRes.json();
                const acts = Array.isArray(actData.actions) ? actData.actions : Array.isArray(actData) ? actData : [];
                const keyType = `AUTO_EMAIL_${key.toUpperCase()}`;
                const recent = acts.filter(a => a.type === keyType && new Date(a.createdAt) > new Date(Date.now() - 120000));
                const names = recent.map(a => {
                    const match = a.description?.match(/invoice (.*?)$/) || a.description?.match(/: (.+)$/);
                    return { name: a.description?.split(':')[1]?.split('–')[0]?.trim() || 'Customer', email: '' };
                });
                if (names.length > 0)
                    setRunLog(prev => ({ ...prev, [key]: names }));
            }
        }
        setRunning(null);
        setShowModal(null);
    }
    async function generateDrafts(key) {
        setGeneratingDrafts(true);
        const eligible = getEligibleCustomers(key);
        setSelectedCustomers(Object.fromEntries(eligible.map((c) => [c.id, true])));
        setShowModal(key);
        setGeneratingDrafts(false);
    }
    const colorClasses = {
        blue: 'border-blue-200 bg-blue-50',
        yellow: 'border-yellow-200 bg-yellow-50',
        orange: 'border-orange-200 bg-orange-50',
        red: 'border-red-200 bg-red-50',
        purple: 'border-purple-200 bg-purple-50',
    };
    const selectedCount = Object.values(selectedCustomers).filter(Boolean).length;
    const eligible = showModal ? getEligibleCustomers(showModal) : [];
    return (<>
      <main className="flex-1 flex flex-col p-4 md:p-5 gap-3 overflow-hidden bg-[#f4f3ef]">
        <div className="flex items-start justify-between">
          <p className="text-sm text-gray-500">Configure and run automated email/WhatsApp actions. Each automation can be triggered manually or runs on its configured schedule.</p>
        </div>

        <div className="flex-1 overflow-y-auto min-h-0 space-y-4">
        {loading ? (<p className="text-gray-400 text-sm">Loading…</p>) : (<div className="grid gap-4">
            {configs.map((cfg) => {
                const meta = automationLabels[cfg.key];
                if (!meta)
                    return null;
                const eligibleCount = getEligibleCustomers(cfg.key).length;
                return (<div key={cfg.key} className={`rounded-xl border p-5 ${colorClasses[meta.color] || colorClasses.blue}`}>
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="font-semibold text-gray-900">{meta.label}</h3>
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${cfg.isEnabled ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
                          {cfg.isEnabled ? 'Enabled' : 'Disabled'}
                        </span>
                      </div>
                      <p className="text-sm text-gray-600 mb-3">{meta.desc}</p>

                      <div className="flex flex-wrap gap-3 text-xs">
                        {cfg.daysOverdue !== null && cfg.daysOverdue !== undefined && (<div className="flex items-center gap-1.5">
                            <span className="text-gray-500">{getDaysLabel(cfg.key).prefix}</span>
                            <input type="number" value={cfg.daysOverdue ?? ''} min={0} onChange={(e) => {
                            const parsed = Number.parseInt(e.target.value, 10);
                            updateConfig(cfg.id, { daysOverdue: Number.isNaN(parsed) ? 0 : Math.max(0, parsed) });
                        }} className="w-16 border border-gray-300 rounded px-2 py-1 text-xs"/>
                            <span className="text-gray-500">{getDaysLabel(cfg.key).suffix}</span>
                          </div>)}
                        {results[cfg.key] !== undefined && (<button onClick={() => setExpandedLog(expandedLog === cfg.key ? null : cfg.key)} className="flex items-center gap-1.5 text-green-700 font-medium hover:underline">
                            ✓ {results[cfg.key]} emails sent
                            {runLog[cfg.key]?.length ? <span className="text-[10px] ml-1">{expandedLog === cfg.key ? '▲' : '▼'} details</span> : null}
                          </button>)}
                        {expandedLog === cfg.key && runLog[cfg.key]?.length > 0 && (<div className="mt-2 bg-green-50 border border-green-200 rounded-lg p-2.5 text-[11.5px] text-green-800 space-y-0.5">
                            <p className="font-semibold text-[10.5px] uppercase tracking-wide text-green-600 mb-1">Customers affected in last run:</p>
                            {runLog[cfg.key].map((c, i) => <p key={i}>• {c.name}</p>)}
                          </div>)}
                      </div>
                    </div>

                    <div className="flex gap-2 flex-shrink-0 flex-wrap justify-end">
                      <button onClick={() => updateConfig(cfg.id, { isEnabled: !cfg.isEnabled })} className="px-3 py-1.5 text-xs border border-gray-300 rounded-lg bg-white hover:bg-gray-50 font-medium">
                        {cfg.isEnabled ? 'Disable' : 'Enable'}
                      </button>
                      <button onClick={() => setPreviewKey(cfg.key)} title="Dry-run: see who would be affected now" className="px-3 py-1.5 text-xs border border-blue-200 text-blue-700 rounded-lg bg-blue-50 hover:bg-blue-100 font-medium">
                        Preview ({eligibleCount})
                      </button>
                      <button onClick={() => generateDrafts(cfg.key)} disabled={eligibleCount === 0} className="px-3 py-1.5 text-xs border border-gray-300 rounded-lg bg-white hover:bg-gray-50 font-medium">
                        Drafts
                      </button>
                      <button onClick={() => {
                        const el = getEligibleCustomers(cfg.key);
                        setSelectedCustomers(Object.fromEntries(el.map((c) => [c.id, true])));
                        setShowModal(cfg.key);
                    }} disabled={running === cfg.key || !cfg.isEnabled || eligibleCount === 0} className="px-4 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white rounded-lg font-medium">
                        {running === cfg.key ? 'Running…' : 'Run Now'}
                      </button>
                    </div>
                  </div>
                </div>);
            })}
          </div>)}

        {/* Custom Automation Rules */}
        <CustomRulesSection />
        </div>
      </main>

      {/* Dry-Run Preview Modal */}
      {previewKey && (() => {
            const previewCustomers = getEligibleCustomers(previewKey);
            const meta = automationLabels[previewKey];
            return (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={(e) => { if (e.target === e.currentTarget)
                setPreviewKey(null); }}>
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg max-h-[80vh] flex flex-col">
              <div className="px-5 py-4 border-b border-[#e0ddd4] flex items-center justify-between">
                <div>
                  <h3 className="font-semibold text-gray-900">Preview: {meta?.label}</h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {previewCustomers.length === 0
                    ? 'No customers would be affected right now'
                    : `${previewCustomers.length} customer${previewCustomers.length !== 1 ? 's' : ''} would receive this automation if run now`}
                  </p>
                </div>
                <button onClick={() => setPreviewKey(null)} className="text-gray-400 hover:text-gray-600 text-xl">&times;</button>
              </div>
              <div className="flex-1 overflow-y-auto p-4">
                {previewCustomers.length === 0 ? (<div className="text-center py-10">
                    <div className="text-4xl mb-3">✓</div>
                    <p className="text-[13px] text-gray-600 font-medium">No customers qualify right now</p>
                    <p className="text-[12px] text-gray-400 mt-1">Criteria not met for any active customer</p>
                  </div>) : (<div className="space-y-1.5">
                    {previewCustomers.map((c) => (<div key={c.id} className="flex items-center justify-between px-3 py-2.5 bg-[#f4f3ef] rounded-lg text-[13px]">
                        <div>
                          <span className="font-semibold text-gray-900">{c.name}</span>
                          {c.isSnoozed && <span className="ml-2 text-[10.5px] bg-amber-50 text-amber-600 border border-amber-100 px-1.5 py-0.5 rounded">Snoozed — will be skipped</span>}
                        </div>
                        <div className="text-right text-[12px] text-gray-500">
                          <span className="font-medium text-gray-700">{formatCurrency(c.totalOutstanding)}</span>
                          <span className="ml-2 text-red-600">{c.maxDaysOverdue}d overdue</span>
                        </div>
                      </div>))}
                  </div>)}
              </div>
              <div className="px-5 py-3 border-t border-[#e0ddd4] flex justify-end">
                <button onClick={() => setPreviewKey(null)} className="px-4 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-50">Close</button>
              </div>
            </div>
          </div>);
        })()}

      {/* Customer Selection Modal */}
      {showModal && (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg max-h-[80vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#e0ddd4] flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-gray-900">Select Customers</h3>
                <p className="text-xs text-gray-500">{selectedCount} of {eligible.length} selected</p>
              </div>
              <button onClick={() => setShowModal(null)} className="text-gray-400 hover:text-gray-600 text-xl">&times;</button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <div className="mb-3 flex items-center gap-2 pb-3 border-b border-[#e0ddd4]">
                <input type="checkbox" checked={selectedCount === eligible.length} onChange={(e) => setSelectedCustomers(Object.fromEntries(eligible.map((c) => [c.id, e.target.checked])))} className="w-4 h-4"/>
                <span className="text-sm font-medium">Select all</span>
              </div>
              <div className="space-y-2">
                {eligible.map((c) => (<label key={c.id} className="flex items-center gap-3 p-2 hover:bg-gray-50 rounded cursor-pointer">
                    <input type="checkbox" checked={selectedCustomers[c.id] ?? false} onChange={(e) => setSelectedCustomers((prev) => ({ ...prev, [c.id]: e.target.checked }))} className="w-4 h-4"/>
                    <div className="flex-1">
                      <p className="text-sm font-medium text-gray-900">{c.name}</p>
                      <p className="text-xs text-gray-500">
                        {formatCurrency(c.totalOutstanding)} · {c.invoiceCount} invoices · {c.maxDaysOverdue}d overdue
                      </p>
                    </div>
                  </label>))}
              </div>
            </div>
            <div className="px-5 py-3 border-t border-[#e0ddd4] flex gap-2">
              <button onClick={() => runAutomation(showModal, true)} disabled={running === showModal || selectedCount === 0} className="px-4 py-2 text-sm border border-[#c5c2ae] rounded-lg hover:bg-gray-50 font-medium">
                Download Drafts ({selectedCount})
              </button>
              <button onClick={() => runAutomation(showModal, false)} disabled={running === showModal || selectedCount === 0} className="px-4 py-2 text-sm bg-[#1b4f99] hover:bg-[#163d80] text-white rounded-lg font-medium disabled:opacity-50">
                {running === showModal ? 'Sending...' : `Send to ${selectedCount} Customers`}
              </button>
            </div>
          </div>
        </div>)}
    </>);
}
// Condition field definitions with type, category, and display labels
const FIELD_DEFS = {
    // Customer info
    name: { label: 'Customer Name', type: 'string', category: 'Customer' },
    email1: { label: 'Email', type: 'string', category: 'Customer' },
    phone: { label: 'Phone', type: 'string', category: 'Customer' },
    isSnoozed: { label: 'Is Snoozed', type: 'boolean', category: 'Customer' },
    hasEmail: { label: 'Has Email', type: 'boolean', category: 'Customer' },
    hasPhone: { label: 'Has Phone', type: 'boolean', category: 'Customer' },
    note: { label: 'Note', type: 'string', category: 'Customer' },
    // Financial
    totalOutstanding: { label: 'Total Outstanding (₹)', type: 'number', category: 'Financial' },
    totalOverdue: { label: 'Total Overdue (₹)', type: 'number', category: 'Financial' },
    totalInvoiceAmount: { label: 'Total Invoice Amt (₹)', type: 'number', category: 'Financial' },
    creditLimit: { label: 'Credit Limit (₹)', type: 'number', category: 'Financial' },
    creditUsage: { label: 'Credit Usage (%)', type: 'number', category: 'Financial' },
    // Overdue
    maxDaysOverdue: { label: 'Max Days Overdue', type: 'number', category: 'Overdue' },
    minDaysOverdue: { label: 'Min Days Overdue', type: 'number', category: 'Overdue' },
    invoiceCount: { label: 'Invoice Count', type: 'number', category: 'Overdue' },
    invoiceCountOverdue: { label: 'Overdue Invoice Count', type: 'number', category: 'Overdue' },
    isOverdue: { label: 'Has Overdue', type: 'boolean', category: 'Overdue' },
    // Payment pattern
    payPattern: { label: 'Pay Pattern (avg delay days)', type: 'number', category: 'Payment Pattern' },
    // Commitments
    hasBrokenCommitment: { label: 'Has Broken Commitment', type: 'boolean', category: 'Commitments' },
    hasPendingCommitment: { label: 'Has Pending Commitment', type: 'boolean', category: 'Commitments' },
    commitmentCountNonFulfilled: { label: 'Open Commitments Count', type: 'number', category: 'Commitments' },
};
const FIELD_CATEGORIES = [...new Set(Object.values(FIELD_DEFS).map(d => d.category))];
const NUMERIC_OPS = [
    { v: 'gt', l: '>' }, { v: 'gte', l: '>=' }, { v: 'lt', l: '<' }, { v: 'lte', l: '<=' },
    { v: 'eq', l: '=' }, { v: 'neq', l: '≠' }, { v: 'between', l: 'between' },
];
const STRING_OPS = [
    { v: 'eq', l: '=' }, { v: 'neq', l: '≠' }, { v: 'contains', l: 'contains' },
    { v: 'notContains', l: 'not contains' }, { v: 'startsWith', l: 'starts with' },
    { v: 'endsWith', l: 'ends with' }, { v: 'isEmpty', l: 'is empty' }, { v: 'isNotEmpty', l: 'not empty' },
];
const BOOL_OPS = [{ v: 'eq', l: 'is' }];
const DATE_OPS = [
    { v: 'before', l: 'before' }, { v: 'after', l: 'after' },
    { v: 'onOrBefore', l: 'on or before' }, { v: 'onOrAfter', l: 'on or after' },
];
function getOpsForType(type) {
    if (type === 'number')
        return NUMERIC_OPS;
    if (type === 'boolean')
        return BOOL_OPS;
    if (type === 'date')
        return DATE_OPS;
    return STRING_OPS;
}
function formatActionDisplay(action) {
    try {
        const p = JSON.parse(action);
        if (typeof p === 'object') {
            const labels = {
                email: 'Send Email', whatsapp: 'Send WhatsApp', log: 'Log Only',
                snooze: 'Snooze', add_note: 'Add Note', mark_paid: 'Mark Paid',
                mark_unpaid: 'Mark Unpaid',
            };
            let s = labels[p.type] || p.type;
            if (p.target && p.target !== 'customer')
                s += ` → ${p.target.replace(/_/g, ' ')}`;
            if (p.type === 'snooze' && p.value)
                s += ` (${p.value}d)`;
            if (p.type === 'add_note' && p.value)
                s += `: "${p.value}"`;
            return s;
        }
    }
    catch { }
    return action.replace(':', ' → ').replace(/_and_/g, ' + ');
}
function createEmptyCond() {
    return { id: Math.random().toString(36).slice(2), field: 'maxDaysOverdue', op: 'gte', value: '30' };
}
function CustomRulesSection() {
    const [rules, setRules] = useState([]);
    const [adding, setAdding] = useState(false);
    const [name, setName] = useState('');
    const [logic, setLogic] = useState('AND');
    const [condTree, setCondTree] = useState([createEmptyCond()]);
    const [actionType, setActionType] = useState('email');
    const [actionTarget, setActionTarget] = useState('customer');
    // Action config extras
    const [actionValue, setActionValue] = useState('7');
    const [actionNote, setActionNote] = useState('');
    const [saving, setSaving] = useState(false);
    // Run state
    const [runningId, setRunningId] = useState(null);
    const [runResults, setRunResults] = useState(null);
    const [previewId, setPreviewId] = useState(null);
    const [previewResults, setPreviewResults] = useState(null);
    const [runLog, setRunLog] = useState({});
    const { toast } = useToast();
    const load = useCallback(async () => {
        const rulesRes = await fetch('/api/automation/rules');
        if (rulesRes.ok)
            setRules(await rulesRes.json());
    }, []);
    useEffect(() => { load(); }, [load]);
    function resetForm() {
        setName('');
        setCondTree([createEmptyCond()]);
        setLogic('AND');
        setActionType('email');
        setActionTarget('customer');
        setActionValue('7');
        setActionNote('');
    }
    function updateCond(idx, patch) {
        setCondTree(c => c.map((cond, j) => j === idx ? { ...cond, ...patch } : cond));
    }
    function addCondition() { setCondTree(c => [...c, createEmptyCond()]); }
    function removeCondition(i) { setCondTree(c => c.length > 1 ? c.filter((_, j) => j !== i) : c); }
    function buildConditionsPayload() {
        const conditions = condTree.map(c => ({ field: c.field, op: c.op, value: c.value }));
        return { logic, conditions };
    }
    function buildActionConfig() {
        switch (actionType) {
            case 'email': return { type: 'email', target: actionTarget };
            case 'whatsapp': return { type: 'whatsapp', target: actionTarget };
            case 'log': return { type: 'log' };
            case 'snooze': return { type: 'snooze', value: actionValue || '7' };
            case 'add_note': return { type: 'add_note', value: actionNote || 'Flagged by automation rule' };
            case 'mark_paid': return { type: 'mark_paid' };
            case 'mark_unpaid': return { type: 'mark_unpaid' };
            default: return { type: actionType, target: actionTarget };
        }
    }
    function buildActionString() {
        if (actionType === 'email' || actionType === 'whatsapp') {
            return `${actionType}:${actionTarget}`;
        }
        return JSON.stringify(buildActionConfig());
    }
    async function handleSave() {
        if (!name.trim() || condTree.length === 0) {
            toast('Name and at least one condition required', 'error');
            return;
        }
        setSaving(true);
        try {
            const res = await fetch('/api/automation/rules', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: name.trim(),
                    conditions: buildConditionsPayload(),
                    actionConfig: actionType === 'email' || actionType === 'whatsapp' ? undefined : buildActionConfig(),
                    action: buildActionString(),
                }),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                toast(err.error || 'Failed to save rule', 'error');
                setSaving(false);
                return;
            }
            setSaving(false);
            setAdding(false);
            resetForm();
            toast('Custom rule created');
            await load();
        }
        catch (e) {
            toast('Network error saving rule', 'error');
            setSaving(false);
        }
    }
    async function toggleRule(r) {
        await fetch('/api/automation/rules', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: r.id, isEnabled: !r.isEnabled }) });
        load();
    }
    async function deleteRule(id) {
        await fetch(`/api/automation/rules?id=${id}`, { method: 'DELETE' });
        toast('Rule deleted', 'info');
        load();
    }
    async function runRule(ruleId, dryRun) {
        if (!dryRun)
            setRunningId(ruleId);
        try {
            const res = await fetch('/api/automation/rules/run', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ruleId, dryRun }),
            });
            const data = await res.json();
            if (data.results?.[0]) {
                const r = data.results[0];
                if (dryRun) {
                    setPreviewResults({ customers: r.customers, count: r.matchedCount });
                }
                else {
                    setRunResults({ ruleId: r.ruleId, matched: r.customers, executed: r.executedCount, errors: r.errors });
                    setRunLog(prev => ({ ...prev, [ruleId]: { time: new Date().toLocaleTimeString(), count: r.executedCount } }));
                    toast(`${r.executedCount} customer(s) processed by "${r.ruleName}"`);
                    if (r.errors.length > 0)
                        toast(`${r.errors.length} error(s) occurred`, 'error');
                }
            }
        }
        catch (e) {
            toast('Error running rule', 'error');
        }
        setRunningId(null);
    }
    // ── Render conditions for display ──
    function renderConditions(conds) {
        if (!conds)
            return '';
        const cs = conds.conditions || [];
        return cs.map((c) => {
            const def = FIELD_DEFS[c.field];
            if (!def)
                return `${c.field} ${c.op} ${c.value}`;
            const opLabel = getOpsForType(def.type).find(o => o.v === c.op)?.l || c.op;
            return `${def.label} ${opLabel} ${c.value}`;
        }).join(` ${conds.logic} `);
    }
    const ACTIONS_LIST = [
        { value: 'email', label: 'Send Email' },
        { value: 'whatsapp', label: 'Send WhatsApp' },
        { value: 'log', label: 'Log Activity Only' },
        { value: 'snooze', label: 'Snooze Customer' },
        { value: 'add_note', label: 'Add Note to Customer' },
        { value: 'mark_paid', label: 'Mark All Invoices Paid' },
        { value: 'mark_unpaid', label: 'Mark All Invoices Unpaid' },
    ];
    return (<div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-semibold text-gray-900 text-[14px]">Custom Automation Rules</h3>
          <p className="text-[12px] text-gray-500 mt-0.5">Build powerful rules with advanced conditions and actions. Now executable in real-time.</p>
        </div>
        <button onClick={() => setAdding(v => !v)} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#18181b] hover:bg-[#2d2c28] text-white rounded-lg text-[12px] font-medium transition-colors">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/></svg>
          New Rule
        </button>
      </div>

      {adding && (<div className="bg-white border border-[#e0ddd4] rounded-xl p-5 shadow-sm space-y-3">
          <input value={name} onChange={e => setName(e.target.value)} placeholder="Rule name (e.g. Escalate 60+ day overdue >₹1L)" className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white"/>

          {/* Logic selector */}
          <div className="flex items-center gap-2">
            <span className="text-[12px] text-gray-500">Trigger when</span>
            <select value={logic} onChange={e => setLogic(e.target.value)} className="border border-[#c5c2ae] rounded-lg px-2 py-1 text-[12.5px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] font-semibold">
              <option value="AND">ALL conditions match (AND)</option>
              <option value="OR">ANY condition matches (OR)</option>
            </select>
          </div>

          {/* Condition builder */}
          <div className="space-y-2">
            {condTree.map((cond, i) => {
                const fdef = FIELD_DEFS[cond.field || ''] || { type: 'number', label: cond.field };
                const ops = getOpsForType(fdef.type);
                const needsValue = !['isEmpty', 'isNotEmpty'].includes(cond.op || '');
                return (<div key={cond.id} className="flex items-center gap-2 flex-wrap">
                  {i > 0 && <span className="text-[11px] font-semibold text-blue-600 w-8">{logic}</span>}
                  {i === 0 && <span className="text-[11px] text-gray-400 w-8">IF</span>}

                  {/* Field selector with categories */}
                  <select value={cond.field} onChange={e => updateCond(i, { field: e.target.value, op: 'gte', value: '30' })} className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[11.5px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] min-w-[140px]">
                    {FIELD_CATEGORIES.map(cat => (<optgroup key={cat} label={cat}>
                        {Object.entries(FIELD_DEFS).filter(([, d]) => d.category === cat).map(([k, d]) => (<option key={k} value={k}>{d.label}</option>))}
                      </optgroup>))}
                  </select>

                  {/* Operator selector */}
                  <select value={cond.op} onChange={e => updateCond(i, { op: e.target.value })} className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[11.5px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] w-auto">
                    {ops.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
                  </select>

                  {/* Value input */}
                  {needsValue && (fdef.type === 'boolean' ? (<select value={cond.value || 'true'} onChange={e => updateCond(i, { value: e.target.value })} className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[11.5px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] w-20">
                        <option value="true">True</option>
                        <option value="false">False</option>
                      </select>) : cond.op === 'between' ? (<span className="flex items-center gap-1 text-[11px] text-gray-500">
                        <input value={cond.value || ''} onChange={e => updateCond(i, { value: e.target.value })} className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[11.5px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] w-20" placeholder="min"/>
                        <span>and</span>
                        <input className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[11.5px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] w-20" placeholder="max" disabled/>
                      </span>) : fdef.type === 'date' ? (<input type="date" value={cond.value || ''} onChange={e => updateCond(i, { value: e.target.value })} className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[11.5px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] w-36"/>) : (<input value={cond.value || ''} onChange={e => updateCond(i, { value: e.target.value })} className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[11.5px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] w-24" placeholder={fdef.type === 'number' ? 'e.g. 50000' : 'value'}/>))}

                  {condTree.length > 1 && (<button onClick={() => removeCondition(i)} className="text-red-400 hover:text-red-600 text-[13px] px-1" title="Remove condition">✕</button>)}
                </div>);
            })}
            <button onClick={addCondition} className="text-[12px] text-blue-600 hover:underline">+ Add condition</button>
          </div>

          {/* Action selection */}
          <div className="bg-[#f4f3ef] rounded-lg p-3 space-y-2">
            <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-gray-400">When triggered, do this:</p>
            <div className="flex items-center gap-3 flex-wrap">
              <select value={actionType} onChange={e => { setActionType(e.target.value); setActionTarget('customer'); }} className="border border-[#c5c2ae] rounded-lg px-2.5 py-1.5 text-[12.5px] bg-white focus:outline-none focus:border-[#1b4f99]">
                {ACTIONS_LIST.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
              </select>

              {/* Action-specific options */}
              {(actionType === 'email' || actionType === 'whatsapp') && (<>
                  <span className="text-[12px] text-gray-500">to</span>
                  <select value={actionTarget} onChange={e => setActionTarget(e.target.value)} className="border border-[#c5c2ae] rounded-lg px-2.5 py-1.5 text-[12.5px] bg-white focus:outline-none focus:border-[#1b4f99]">
                    <option value="customer">Customer</option>
                    <option value="head">Collection Head</option>
                  </select>
                </>)}

              {actionType === 'snooze' && (<>
                  <span className="text-[12px] text-gray-500">for</span>
                  <input type="number" value={actionValue} min={1} onChange={e => setActionValue(e.target.value)} className="border border-[#c5c2ae] rounded-lg px-2.5 py-1.5 text-[12.5px] bg-white focus:outline-none focus:border-[#1b4f99] w-16"/>
                  <span className="text-[12px] text-gray-500">days</span>
                </>)}

              {actionType === 'add_note' && (<>
                  <span className="text-[12px] text-gray-500">text:</span>
                  <input value={actionNote} onChange={e => setActionNote(e.target.value)} placeholder="Note to add to customer" className="border border-[#c5c2ae] rounded-lg px-2.5 py-1.5 text-[12.5px] bg-white focus:outline-none focus:border-[#1b4f99] flex-1 min-w-[200px]"/>
                </>)}
            </div>
          </div>

          <div className="flex gap-2 pt-1">
            <button onClick={() => { setAdding(false); resetForm(); }} className="px-4 py-2 text-[12.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Cancel</button>
            <button onClick={handleSave} disabled={saving} className="px-5 py-2 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[12.5px] font-medium rounded-lg">
              {saving ? 'Saving…' : 'Create Rule'}
            </button>
          </div>
        </div>)}

      {/* Run Results Banner */}
      {runResults && (<div className="bg-green-50 border border-green-200 rounded-xl p-4 text-[12.5px] text-green-800 space-y-1">
          <div className="flex items-center justify-between">
            <p className="font-semibold">✓ Rule executed: {runResults.executed} customer(s) processed</p>
            <button onClick={() => setRunResults(null)} className="text-green-500 hover:text-green-700">&times;</button>
          </div>
          {runResults.matched.length > 0 && (<p className="text-green-600">Matched: {runResults.matched.join(', ').slice(0, 200)}</p>)}
          {runResults.errors.length > 0 && (<div className="bg-red-50 border border-red-200 rounded p-2 text-red-700">
              <p className="font-semibold">Errors ({runResults.errors.length}):</p>
              {runResults.errors.map((e, i) => <p key={i} className="text-[11px]">• {e}</p>)}
            </div>)}
        </div>)}

      {/* Preview Modal */}
      {previewId && previewResults && (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={(e) => { if (e.target === e.currentTarget) {
            setPreviewId(null);
            setPreviewResults(null);
        } }}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg max-h-[80vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#e0ddd4] flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-gray-900">Preview Results</h3>
                <p className="text-xs text-gray-500">{previewResults.count} customer(s) would match this rule</p>
              </div>
              <button onClick={() => { setPreviewId(null); setPreviewResults(null); }} className="text-gray-400 hover:text-gray-600 text-xl">&times;</button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              {previewResults.count === 0 ? (<div className="text-center py-10 text-gray-400 text-[13px]">No customers match the conditions</div>) : (<div className="space-y-1.5">
                  {previewResults.customers.map((name, i) => (<div key={i} className="px-3 py-2 bg-[#f4f3ef] rounded-lg text-[13px]">
                      <span className="font-medium text-gray-800">{name}</span>
                    </div>))}
                </div>)}
            </div>
            <div className="px-5 py-3 border-t border-[#e0ddd4] flex justify-end">
              <button onClick={() => { setPreviewId(null); setPreviewResults(null); }} className="px-4 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-50">Close</button>
            </div>
          </div>
        </div>)}

      {/* Rule list */}
      {rules.length === 0 && !adding ? (<div className="bg-white border border-[#e0ddd4] rounded-xl p-8 text-center text-gray-400">
          <p className="text-[13px]">No custom rules yet — click "New Rule" to create one</p>
        </div>) : (<div className="space-y-2">
          {rules.map(r => {
                const conds = r.conditions;
                return (<div key={r.id} className={`bg-white border rounded-xl p-4 shadow-sm ${r.isEnabled ? 'border-[#e0ddd4]' : 'border-gray-200 opacity-60'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-[13px] text-gray-900">{r.name}</span>
                      <span className={`text-[10.5px] px-1.5 py-0.5 rounded border font-semibold ${r.isEnabled ? 'bg-green-50 text-green-700 border-green-200' : 'bg-gray-100 text-gray-500 border-gray-200'}`}>
                        {r.isEnabled ? 'Enabled' : 'Disabled'}
                      </span>
                      {runLog[r.id] && (<span className="text-[10px] text-gray-400">Last run: {runLog[r.id].time} ({runLog[r.id].count} processed)</span>)}
                    </div>
                    <p className="text-[12px] text-gray-500 mt-0.5">
                      {renderConditions(conds)}
                    </p>
                    <p className="text-[11.5px] text-blue-600 mt-0.5">
                      → {formatActionDisplay(r.action)}
                    </p>
                  </div>
                  <div className="flex gap-1.5 shrink-0 flex-wrap justify-end">
                    <button onClick={() => { setPreviewId(r.id); runRule(r.id, true); }} className="px-2.5 py-1 text-[11px] border border-blue-200 text-blue-700 rounded-md hover:bg-blue-50 font-medium">
                      Preview
                    </button>
                    <button onClick={() => runRule(r.id, false)} disabled={runningId === r.id || !r.isEnabled} className="px-2.5 py-1 text-[11px] bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-white rounded-md font-medium">
                      {runningId === r.id ? 'Running…' : 'Run Now'}
                    </button>
                    <button onClick={() => toggleRule(r)} className="px-2.5 py-1 text-[11px] border border-[#c5c2ae] rounded-md hover:bg-[#f4f3ef] text-gray-600">
                      {r.isEnabled ? 'Disable' : 'Enable'}
                    </button>
                    <button onClick={() => deleteRule(r.id)} className="px-2.5 py-1 text-[11px] border border-red-200 text-red-600 rounded-md hover:bg-red-50">Delete</button>
                  </div>
                </div>
              </div>);
            })}
        </div>)}
    </div>);
}
