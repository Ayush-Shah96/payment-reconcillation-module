'use client';
import { useState, useEffect, useRef } from 'react';
import { formatCurrency, getCustomerEmails, getCustomerCcEmails } from '@/lib/shared/utils';
import { getEnabledColumns, getColumnDef } from '@/lib/shared/invoiceColumns';
import { useCompanyName } from '@/lib/collections/useCompanyName';
import { useToast } from '@/lib/shared/toast';
import { DEFAULT_TEMPLATES } from '@/lib/shared/defaultTemplates';
const MODES = [
    { key: 'ext', label: 'Format 1 – Due + Not Due Invoices' },
    { key: 'int', label: 'Format 2 – Internal Follow-up' },
    { key: 'esc', label: 'Format 3' },
    { key: 'f4', label: 'Format 4' },
    { key: 'f5', label: 'Format 5' },
    { key: 'custom', label: 'Custom' },
];
// ── Convert plain text template to HTML ───────────────────────────────────────
function textToHtml(text) {
    const withStrong = text.replace(/\*(.*?)\*/g, '<strong>$1</strong>');
    const paragraphs = withStrong.split(/\n\n+/);
    return paragraphs
        .map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`)
        .join('');
}
// ── Resolve SALESMEN_EMAILS from selected invoices ────────────────────────────
function resolveSalesmenEmails(selectedInvoices, staffNameEmailMap) {
    const names = new Set();
    for (const inv of selectedInvoices) {
        const salesman = inv.extraFields?.Salesman;
        if (salesman && typeof salesman === 'string' && salesman.trim()) {
            names.add(salesman.trim().toLowerCase());
        }
    }
    const emails = [];
    for (const name of names) {
        const email = staffNameEmailMap.get(name);
        if (email)
            emails.push(email);
    }
    return [...new Set(emails)].join(', ');
}
// ── Simple inline token resolution (kept local, no shared module) ─────────────
// Legacy aliases are mapped to the renamed CAPS tokens so old saved templates
// still work without a DB rewrite.
const TOKEN_ALIASES_OLD = {
    'Company Name': 'OUR_COMPANY_NAME',
    COMPANY_NAME: 'OUR_COMPANY_NAME',
    OUTSTANDING_AMT: 'TOTAL_OUTSTANDING_AMOUNT',
    Outstanding_Amt: 'TOTAL_OUTSTANDING_AMOUNT',
    OVERDUE_AMT: 'OVERDUE_AMOUNT',
    DAYS_OVERDUE: 'MAX_DAYS_OVERDUE',
    Customer_Emails: 'CUSTOMER_TO_EMAILS',
    Customer_CC_Emails: 'CUSTOMER_CC_EMAILS',
    'Overdue table': 'OVERDUE_TABLE',
    'Not Due Table': 'NOT_DUE_TABLE',
    NON_OVERDUE_TABLE: 'NOT_DUE_TABLE',
    NON_OVERDUE_TABLE_TOTAL: 'NOT_DUE_TABLE_TOTAL',
    'All Outstanding Table': 'ALL_OUTSTANDING_TABLE',
};
function canonicalizeTokens(text) {
    let out = text;
    for (const [alias, canonical] of Object.entries(TOKEN_ALIASES_OLD)) {
        out = out.split(`{{${alias}}}`).join(`{{${canonical}}}`);
    }
    return out;
}
function bodyForMode(modeKey, body) {
    let canonical = canonicalizeTokens(body || '');
    if (modeKey !== 'ext')
        return canonical;

    // Format 1 is now the single customer-facing format. Always keep distinct
    // overdue and not-due table tokens so each section can be selected and hidden
    // independently. Convert the old all-in-one token into the two sections.
    canonical = canonical
        .split('{{ALL_OUTSTANDING_TABLE}}').join('{{OVERDUE_TABLE}}')
        .split(LEGACY_TABLE_TOKEN).join('{{OVERDUE_TABLE}}');
    if (!canonical.includes('{{OVERDUE_TABLE}}'))
        canonical = `${canonical.trimEnd()}\n\n{{OVERDUE_TABLE}}`;
    if (!canonical.includes('{{NOT_DUE_TABLE}}')) {
        const at = canonical.indexOf('{{OVERDUE_TABLE}}') + '{{OVERDUE_TABLE}}'.length;
        canonical = canonical.slice(0, at) + '\n\n{{NOT_DUE_TABLE}}' + canonical.slice(at);
    }
    return canonical;
}
function resolveTokens(text, values) {
    let out = canonicalizeTokens(text);
    for (const [name, val] of Object.entries(values)) {
        out = out.split(`{{${name}}}`).join(val);
    }
    return out;
}
// ── Resolve tokens in plain text (for subject line) ───────────────────────────
function applyTokensToPlain(text, customer, staffEmailMap, companyName, selectedInvoices, staffNameEmailMap, roleStaffMap) {
    const values = buildTokenValues(customer, selectedInvoices || [], companyName, staffEmailMap, staffNameEmailMap || new Map(), roleStaffMap || new Map());
    return resolveTokens(text, values);
}
function resolveStaffToken(customer, role, staffEmailMap) {
    const staffLinks = customer.staffLinks || [];
    const link = staffLinks.find((l) => l.role === role);
    if (!link)
        return '';
    const email = link.staff?.email || staffEmailMap.get(link.staffId) || '';
    return email;
}
function resolveRoleEmails(role, roleStaffMap) {
    return (roleStaffMap.get(role) || []).join(', ');
}
// ── Plain text table (for textarea + Mail App) ─────────────────────────────────
function pad(str, len, right = false) {
    const s = str.slice(0, len);
    return right ? s.padStart(len) : s.padEnd(len);
}
function buildInvoiceTextTable(invoices) {
    const rows = sortInvoicesByDueDate(invoices.filter((i) => !i.isPaid).map(normalizeEmailInvoice));
    if (rows.length === 0)
        return '';
    const totalAmt = rows.reduce((s, i) => s + i.invoiceAmount, 0);
    const totalOut = rows.reduce((s, i) => s + i.outstandingAmount, 0);
    const enabledCols = getEnabledColumns('external');
    const cols = enabledCols.map((id) => getColumnDef(id, 'external')).filter(Boolean);
    const W = cols.map((c) => c.textWidth);
    if (!W.length)
        return '';
    const sep = '+' + W.map((w) => ''.padEnd(w + 2, '-')).join('+') + '+';
    const buildRow = (vals) => '| ' + vals.map((v, i) => pad(v, W[i], cols[i].align === 'right')).join(' | ') + ' |';
    return [
        sep,
        buildRow(cols.map((c) => c.label)),
        sep,
        ...rows.map((i) => buildRow(cols.map((c) => c.getTextValue(i)))),
        sep,
        buildRow(cols.map((c, ci) => ci === 0 ? 'TOTAL' : c.id === 'invoiceAmt' ? formatCurrency(totalAmt) : c.id === 'outstanding' ? formatCurrency(totalOut) : '')),
        sep,
    ].join('\n');
}
// ── Styled HTML table (for .eml) ───────────────────────────────────────────────
function buildInvoiceHtmlTable(invoices) {
    const rows = sortInvoicesByDueDate(invoices.filter((i) => !i.isPaid).map(normalizeEmailInvoice));
    if (rows.length === 0)
        return '';
    const totalAmt = rows.reduce((s, i) => s + i.invoiceAmount, 0);
    const totalOut = rows.reduce((s, i) => s + i.outstandingAmount, 0);
    const enabledCols = getEnabledColumns('external');
    const cols = enabledCols.map((id) => getColumnDef(id, 'external')).filter(Boolean);
    if (!cols.length)
        return '';
    const th = (txt, align = 'left') => `<th style="background:#1b4f99;color:#fff;padding:8px 12px;text-align:${align};font-size:12px;font-weight:600;border:1px solid #163d80;white-space:nowrap">${txt}</th>`;
    const td = (txt, align = 'left', extra = '') => `<td style="padding:7px 12px;font-size:12px;border:1px solid #ddd;color:#18181b;text-align:${align}${extra}">${txt}</td>`;
    const colCount = cols.length;
    return `<table style="border-collapse:collapse;width:100%;margin:16px 0;font-family:Arial,sans-serif">
<thead><tr>${cols.map((c) => th(c.label, c.align === 'right' ? 'right' : 'left')).join('')}</tr></thead>
<tbody>
${rows.map((i, idx) => {
        const bg = idx % 2 === 0 ? '#ffffff' : '#f8f8f6';
        return `<tr style="background:${bg}">${cols.map((c) => {
            let val = c.getTextValue(i);
            if (c.id === 'daysOverdue') {
                val = isInvoiceOverdue(i) ? `<span style="color:#c0392b;font-weight:600">${val}</span>` : `<span style="color:#1a6b36">${val}</span>`;
            }
            const extra = c.id === 'outstanding' ? ';font-weight:600' : '';
            return td(val, c.align === 'right' ? 'right' : 'left', extra);
        }).join('')}</tr>`;
    }).join('\n')}
${colCount > 0 ? `<tr style="background:#f0f4fb">
${cols.map((c, ci) => {
        let content = '';
        let style = 'padding:7px 12px;font-size:12px;border:1px solid #ddd;font-weight:700';
        if (ci === 0) {
            content = 'TOTAL';
            style += ';text-align:left';
        }
        else if (c.id === 'invoiceAmt') {
            content = formatCurrency(totalAmt);
            style += ';text-align:right';
        }
        else if (c.id === 'outstanding') {
            content = formatCurrency(totalOut);
            style += ';text-align:right';
        }
        else {
            style += ';text-align:' + (c.align === 'right' ? 'right' : 'left');
        }
        return `<td style="${style}">${content}</td>`;
    }).join('')}
</tr>` : ''}
</tbody></table>`;
}
// ── Invoice table tokens ───────────────────────────────────────────────────────
const TABLE_TOKEN_DEFS = [
    { token: '{{OVERDUE_TABLE}}', kind: 'overdue', match: (i) => isInvoiceOverdue(i) },
    { token: '{{NOT_DUE_TABLE}}', kind: 'notdue', match: (i) => !isInvoiceOverdue(i) },
    { token: '{{ALL_OUTSTANDING_TABLE}}', kind: 'all', match: () => true },
];
const LEGACY_TABLE_TOKEN = '{{INVOICE_TABLE}}';
function filterTableInvoices(invoices, kind) {
    const unpaid = invoices.filter(i => !i.isPaid);
    const def = TABLE_TOKEN_DEFS.find(d => d.kind === kind);
    return def ? unpaid.filter(def.match) : unpaid;
}
const DUE_HEADING = 'Due Invoices';
const NOT_DUE_HEADING = 'Not Due Invoices';
// Each table token is rendered only when at least one matching invoice is selected.
function buildTableBlock(kind, invoices) {
    const list = filterTableInvoices(invoices, kind);
    if (list.length === 0)
        return '';
    const table = buildInvoiceHtmlTable(list);
    if (!table)
        return '';
    const heading = kind === 'notdue' ? NOT_DUE_HEADING : kind === 'all' ? 'Outstanding Invoices' : DUE_HEADING;
    return `<p style="margin:14px 0 2px;font-family:Arial,sans-serif;font-size:13px;font-weight:700;color:#1b4f99">${heading}</p>` + table;
}
// Plain-text block for one table token (same rules as buildTableBlock).
function buildTextTableBlock(kind, invoices) {
    const list = filterTableInvoices(invoices, kind);
    if (list.length === 0)
        return '';
    const table = buildInvoiceTextTable(list);
    if (!table)
        return '';
    const heading = kind === 'notdue' ? NOT_DUE_HEADING : kind === 'all' ? 'Outstanding Invoices' : DUE_HEADING;
    return `${heading}\n${table}`;
}
function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// Use the actual due date instead of the persisted daysOverdue field. That field
// can be stale (for example, a future invoice may still carry 0 days overdue).
function localDateOnly(value) {
    if (!value) return null;
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) return null;
        return new Date(value.getFullYear(), value.getMonth(), value.getDate());
    }
    // API date values are normally YYYY-MM-DD (sometimes with a time suffix).
    // Keep this as a single-backslash regex: double escaping makes every date fail.
    const match = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    const date = new Date(year, month, day);
    if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
    return date;
}
function invoiceDaysOverdue(invoice) {
    const due = localDateOnly(invoice.dueDate);
    if (!due) return Number(invoice.daysOverdue) || 0;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Math.floor((today.getTime() - due.getTime()) / 86400000);
}
function isInvoiceOverdue(invoice) {
    const due = localDateOnly(invoice.dueDate);
    if (!due) return (Number(invoice.daysOverdue) || 0) >= 0;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // An invoice due today is already Due (same rule as the Invoices page: daysOverdue >= 0), not Not Due.
    return due.getTime() <= today.getTime();
}
function sortInvoicesByDueDate(invoices) {
    return [...invoices].sort((a, b) => {
        // Higher days-overdue values must appear first (e.g. 247d before 11d,
        // 8d and 5d). The same ordering also puts the nearest future due date
        // first because future invoices have negative days-overdue values.
        const daysA = invoiceDaysOverdue(a);
        const daysB = invoiceDaysOverdue(b);
        if (daysA !== daysB) return daysB - daysA;

        const da = localDateOnly(a.dueDate)?.getTime() ?? Number.MAX_SAFE_INTEGER;
        const db = localDateOnly(b.dueDate)?.getTime() ?? Number.MAX_SAFE_INTEGER;
        return da - db || String(a.invoiceNumber || '').localeCompare(String(b.invoiceNumber || ''));
    });
}
function normalizeEmailInvoice(invoice) {
    return { ...invoice, daysOverdue: invoiceDaysOverdue(invoice) };
}
// ── Scalar token values (chips, no tables) ─────────────────────────────────────
function buildTokenValues(customer, selectedInvoices, companyName, staffEmailMap, staffNameEmailMap, roleStaffMap) {
    const unpaid = selectedInvoices.filter(i => !i.isPaid);
    const overdueRows = unpaid.filter(i => isInvoiceOverdue(i));
    const notDueRows = unpaid.filter(i => !isInvoiceOverdue(i));
    const overdueTableTotal = overdueRows.reduce((sum, invoice) => sum + (Number(invoice.outstandingAmount) || 0), 0);
    const notDueTableTotal = notDueRows.reduce((sum, invoice) => sum + (Number(invoice.outstandingAmount) || 0), 0);
    // Overdue amount is followed by the oldest overdue age in brackets, e.g. "1,60,80,994 (10 days)".
    const maxOverdueDays = overdueRows.reduce((max, invoice) => Math.max(max, invoiceDaysOverdue(invoice)), 0);
    const overdueAmountWithDays = overdueRows.length > 0
        ? `${formatCurrency(overdueTableTotal)} (${maxOverdueDays} ${maxOverdueDays === 1 ? 'day' : 'days'})`
        : formatCurrency(overdueTableTotal);
    return {
        CUSTOMER_NAME: customer.name,
        CUSTOMER_TO_EMAILS: getCustomerEmails(customer).join(', '),
        CUSTOMER_CC_EMAILS: getCustomerCcEmails(customer).join(', '),
        CUSTOMER_EMAIL: customer.email1 || '',
        EMAIL1: customer.email1 || '',
        EMAIL2: customer.email2 || '',
        EMAIL3: customer.email3 || '',
        TOTAL_OUTSTANDING_AMOUNT: formatCurrency(customer.totalOutstanding),
        OVERDUE_AMOUNT: overdueAmountWithDays,
        OVERDUE_TABLE_TOTAL: overdueAmountWithDays,
        NOT_DUE_AMOUNT: formatCurrency(notDueTableTotal),
        NOT_DUE_TABLE_TOTAL: formatCurrency(notDueTableTotal),
        OUTSTANDING_COUNT: String(unpaid.length),
        MAX_DAYS_OVERDUE: String(customer.maxDaysOverdue),
        TODAY: new Date().toLocaleDateString('en-IN'),
        OUR_COMPANY_NAME: companyName,
        SREP1_EMAIL: resolveStaffToken(customer, 'SREP1', staffEmailMap),
        SREP2_EMAIL: resolveStaffToken(customer, 'SREP2', staffEmailMap),
        SREP3_EMAIL: resolveStaffToken(customer, 'SREP3', staffEmailMap),
        SALESMEN_EMAILS: resolveSalesmenEmails(selectedInvoices, staffNameEmailMap),
        COLLECTION_HEAD_EMAIL: roleStaffMap ? resolveRoleEmails('COLLECTION_HEAD', roleStaffMap) : resolveStaffToken(customer, 'COLLECTION_HEAD', staffEmailMap),
        OPS_HEAD_EMAIL: roleStaffMap ? resolveRoleEmails('OPS_HEAD', roleStaffMap) : resolveStaffToken(customer, 'OPS_HEAD', staffEmailMap),
    };
}
// ── Build resolved body HTML with marker chips + table blocks ─────────────────
// Each token chip and table block gets a data attribute so it can be re-resolved
// surgically on selection change, preserving any manual edits the user made.
function buildResolvedHtml(rawBody, customer, selectedInvoices, companyName, staffEmailMap, staffNameEmailMap, roleStaffMap) {
    let html = textToHtml(canonicalizeTokens(rawBody));
    const tokens = buildTokenValues(customer, selectedInvoices, companyName, staffEmailMap, staffNameEmailMap, roleStaffMap);
    for (const def of TABLE_TOKEN_DEFS) {
        const tbl = buildTableBlock(def.kind, selectedInvoices);
        html = html.split(def.token).join(`<div data-email-table="${def.kind}">${tbl}</div>`);
    }
    html = html.split(LEGACY_TABLE_TOKEN).join(`<div data-email-table="overdue">${buildTableBlock('overdue', selectedInvoices)}</div>`);
    for (const [name, val] of Object.entries(tokens)) {
        html = html.split(`{{${name}}}`).join(`<span data-email-chip="${name}">${escapeHtml(val)}</span>`);
    }
    return html;
}
// ── Surgically refresh only chips + table blocks inside the existing body ─────
function updateResolvedBody(html, customer, selectedInvoices, companyName, staffEmailMap, staffNameEmailMap, roleStaffMap) {
    const tokens = buildTokenValues(customer, selectedInvoices, companyName, staffEmailMap, staffNameEmailMap, roleStaffMap);
    const root = document.createElement('div');
    root.innerHTML = html;
    root.querySelectorAll('[data-email-table]').forEach(el => {
        const kind = (el.getAttribute('data-email-table') || 'overdue');
        el.innerHTML = buildTableBlock(kind, selectedInvoices);
    });
    root.querySelectorAll('[data-email-chip]').forEach(el => {
        const name = el.getAttribute('data-email-chip');
        if (name && name in tokens)
            el.textContent = tokens[name];
    });
    return root.innerHTML;
}
// ── Strip marker wrappers for final .eml / copy / log ─────────────────────────
function cleanMarkup(html) {
    return html
        .replace(/<span[^>]*data-email-chip="[^"]*"[^>]*>([\s\S]*?)<\/span>/g, '$1')
        .replace(/<div[^>]*data-email-table="[^"]*"[^>]*>([\s\S]*?)<\/div>/g, '$1');
}
// ── Which sidebar sections are selectable for the draft's table tokens ────────
function sectionsFromBody(rawBody) {
    const b = canonicalizeTokens(rawBody);
    const hasOverdue = b.includes('{{OVERDUE_TABLE}}') || b.includes(LEGACY_TABLE_TOKEN);
    const hasNotDue = b.includes('{{NOT_DUE_TABLE}}');
    const hasAll = b.includes('{{ALL_OUTSTANDING_TABLE}}');
    const none = !hasOverdue && !hasNotDue && !hasAll;
    return {
        overdueEnabled: hasAll || hasOverdue || none,
        // Format 1 includes both independently selectable invoice sections.
        notDueEnabled: hasAll || hasNotDue || none,
        notDueInTemplate: hasAll || hasNotDue || none,
    };
}
function resolveEmailTokens(text, customer, staffEmailMap, companyName, selectedInvoices, staffNameEmailMap, roleStaffMap) {
    const values = buildTokenValues(customer, selectedInvoices || [], companyName, staffEmailMap, staffNameEmailMap || new Map(), roleStaffMap || new Map());
    return resolveTokens(text, values);
}
export function EmailChipField({ label, chips, input, setInput, onAdd, onRemove, inputRef }) {
    function commit() {
        const val = input.trim();
        if (val && val.includes('@') && !chips.includes(val)) {
            onAdd(val);
        }
        setInput('');
    }
    return (<div>
      <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1">{label}</label>
      <div className="min-h-[34px] border border-[#c5c2ae] rounded-md px-2 py-1 bg-[#f4f3ef] flex flex-wrap gap-1 items-center focus-within:border-[#1b4f99] focus-within:ring-2 focus-within:ring-blue-100 focus-within:bg-white">
        {chips.map(e => (<span key={e} className="flex items-center gap-1 bg-white border border-[#c5c2ae] rounded px-1.5 py-0.5 text-[11.5px] text-gray-700">
            {e}
            <button type="button" onClick={() => onRemove(e)} className="text-gray-400 hover:text-red-500 text-[13px] leading-none">×</button>
          </span>))}
        <input ref={inputRef} value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        commit();
    } }} onBlur={commit} placeholder={chips.length === 0 ? 'email@example.com' : '+add'} className="flex-1 min-w-[80px] bg-transparent outline-none text-[12.5px] py-0.5"/>
      </div>
    </div>);
}
export function EmailModal({ customer, invoice, onClose, onSent }) {
    const companyName = useCompanyName();
    const invoices = sortInvoicesByDueDate((invoice ? [invoice] : (customer.invoices || [])).map(normalizeEmailInvoice));
    const [selectedInvoiceIds, setSelectedInvoiceIds] = useState(new Set(invoices.filter(i => !i.isPaid && isInvoiceOverdue(i)).map(i => i.id))); // Due invoices only; Not Due is opt-in
    const selectedInvoices = invoices.filter(i => selectedInvoiceIds.has(i.id));
    const [mode, setMode] = useState('ext');
    const [isExpanded, setIsExpanded] = useState(false);
    const toFieldRef = useRef(null);
    const formatTabRefs = useRef([]);
    const [attachments, setAttachments] = useState([]);
    const attachRef = useRef(null);
    const [scheduleAt, setScheduleAt] = useState('');
    const [scheduleEnabled, setScheduleEnabled] = useState(false);
    const [toList, setToList] = useState(getCustomerEmails(customer));
    const [ccList, setCcList] = useState([]);
    const [toInput, setToInput] = useState('');
    const [ccInput, setCcInput] = useState('');
    const to = toList.join(', ');
    const cc = ccList.join(', ');
    const [subject, setSubject] = useState('');
    const [body, setBody] = useState('');
    const [signatureHtml, setSignatureHtml] = useState('');
    const [copied, setCopied] = useState(false);
    const [logged, setLogged] = useState(false);
    const [savedTemplates, setSavedTemplates] = useState([]);
    const [settings, setSettings] = useState({});
    const staffEmailMap = useRef(new Map());
    const staffNameEmailMap = useRef(new Map());
    const roleStaffMap = useRef(new Map());
    // Latest resolved body HTML (kept in sync even when state lags), the raw template
    // text the current body was built from, and whether the user edited the preview.
    const bodyRef = useRef('');
    const rawBodyRef = useRef('');
    const bodyEditedRef = useRef(false);
    const commitBody = (html) => { bodyRef.current = html; setBody(html); };
    const { toast } = useToast();
    useEffect(() => {
        function onKey(e) { if (e.key === 'Escape')
            onClose(); }
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    // Log email generation (opened compose modal) for usage analytics
    useEffect(() => {
        fetch('/api/email/generated', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ customerId: customer.id, customerName: customer.name }),
        }).catch(() => { });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const htmlContent = body;
    const draftClient = settings.email_draft_client || 'outlook';
    // Load settings, templates, and staff registry on mount
    useEffect(() => {
        Promise.all([
            fetch('/api/settings').then(r => r.json()),
            fetch('/api/templates').then(r => r.json()),
            fetch('/api/staff').then(r => r.ok ? r.json() : []),
        ]).then(([sett, tpls, staff]) => {
            const map = new Map();
            const nameMap = new Map();
            const roleMap = new Map();
            if (Array.isArray(staff))
                staff.forEach((s) => {
                    if (s.email) {
                        map.set(s.id, s.email);
                        if (s.name)
                            nameMap.set(s.name.toLowerCase(), s.email);
                    }
                    if (s.email && s.role) {
                        if (!roleMap.has(s.role))
                            roleMap.set(s.role, []);
                        roleMap.get(s.role).push(s.email);
                    }
                });
            staffEmailMap.current = map;
            staffNameEmailMap.current = nameMap;
            roleStaffMap.current = roleMap;
            setSettings(sett);
            setSavedTemplates(tpls);
            applyModeWithTemplates('ext', tpls);
        }).catch(() => {
            const defaults = DEFAULT_TEMPLATES['email_ext'];
            if (defaults) {
                setSubject(applyTokensToPlain(defaults.subject, customer, staffEmailMap.current, companyName, selectedInvoices, staffNameEmailMap.current, roleStaffMap.current));
                const raw = defaults.body;
                rawBodyRef.current = raw;
                bodyEditedRef.current = false;
                commitBody(buildResolvedHtml(raw, customer, selectedInvoices, companyName, staffEmailMap.current, staffNameEmailMap.current, roleStaffMap.current));
            }
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [companyName]);
    // Live preview: re-resolve the body ONLY when the invoice selection changes.
    // If the user manually edited the preview, surgically refresh just the invoice
    // tables and token chips instead of rebuilding the whole body.
    const selectionKey = Array.from(selectedInvoiceIds).sort().join('|');
    useEffect(() => {
        if (mode === 'custom')
            return;
        const map = staffEmailMap.current;
        const nameMap = staffNameEmailMap.current;
        const rMap = roleStaffMap.current;
        if (bodyEditedRef.current) {
            commitBody(updateResolvedBody(bodyRef.current, customer, selectedInvoices, companyName, map, nameMap, rMap));
        }
        else {
            const raw = rawBodyRef.current || DEFAULT_TEMPLATES[`email_${mode}`]?.body || '';
            commitBody(buildResolvedHtml(raw, customer, selectedInvoices, companyName, map, nameMap, rMap));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectionKey]);
    function deduplicateEmails(emails) {
        return [...new Set(emails.map(e => e.trim()).filter(Boolean))];
    }
    function applyModeWithTemplates(m, tpls) {
        setMode(m);
        if (m === 'custom') {
            rawBodyRef.current = '';
            bodyEditedRef.current = true;
            setSignatureHtml('');
            return;
        }
        const map = staffEmailMap.current;
        const nameMap = staffNameEmailMap.current;
        const rMap = roleStaffMap.current;
        // Older installations may have saved the combined due/not-due template
        // under its legacy key. Reuse it as Format 1 when no Format 1 override exists.
        const saved = tpls.find(t => t.key === `email_${m}`)
            || (m === 'ext' ? tpls.find(t => t.key === 'email_ext_notdue') : null);
        const salesmanEmails = resolveSalesmenEmails(selectedInvoices, nameMap).split(',').map(s => s.trim()).filter(Boolean);
        const raw = bodyForMode(m, saved?.body ?? DEFAULT_TEMPLATES[`email_${m}`]?.body ?? '');
        rawBodyRef.current = raw;
        bodyEditedRef.current = false;
        // Preselect only Due (overdue) invoices. Not Due invoices are added to the mail only when ticked manually
        // (a template that has no Due section at all still preselects its Not Due invoices).
        const sec = sectionsFromBody(raw);
        setSelectedInvoiceIds(new Set(invoices
            .filter(inv => !inv.isPaid && (isInvoiceOverdue(inv) ? sec.overdueEnabled : (sec.notDueEnabled && !sec.overdueEnabled)))
            .map(inv => inv.id)));
        if (saved) {
            setSubject(applyTokensToPlain(saved.subject, customer, map, companyName, selectedInvoices, nameMap, rMap));
            commitBody(buildResolvedHtml(raw, customer, selectedInvoices, companyName, map, nameMap, rMap));
            setSignatureHtml(saved.signature || '');
            if (saved.toTokens) {
                const resolved = resolveEmailTokens(saved.toTokens, customer, map, companyName, selectedInvoices, nameMap, rMap).split(/[,;]+/).map(s => s.trim()).filter(s => s && !s.includes('{{'));
                setToList(deduplicateEmails(resolved));
            }
            else {
                setToList(m === 'int' ? deduplicateEmails(salesmanEmails) : deduplicateEmails(getCustomerEmails(customer)));
            }
            const ccResolved = saved.ccTokens
                ? resolveEmailTokens(saved.ccTokens, customer, map, companyName, selectedInvoices, nameMap, rMap).split(/[,;]+/).map(s => s.trim()).filter(s => s && !s.includes('{{'))
                : [];
            setCcList(m === 'int' && !saved.ccTokens
                ? []
                : deduplicateEmails([...ccResolved, ...salesmanEmails]));
        }
        else {
            const defaults = DEFAULT_TEMPLATES[`email_${m}`];
            if (defaults) {
                setSubject(applyTokensToPlain(defaults.subject, customer, map, companyName, selectedInvoices, nameMap, rMap));
                commitBody(buildResolvedHtml(raw, customer, selectedInvoices, companyName, map, nameMap, rMap));
            }
            else {
                setSubject('');
                commitBody('');
            }
            // Format 2 is an internal follow-up. Do not pre-address it to the customer;
            // use the invoice-linked sales team when available and let the user add recipients otherwise.
            setToList(m === 'int' ? deduplicateEmails(salesmanEmails) : deduplicateEmails(getCustomerEmails(customer)));
            setCcList(m === 'int' ? [] : deduplicateEmails([...getCustomerCcEmails(customer), ...salesmanEmails]));
            setSignatureHtml('');
        }
    }
    function applyMode(m) {
        applyModeWithTemplates(m, savedTemplates);
    }
    function focusEmailFields() {
        requestAnimationFrame(() => {
            toFieldRef.current?.focus();
            toFieldRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
    }
    function handleFormatTabKeyDown(event, index) {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')
            return;
        event.preventDefault();
        const offset = event.key === 'ArrowRight' ? 1 : -1;
        const nextIndex = (index + offset + MODES.length) % MODES.length;
        applyMode(MODES[nextIndex].key);
        formatTabRefs.current[nextIndex]?.focus();
    }
    async function buildEmlContent(toEmail, ccEmail, sub, htmlBody) {
        const cleanBody = cleanMarkup(htmlBody) + (signatureHtml || '');
        const bodyHtml = cleanBody;
        const fullHtml = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head>
<body style="font-family:Arial,sans-serif;font-size:13px;color:#18181b;max-width:700px;margin:0 auto;padding:20px">
${bodyHtml}
</body></html>`;
        const textBody = bodyHtml.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        const htmlB64 = btoa(unescape(encodeURIComponent(fullHtml)));
        const hasAttachments = attachments.length > 0;
        const outerBoundary = `----=_Mixed_${Date.now()}`;
        const innerBoundary = `----=_Alt_${Date.now() + 1}`;
        const lines = [
            'X-Unsent: 1',
            settings.email_from ? `From: ${settings.email_from}` : null,
            `To: ${toEmail}`,
            ccEmail ? `CC: ${ccEmail}` : null,
            `Subject: ${sub}`,
            'MIME-Version: 1.0',
            hasAttachments
                ? `Content-Type: multipart/mixed; boundary="${outerBoundary}"`
                : `Content-Type: multipart/alternative; boundary="${innerBoundary}"`,
            '',
        ];
        if (hasAttachments) {
            lines.push(`--${outerBoundary}`, `Content-Type: multipart/alternative; boundary="${innerBoundary}"`, '');
        }
        lines.push(`--${innerBoundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 7bit', '', textBody, '', `--${innerBoundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', htmlB64, '', `--${innerBoundary}--`);
        if (hasAttachments) {
            for (const file of attachments) {
                const buf = await file.arrayBuffer();
                const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
                const chunks = b64.match(/.{1,76}/g) || [b64];
                lines.push('', `--${outerBoundary}`, `Content-Type: application/octet-stream; name="${file.name}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${file.name}"`, '', ...chunks);
            }
            lines.push('', `--${outerBoundary}--`);
        }
        return lines.filter(l => l !== null).join('\r\n');
    }
    function buildPlainBody() {
        const map = staffEmailMap.current;
        const nameMap = staffNameEmailMap.current;
        const rMap = roleStaffMap.current;
        const sigText = (signatureHtml || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
        // For non-custom modes, reconstruct from raw template text with pipe table
        if (mode !== 'custom') {
            const tpl = savedTemplates.find(t => t.key === `email_${mode}`)
                || (mode === 'ext' ? savedTemplates.find(t => t.key === 'email_ext_notdue') : null);
            const templateBody = bodyForMode(mode, tpl?.body ?? DEFAULT_TEMPLATES[`email_${mode}`]?.body);
            if (templateBody) {
                const values = buildTokenValues(customer, selectedInvoices, companyName, map, nameMap, rMap);
                let text = resolveTokens(canonicalizeTokens(templateBody), values);
                for (const def of TABLE_TOKEN_DEFS) {
                    text = text.split(def.token).join(buildTextTableBlock(def.kind, selectedInvoices));
                }
                text = text.split(LEGACY_TABLE_TOKEN).join(buildTextTableBlock('overdue', selectedInvoices));
                text = text.replace(/\*(.*?)\*/g, '$1');
                text = `${text}\n\n${sigText}`.trim();
                return text.length > 1000 ? text.slice(0, 1000) + '…' : text;
            }
        }
        // Fallback: strip HTML to plain text
        const stripped = body.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
        const withSig = `${stripped}${sigText ? `\n\n${sigText}` : ''}`;
        return withSig.length > 1000 ? withSig.slice(0, 1000) + '…' : withSig;
    }
    function openUrl(url) {
        const a = document.createElement('a');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }
    async function downloadDraft() {
        const client = draftClient;
        const safeName = customer.name.replace(/[^a-z0-9]/gi, '_');
        if (client === 'outlook') {
            const eml = await buildEmlContent(to, cc, subject, body);
            const blob = new Blob([eml], { type: 'message/rfc822' });
            const a = Object.assign(document.createElement('a'), {
                href: URL.createObjectURL(blob),
                download: `${safeName}_Reminder.eml`,
            });
            a.click();
            URL.revokeObjectURL(a.href);
        }
        else if (client === 'outlook_web' || client === 'outlook_pwa') {
            const plainBody = buildPlainBody();
            openUrl(`https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(to)}&cc=${encodeURIComponent(cc)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(plainBody)}`);
        }
        else if (client === 'gmail_web') {
            const plainBody = buildPlainBody();
            openUrl(`https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&cc=${encodeURIComponent(cc)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(plainBody)}`);
        }
        else {
            const fullHtml = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head>
<body style="font-family:Arial,sans-serif;font-size:13px;color:#18181b;max-width:700px;margin:0 auto;padding:20px">
${cleanMarkup(body)}${signatureHtml || ''}
</body></html>`;
            const blob = new Blob([fullHtml], { type: 'text/html' });
            const a = Object.assign(document.createElement('a'), {
                href: URL.createObjectURL(blob),
                download: `${safeName}_Reminder.html`,
            });
            a.click();
            URL.revokeObjectURL(a.href);
        }
        logEmail();
    }
    function openMailto() {
        const toAddr = toList.join(',');
        const ccAddr = ccList.join(',');
        const sigText = (signatureHtml || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
        const plainBody = (cleanMarkup(body).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"') + (sigText ? `\n\n${sigText}` : ''));
        const params = new URLSearchParams();
        if (ccAddr)
            params.set('cc', ccAddr);
        if (subject)
            params.set('subject', subject);
        if (plainBody)
            params.set('body', plainBody);
        const url = `mailto:${toAddr}?${params.toString()}`;
        const a = document.createElement('a');
        a.href = url;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        document.body.removeChild(a);
        window.location.href = url;
        logEmail();
    }
    async function copyHtmlTable() {
        const html = buildInvoiceHtmlTable(selectedInvoices);
        try {
            await navigator.clipboard.write([
                new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([buildInvoiceTextTable(selectedInvoices)], { type: 'text/plain' }) })
            ]);
        }
        catch {
            await navigator.clipboard.writeText(buildInvoiceTextTable(selectedInvoices));
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
    }
    const [emailCopied, setEmailCopied] = useState(false);
    async function copyEmailHtml() {
        const cleanBody = cleanMarkup(htmlContent) + (signatureHtml || '');
        const fullHtml = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"></head>
<body style="font-family:Arial,sans-serif;font-size:13px;color:#18181b;max-width:700px;margin:0 auto;padding:20px">
${cleanBody}
</body></html>`;
        try {
            await navigator.clipboard.write([
                new ClipboardItem({ 'text/html': new Blob([fullHtml], { type: 'text/html' }), 'text/plain': new Blob([fullHtml.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')], { type: 'text/plain' }) })
            ]);
        }
        catch {
            await navigator.clipboard.writeText(cleanBody.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' '));
        }
        setEmailCopied(true);
        setTimeout(() => setEmailCopied(false), 2500);
    }
    async function logEmail() {
        try {
            const response = await fetch('/api/email', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ to, cc, subject, html: cleanMarkup(body) + (signatureHtml || ''), text: buildPlainBody(), customerId: customer.id, automationType: 'EMAIL_SENT' }),
            });
            if (!response.ok) {
                const payload = await response.json().catch(() => ({}));
                throw new Error(payload.detail || 'Unable to record email activity');
            }
            setLogged(true);
            toast('Email activity logged successfully');
            onSent();
        } catch (error) {
            toast(error instanceof Error ? error.message : 'Unable to record email activity', 'error');
        }
    }
    const inp = 'w-full border border-[#c5c2ae] rounded-md px-3 py-1.5 text-[12.5px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white';
    return (<div className={`fixed inset-0 bg-black/50 flex items-center justify-center z-50 backdrop-blur-sm email-modal ${isExpanded ? 'p-0' : 'p-4'}`}>
      <div className={`bg-white shadow-2xl flex flex-col email-modal-card ${isExpanded ? 'w-screen h-screen max-w-none max-h-none rounded-none' : 'rounded-xl w-full max-w-4xl max-h-[92vh]'}`}>
        <div className="px-5 py-4 border-b border-[#e0ddd4] flex items-center justify-between shrink-0">
          <div>
            <h2 className="font-semibold text-[14px] text-gray-900">Compose Email</h2>
            <p className="text-[12px] text-gray-500">{customer.name} · Outstanding: {formatCurrency(customer.totalOutstanding)}</p>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setIsExpanded((value) => !value)} title={isExpanded ? 'Restore email window' : 'Expand email to full screen'} aria-label={isExpanded ? 'Restore email window' : 'Expand email to full screen'} className="text-gray-500 hover:text-[#1b4f99] border border-[#e0ddd4] rounded-md px-2 py-1 text-[11px] font-medium">
              {isExpanded ? 'Restore' : 'Expand'}
            </button>
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none px-1">&times;</button>
          </div>
        </div>

        <div role="tablist" aria-label="Email formats" className="flex overflow-x-auto border-b border-[#e0ddd4] shrink-0">
          {MODES.map((m, index) => (<button
              key={m.key}
              ref={(el) => { formatTabRefs.current[index] = el; }}
              type="button"
              role="tab"
              aria-selected={mode === m.key}
              tabIndex={mode === m.key ? 0 : -1}
              onClick={(event) => { applyMode(m.key); if (event.detail === 0) focusEmailFields(); }}
              onKeyDown={(event) => handleFormatTabKeyDown(event, index)}
              className={`whitespace-nowrap px-4 py-2.5 text-[12px] font-medium border-b-2 transition-colors ${mode === m.key ? 'border-[#1b4f99] text-[#1b4f99]' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>
              {m.label}
            </button>))}
        </div>

        <div className="flex flex-1 overflow-hidden email-modal-content">
          {/* Left panel — sectioned invoice checklist */}
          <div className="w-56 shrink-0 border-r border-[#e0ddd4] overflow-y-auto p-3 bg-[#fafaf7] email-invoice-panel">
            {(() => {
            const overdueInvoices = sortInvoicesByDueDate(invoices.filter(i => !i.isPaid && isInvoiceOverdue(i)));
            const notDueInvoices = sortInvoicesByDueDate(invoices.filter(i => !i.isPaid && !isInvoiceOverdue(i)));
            const sec = sectionsFromBody(rawBodyRef.current);
            const selectableTotal = (sec.overdueEnabled ? overdueInvoices.length : 0) + (sec.notDueEnabled ? notDueInvoices.length : 0);
            const allSelected = sec.overdueEnabled && sec.notDueEnabled
                ? selectedInvoiceIds.size === selectableTotal
                : sec.overdueEnabled
                    ? overdueInvoices.every(i => selectedInvoiceIds.has(i.id)) && notDueInvoices.every(i => !selectedInvoiceIds.has(i.id))
                    : notDueInvoices.every(i => selectedInvoiceIds.has(i.id)) && overdueInvoices.every(i => !selectedInvoiceIds.has(i.id));
            function selectAll() {
                const n = new Set();
                if (sec.overdueEnabled)
                    overdueInvoices.forEach(i => n.add(i.id));
                if (sec.notDueEnabled)
                    notDueInvoices.forEach(i => n.add(i.id));
                setSelectedInvoiceIds(n);
            }
            function deselectAll() {
                setSelectedInvoiceIds(new Set());
            }
            function toggleOne(inv, enabled) {
                if (!enabled)
                    return;
                setSelectedInvoiceIds(prev => {
                    const n = new Set(prev);
                    n.has(inv.id) ? n.delete(inv.id) : n.add(inv.id);
                    return n;
                });
            }
            function sectionCheckbox(inv, enabled) {
                return (<label key={inv.id} className={`flex items-start gap-2 ${enabled ? 'cursor-pointer group' : 'opacity-40 cursor-not-allowed'}`}>
                    <input type="checkbox" checked={selectedInvoiceIds.has(inv.id)} disabled={!enabled} onChange={() => toggleOne(inv, enabled)} className="mt-0.5 w-3 h-3 rounded accent-[#1b4f99] shrink-0"/>
                    <div className="flex-1 min-w-0">
                      <p className={`text-[11px] font-medium text-gray-700 truncate ${enabled ? 'group-hover:text-[#1b4f99]' : ''}`}>{inv.invoiceNumber || `#${inv.id.slice(0, 6)}`}</p>
                      <p className="text-[9.5px] text-gray-400">
                        {formatCurrency(inv.outstandingAmount)}
                        {inv.dueDate && <span> · Due {new Date(inv.dueDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</span>}
                      </p>
                    </div>
                  </label>);
            }
            const overdueChecked = overdueInvoices.filter(i => selectedInvoiceIds.has(i.id)).length;
            const notDueChecked = notDueInvoices.filter(i => selectedInvoiceIds.has(i.id)).length;
            return (<>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Invoices</label>
                    <span className="flex items-center gap-2">
                      <button onClick={selectAll} disabled={allSelected && selectableTotal > 0} className="text-[10px] text-[#1b4f99] hover:underline font-medium disabled:opacity-40 disabled:no-underline">Select all</button>
                      <button onClick={deselectAll} disabled={selectedInvoiceIds.size === 0} className="text-[10px] text-[#1b4f99] hover:underline font-medium disabled:opacity-40 disabled:no-underline">Deselect all</button>
                    </span>
                  </div>
                  <div className="mb-2">
                    <div className="flex items-center justify-between mb-1">
                      <p className="text-[10px] font-bold uppercase tracking-wide text-red-600">Overdue</p>
                      {!sec.overdueEnabled && <span className="text-[9px] text-gray-400">locked</span>}
                    </div>
                    <div className="space-y-1">
                      {overdueInvoices.length === 0 && <p className="text-[9.5px] text-gray-400 italic">No overdue invoices</p>}
                      {overdueInvoices.map(inv => sectionCheckbox(inv, sec.overdueEnabled))}
                    </div>
                    {sec.overdueEnabled && overdueInvoices.length > 0 && (<p className="text-[9px] text-gray-400 mt-0.5">{overdueChecked} selected</p>)}
                  </div>
                  <div className="pt-2 border-t border-[#e0ddd4]">
                    <div className="flex items-center justify-between mb-1">
                      <p className="text-[10px] font-bold uppercase tracking-wide text-gray-500">Not Due</p>
                      {!sec.notDueEnabled && <span className="text-[9px] text-gray-400">locked</span>}
                    </div>
                    <div className="space-y-1">
                      {notDueInvoices.length === 0 && <p className="text-[9.5px] text-gray-400 italic">No invoices</p>}
                      {notDueInvoices.map(inv => sectionCheckbox(inv, sec.notDueEnabled))}
                    </div>
                    {sec.notDueEnabled && notDueInvoices.length > 0 && (<p className="text-[9px] text-gray-400 mt-0.5">{notDueChecked} selected</p>)}
                  </div>
                  <div className="mt-2 pt-2 border-t border-[#e0ddd4] text-[10px] text-gray-400">
                    {selectedInvoiceIds.size} of {selectableTotal} selectable
                  </div>
                </>);
        })()}
          </div>
          {/* Right panel — email compose */}
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3 email-compose-panel">
            <div className="grid grid-cols-2 gap-3">
              <EmailChipField label="To" chips={toList} input={toInput} setInput={setToInput} onAdd={(e) => setToList(p => [...p, e])} onRemove={(e) => setToList(p => p.filter(x => x !== e))} inputRef={toFieldRef}/>
              <EmailChipField label="CC" chips={ccList} input={ccInput} setInput={setCcInput} onAdd={(e) => setCcList(p => [...p, e])} onRemove={(e) => setCcList(p => p.filter(x => x !== e))}/>
            </div>
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1">Subject</label>
              <input value={subject} onChange={(e) => setSubject(e.target.value)} className={inp}/>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Body</label>
                <span className="text-[11px] text-gray-400">Click to edit directly</span>
              </div>
              <div contentEditable suppressContentEditableWarning onBlur={(e) => { bodyEditedRef.current = true; commitBody(e.currentTarget.innerHTML); }} className={`border border-[#c5c2ae] rounded-md overflow-auto ${isExpanded ? 'flex-1 min-h-[320px]' : 'max-h-[350px]'} bg-white p-4 text-[13px] prose prose-sm max-w-none focus:outline-none focus:ring-2 focus:ring-blue-100`} dangerouslySetInnerHTML={{ __html: htmlContent }}/>
              <div className="flex items-center gap-2 mt-2">
              <button onClick={copyHtmlTable} className={`flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded border transition-colors ${copied ? 'bg-green-50 text-green-700 border-green-200' : 'bg-white text-gray-600 border-[#c5c2ae] hover:bg-[#f4f3ef]'}`}>
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/>
                </svg>
                {copied ? 'Copied!' : 'Copy Invoice Table'}
              </button>
              <button onClick={copyEmailHtml} className={`flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded border transition-colors ${emailCopied ? 'bg-green-50 text-green-700 border-green-200' : 'bg-white text-gray-600 border-[#c5c2ae] hover:bg-[#f4f3ef]'}`}>
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/>
                </svg>
                {emailCopied ? 'Copied!' : 'Copy Email'}
              </button>
              </div>
            </div>
            {logged && (<div className="bg-green-50 border border-green-200 text-green-700 text-[12px] px-3 py-2 rounded">
                ✓ Email logged to customer activity.
              </div>)}
          </div>
        </div>

        {settings.email_provider && settings.email_provider !== 'draft' && (<div className="px-5 py-2 border-t border-[#f0efe9] bg-[#f4f3ef] flex items-center gap-3 shrink-0">
            <label className="flex items-center gap-2 text-[12px] text-gray-600 cursor-pointer">
              <input type="checkbox" checked={scheduleEnabled} onChange={e => setScheduleEnabled(e.target.checked)} className="accent-[#1b4f99]"/>
              Schedule send
            </label>
            {scheduleEnabled && (<input type="datetime-local" value={scheduleAt} onChange={e => setScheduleAt(e.target.value)} min={new Date().toISOString().slice(0, 16)} className="border border-[#c5c2ae] rounded-lg px-2 py-1 text-[12px] focus:outline-none focus:border-[#1b4f99]"/>)}
            {scheduleEnabled && scheduleAt && (<span className="text-[11px] text-blue-600">Will send at {new Date(scheduleAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span>)}
          </div>)}
        <div className="px-5 py-3.5 border-t border-[#e0ddd4] flex items-center gap-2 shrink-0 flex-wrap">
          <button onClick={downloadDraft} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#18181b] hover:bg-[#2d2c28] text-white text-[12px] font-medium rounded-lg transition-colors" title={draftClient === 'outlook' ? 'Downloads .eml — open in Outlook' : draftClient === 'outlook_pwa' ? 'Opens Outlook PWA with to/cc/subject/body pre-filled' : draftClient === 'other' ? 'Downloads .html file' : 'Opens draft in your browser'}>
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/>
            </svg>
            {draftClient === 'outlook' && 'Download Draft (.eml)'}
            {draftClient === 'outlook_web' && 'Open in Outlook Web'}
            {draftClient === 'outlook_pwa' && 'Open in Outlook PWA'}
            {draftClient === 'gmail_web' && 'Open in Gmail'}
            {draftClient === 'other' && 'Download Draft (.html)'}
          </button>
          <button onClick={openMailto} title="Opens your default mail client (plain text only)" className="flex items-center gap-1.5 px-3 py-1.5 border border-[#c5c2ae] bg-white hover:bg-[#f4f3ef] text-gray-700 text-[12px] font-medium rounded-lg transition-colors">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/>
            </svg>
            Mail App (plain text)
          </button>
          <div className="ml-auto flex items-center gap-2">
            {attachments.length > 0 && (<div className="flex gap-1.5 flex-wrap">
                {attachments.map((f, i) => (<span key={i} className="flex items-center gap-1 bg-[#f4f3ef] border border-[#c5c2ae] rounded px-2 py-0.5 text-[11px] text-gray-700">
                    📎 {f.name}
                    <button onClick={() => setAttachments(prev => prev.filter((_, j) => j !== i))} className="text-gray-400 hover:text-red-500 ml-0.5">×</button>
                  </span>))}
              </div>)}
            <button onClick={() => attachRef.current?.click()} className="flex items-center gap-1.5 px-3 py-1.5 border border-[#c5c2ae] bg-white hover:bg-[#f4f3ef] text-gray-700 text-[12px] font-medium rounded-lg transition-colors" title="Add attachment (included in downloaded draft)">
              <svg className="w-3.5 h-3.5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13"/></svg>
              Attach
            </button>
            <input ref={attachRef} type="file" multiple className="hidden" onChange={e => {
            const files = Array.from(e.target.files || []);
            setAttachments(prev => [...prev, ...files]);
            e.target.value = '';
        }}/>
            <button onClick={onClose} className="px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Close</button>
          </div>
        </div>
      </div>
    </div>);
}
