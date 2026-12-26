'use client';
import { useState, useEffect } from 'react';
import { formatCurrency } from '@/lib/shared/utils';
import { getEnabledColumns, getColumnDef } from '@/lib/shared/invoiceColumns';
import { useCompanyName } from '@/lib/collections/useCompanyName';
import { useToast } from '@/lib/shared/toast';
// ── Simple inline token resolution (kept local, no shared module) ─────────────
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
    'All Outstanding Table': 'ALL_OUTSTANDING_TABLE',
};
function canonicalizeTokens(text) {
    let out = text;
    for (const [alias, canonical] of Object.entries(TOKEN_ALIASES_OLD)) {
        out = out.split(`{{${alias}}}`).join(`{{${canonical}}}`);
    }
    return out;
}
function resolveTokens(text, values) {
    let out = canonicalizeTokens(text);
    for (const [name, val] of Object.entries(values)) {
        out = out.split(`{{${name}}}`).join(val);
    }
    return out;
}
const MODES = [
    { key: 'ext', label: 'Format 1' },
    { key: 'int', label: 'Format 2' },
    { key: 'sr', label: 'Notify SR' },
];
function buildMessage(mode, customerName, companyName, invoices) {
    const total = formatCurrency(invoices.reduce((s, i) => s + i.outstandingAmount, 0));
    const count = invoices.length;
    const today = new Date().toLocaleDateString('en-IN');
    if (mode === 'ext') {
        return `Dear ${customerName},\n\nThis is a reminder for the below outstanding invoice(s) totaling *${total}*. Request your immediate attention and payment at the earliest.\n\nDetails:\n${invoices.map(i => `• ${i.invoiceNumber} — ${formatCurrency(i.outstandingAmount)}${i.daysOverdue >= 0 ? ` (${i.daysOverdue}d overdue)` : ''}`).join('\n')}\n\nRegards,\n${companyName}\n\n${today}`;
    }
    if (mode === 'int') {
        return `Team,\n\n*${customerName}* has ${count} outstanding invoice(s) totaling *${total}*.\n\n${invoices.map(i => `• ${i.invoiceNumber} — ${formatCurrency(i.outstandingAmount)}${i.daysOverdue >= 0 ? ` (${i.daysOverdue}d overdue)` : ''}`).join('\n')}\n\nPlease follow up urgently.\n\nRegards,\n${companyName}\n\n${today}`;
    }
    return `Hi,\n\nKindly follow up with *${customerName}* for ${count} outstanding invoice(s) totaling *${total}*. Request expected payment date.\n\n${invoices.map(i => `• ${i.invoiceNumber} — ${formatCurrency(i.outstandingAmount)}`).join('\n')}\n\nRegards,\n${companyName}\n\n${today}`;
}
async function copyTableAsImage(invoices) {
    try {
        const rows = invoices.filter(i => !i.isPaid);
        const totalAmt = rows.reduce((s, i) => s + i.invoiceAmount, 0);
        const total = rows.reduce((s, i) => s + i.outstandingAmount, 0);
        const enabledCols = getEnabledColumns('external');
        const cols = enabledCols.map((id) => getColumnDef(id, 'external')).filter(Boolean);
        if (!cols.length)
            return false;
        const dpr = Math.max(window.devicePixelRatio || 1, 2);
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx)
            return false;
        const pad = 32;
        const colW = cols.map((c) => c.canvasWidth);
        const rowH = 72;
        const headerH = 64;
        const logicalW = colW.reduce((a, b) => a + b, 0) + pad * 2;
        const logicalH = headerH + rows.length * rowH + rowH + pad;
        canvas.width = logicalW * dpr;
        canvas.height = logicalH * dpr;
        ctx.scale(dpr, dpr);
        ctx.imageSmoothingEnabled = true;
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, logicalW, logicalH);
        ctx.fillStyle = '#1b4f99';
        ctx.fillRect(0, 0, logicalW, headerH);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 22px Arial';
        let hx = pad;
        cols.forEach((c) => {
            ctx.textAlign = (c.align || 'left');
            const cx = c.align === 'right' ? hx + c.canvasWidth : hx;
            ctx.fillText(c.label, cx, headerH / 2);
            hx += c.canvasWidth;
        });
        ctx.font = '20px Arial';
        rows.forEach((inv, idx) => {
            const y = headerH + idx * rowH;
            ctx.fillStyle = idx % 2 === 0 ? '#ffffff' : '#f4f3ef';
            ctx.fillRect(0, y, logicalW, rowH);
            ctx.strokeStyle = '#c5c2ae';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(0, y + rowH);
            ctx.lineTo(logicalW, y + rowH);
            ctx.stroke();
            const cy = y + rowH / 2;
            let dx = pad;
            cols.forEach((c) => {
                const val = c.getTextValue(inv);
                if (c.id === 'invoiceNo') {
                    ctx.fillStyle = '#1b4f99';
                }
                else if (c.id === 'outstanding') {
                    ctx.font = 'bold 20px Arial';
                    ctx.fillStyle = '#18181b';
                }
                else if (c.id === 'daysOverdue') {
                    ctx.fillStyle = inv.daysOverdue >= 0 ? '#b91c1c' : '#15803d';
                    ctx.font = 'bold 20px Arial';
                }
                else {
                    ctx.fillStyle = '#18181b';
                    ctx.font = '20px Arial';
                }
                ctx.textAlign = (c.align || 'left');
                const textX = c.align === 'right' ? dx + c.canvasWidth : dx;
                ctx.fillText(val, textX, cy);
                dx += c.canvasWidth;
                ctx.font = '20px Arial';
            });
        });
        const totalY = headerH + rows.length * rowH;
        ctx.fillStyle = '#eef4fd';
        ctx.fillRect(0, totalY, logicalW, rowH);
        ctx.strokeStyle = '#c5c2ae';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, totalY + rowH);
        ctx.lineTo(logicalW, totalY + rowH);
        ctx.stroke();
        ctx.fillStyle = '#18181b';
        ctx.font = 'bold 22px Arial';
        ctx.textBaseline = 'middle';
        let tx = pad;
        cols.forEach((c, ci) => {
            if (ci === 0) {
                ctx.textAlign = 'left';
                ctx.fillText('TOTAL', tx, totalY + rowH / 2);
            }
            else if (c.id === 'invoiceAmt') {
                ctx.textAlign = 'right';
                ctx.fillText(formatCurrency(totalAmt), tx + c.canvasWidth, totalY + rowH / 2);
            }
            else if (c.id === 'outstanding') {
                ctx.textAlign = 'right';
                ctx.fillText(formatCurrency(total), tx + c.canvasWidth, totalY + rowH / 2);
            }
            tx += c.canvasWidth;
        });
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob)
            return false;
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        return true;
    }
    catch {
        return false;
    }
}
function applyWATokens(text, customerName, invoices, companyName) {
    const total = invoices.reduce((s, i) => s + i.outstandingAmount, 0);
    const overdue = invoices.filter(i => i.daysOverdue >= 0).reduce((s, i) => s + i.outstandingAmount, 0);
    const notDue = invoices.filter(i => i.daysOverdue < 0).reduce((s, i) => s + i.outstandingAmount, 0);
    const maxDays = invoices.reduce((m, i) => Math.max(m, i.daysOverdue), 0);
    const tableFor = (pred) => invoices.filter(pred).map(i => `• ${i.invoiceNumber} — ${formatCurrency(i.outstandingAmount)}${i.daysOverdue >= 0 ? ` (${i.daysOverdue}d overdue)` : ''}`).join('\n');
    const values = {
        CUSTOMER_NAME: customerName,
        TOTAL_OUTSTANDING_AMOUNT: formatCurrency(total),
        OVERDUE_AMOUNT: formatCurrency(overdue),
        NOT_DUE_AMOUNT: formatCurrency(notDue),
        OUTSTANDING_COUNT: String(invoices.length),
        MAX_DAYS_OVERDUE: String(maxDays),
        TODAY: new Date().toLocaleDateString('en-IN'),
        OUR_COMPANY_NAME: companyName,
    };
    let out = resolveTokens(text, values);
    out = out.split('{{OVERDUE_TABLE}}').join(tableFor(i => i.daysOverdue >= 0));
    out = out.split('{{NOT_DUE_TABLE}}').join(tableFor(i => i.daysOverdue < 0));
    out = out.split('{{ALL_OUTSTANDING_TABLE}}').join(tableFor(() => true));
    out = out.split('{{INVOICE_TABLE}}').join(tableFor(() => true));
    return out;
}
export function WhatsAppModal({ customer, invoice, onClose, onSent }) {
    const companyName = useCompanyName();
    const allInvoices = invoice ? [invoice] : customer.invoices.filter(i => !i.isPaid);
    const [mode, setMode] = useState('ext');
    const [body, setBody] = useState('');
    const [selectedIds, setSelectedIds] = useState(new Set(allInvoices.map(i => i.id)));
    const [imageCopied, setImageCopied] = useState(false);
    const [savedTemplates, setSavedTemplates] = useState([]);
    const { toast } = useToast();
    useEffect(() => {
        function onKey(e) { if (e.key === 'Escape')
            onClose(); }
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    const selectedInvoices = allInvoices.filter(i => selectedIds.has(i.id));
    const totalAmt = selectedInvoices.reduce((s, i) => s + i.invoiceAmount, 0);
    const total = selectedInvoices.reduce((s, i) => s + i.outstandingAmount, 0);
    const phone = customer.phone?.replace(/[^0-9+]/g, '') || '';
    // Load saved templates
    useEffect(() => {
        fetch('/api/templates').then(r => r.json()).then((tpls) => {
            setSavedTemplates(tpls);
        }).catch(() => { });
    }, []);
    function buildFromTemplate(m) {
        const key = `wa_${m}`;
        const tpl = savedTemplates.find(t => t.key === key);
        if (tpl) {
            return applyWATokens(tpl.body, customer.name, selectedInvoices, companyName || 'Collections');
        }
        return buildMessage(m, customer.name, companyName || 'Collections', selectedInvoices);
    }
    useEffect(() => {
        setBody(buildFromTemplate(mode));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, customer.name, companyName, selectedIds.size, savedTemplates]);
    function toggleInvoice(id) {
        setSelectedIds(prev => {
            const next = new Set(prev);
            next.has(id) ? next.delete(id) : next.add(id);
            return next;
        });
    }
    async function handleSend() {
        if (!phone) {
            toast('No phone number on file for this customer', 'error');
            return;
        }
        if (selectedInvoices.length === 0) {
            toast('Select at least one invoice', 'error');
            return;
        }
        const ok = await copyTableAsImage(selectedInvoices);
        if (ok) {
            setImageCopied(true);
            setTimeout(() => setImageCopied(false), 3000);
        }
        const waUrl = `https://wa.me/${phone}?text=${encodeURIComponent(body)}`;
        const el = document.createElement('a');
        el.href = waUrl;
        el.target = '_blank';
        el.rel = 'noopener noreferrer';
        el.style.display = 'none';
        document.body.appendChild(el);
        el.click();
        document.body.removeChild(el);
        try {
            const response = await fetch('/api/actions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    customerId: customer.id,
                    type: 'WHATSAPP_SENT',
                    status: 'DONE',
                    description: `WhatsApp compose opened for ${customer.name}`,
                    metadata: {
                        channel: 'whatsapp',
                        phone,
                        message: body,
                        invoiceIds: selectedInvoices.map((item) => item.id),
                    },
                }),
            });
            if (!response.ok) throw new Error('Activity could not be saved');
            toast('WhatsApp activity logged');
        } catch {
            toast('WhatsApp opened, but its activity could not be logged', 'error');
        }
        onSent();
    }
    return (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 backdrop-blur-sm whatsapp-modal">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col whatsapp-modal-card">

        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#e0ddd4] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <span className="w-5 h-5 text-[#25d366]">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
            </span>
            <div>
              <h2 className="font-semibold text-[14px] text-gray-900">{customer.name}</h2>
              <p className="text-[11px] text-gray-400">{phone || 'No phone number'}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none p-1">&times;</button>
        </div>

        {/* Mode tabs */}
        <div className="flex border-b border-[#e0ddd4] shrink-0 px-1">
          {MODES.map(m => (<button key={m.key} onClick={() => setMode(m.key)} className={`px-4 py-2.5 text-[12px] font-medium border-b-2 transition-colors ${mode === m.key ? 'border-[#25d366] text-[#128C7E]' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
              {m.label}
            </button>))}
        </div>

        {/* Two-column content */}
        <div className="flex-1 flex min-h-0 overflow-hidden whatsapp-modal-content">

          {/* ── Left: Invoice list ── */}
          <div className="w-52 border-r border-[#e0ddd4] flex flex-col shrink-0 whatsapp-invoice-panel">
            <div className="px-3 py-2.5 bg-[#f0efe9] border-b border-[#e0ddd4] flex items-center justify-between">
              <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-gray-500">Invoices</span>
              <button onClick={() => {
            const allSelected = selectedIds.size === allInvoices.length;
            setSelectedIds(allSelected ? new Set() : new Set(allInvoices.map(i => i.id)));
        }} className="text-[10.5px] text-[#128C7E] hover:underline">
                {selectedIds.size === allInvoices.length ? 'None' : 'All'}
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">
              {allInvoices.map(inv => {
            const selected = selectedIds.has(inv.id);
            return (<label key={inv.id} className={`flex items-start gap-2 px-3 py-2.5 cursor-pointer border-b border-[#f0efe9] transition-colors ${selected ? 'bg-green-50' : 'hover:bg-[#fafaf7]'}`}>
                    <input type="checkbox" checked={selected} onChange={() => toggleInvoice(inv.id)} className="mt-0.5 w-3.5 h-3.5 accent-[#25d366] shrink-0"/>
                    <div className="min-w-0">
                      <p className="text-[11.5px] font-mono font-semibold text-gray-900 truncate">{inv.invoiceNumber}</p>
                      <p className="text-[11px] text-gray-600 tabular-nums">{formatCurrency(inv.outstandingAmount)}</p>
                      {inv.daysOverdue >= 0
                    ? <p className="text-[10px] text-red-600 font-medium">{inv.daysOverdue}d overdue</p>
                    : <p className="text-[10px] text-green-600">Current</p>}
                    </div>
                  </label>);
        })}
            </div>
            <div className="px-3 py-2.5 bg-[#f4f3ef] border-t border-[#e0ddd4]">
              <p className="text-[10.5px] text-gray-500">{selectedIds.size} of {allInvoices.length} selected</p>
              <p className="text-[12.5px] font-bold text-gray-900 tabular-nums">{formatCurrency(total)}</p>
            </div>
          </div>

          {/* ── Right: Message editor ── */}
          <div className="flex-1 flex flex-col overflow-hidden whatsapp-message-panel">
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {/* WhatsApp-style chat preview + editable */}
              <div className="bg-[#e5ddc5] rounded-xl p-3 flex-1">
                {selectedInvoices.length > 0 && (<div className="bg-white rounded-md p-2 mb-2 shadow-sm overflow-x-auto max-h-28">
                    <table className="text-[9.5px] w-full" style={{ borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ background: '#075e54' }}>
                          {(() => {
                const enabledCols = getEnabledColumns('external');
                const chatCols = enabledCols.map((id) => getColumnDef(id, 'external')).filter(Boolean);
                return chatCols.map((c) => (<th key={c.id} style={{ padding: '3px 5px', color: '#fff', textAlign: c.align === 'right' ? 'right' : 'left', fontWeight: 600, fontSize: 9 }}>{c.label}</th>));
            })()}
                        </tr>
                      </thead>
                      <tbody>
                        {(() => {
                const enabledCols = getEnabledColumns('external');
                const chatCols = enabledCols.map((id) => getColumnDef(id, 'external')).filter(Boolean);
                return <>
                            {selectedInvoices.map((inv, idx) => (<tr key={inv.id} style={{ background: idx % 2 === 0 ? '#fff' : '#f9f9f7' }}>
                                {chatCols.map((c) => (<td key={c.id} style={{ padding: '3px 5px', textAlign: c.align === 'right' ? 'right' : 'left', fontSize: 9, fontFamily: c.id === 'invoiceNo' ? 'monospace' : undefined, color: c.id === 'daysOverdue' ? (inv.daysOverdue >= 0 ? '#b91c1c' : '#15803d') : undefined, fontWeight: c.id === 'outstanding' || c.id === 'daysOverdue' ? 600 : undefined }}>
                                    {c.getTextValue(inv)}
                                  </td>))}
                              </tr>))}
                            <tr style={{ background: '#e8f4fd', fontWeight: 700, fontSize: 9 }}>
                              {chatCols.map((c, ci) => {
                        let content = '';
                        let style = { padding: '3px 5px', fontSize: 9, fontWeight: 700 };
                        if (ci === 0) {
                            content = 'TOTAL';
                            style.textAlign = 'left';
                        }
                        else if (c.id === 'invoiceAmt') {
                            content = formatCurrency(totalAmt);
                            style.textAlign = 'right';
                        }
                        else if (c.id === 'outstanding') {
                            content = formatCurrency(total);
                            style.textAlign = 'right';
                        }
                        else {
                            style.textAlign = c.align === 'right' ? 'right' : 'left';
                        }
                        return <td key={c.id} style={style}>{content}</td>;
                    })}
                            </tr>
                          </>;
            })()}
                      </tbody>
                    </table>
                  </div>)}
                <div className="bg-white rounded-lg rounded-tl-none shadow-sm p-2.5 relative">
                  <div className="absolute -top-1.5 -left-1.5 w-3 h-3 bg-white" style={{ clipPath: 'polygon(0 0, 100% 0, 100% 100%)' }}/>
                  <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={6} className="w-full text-[12.5px] font-mono bg-transparent focus:outline-none resize-none text-gray-800 leading-relaxed" placeholder="Type your message…"/>
                  <div className="flex justify-end">
                    <span className="text-[9.5px] text-gray-400">{new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} ✓✓</span>
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between">
                <button onClick={() => setBody(buildFromTemplate(mode))} className="text-[11px] text-[#128C7E] hover:underline">↺ Reset to template</button>
                <span className="text-[11px] text-gray-400">{body.length} chars</span>
              </div>
              {imageCopied && (<div className="bg-green-50 border border-green-200 text-green-700 text-[12px] px-3 py-2 rounded-lg flex items-center gap-2">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7"/></svg>
                  Invoice table image copied — paste it in WhatsApp chat.
                </div>)}
              {!phone && <div className="bg-red-50 border border-red-200 text-red-700 text-[12px] px-3 py-2 rounded-lg">No phone number on file for this customer.</div>}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#e0ddd4] flex items-center gap-2 shrink-0">
          <button onClick={handleSend} disabled={!phone || selectedInvoices.length === 0} className="flex items-center gap-2 px-4 py-2 bg-[#25d366] hover:bg-[#20ba58] disabled:opacity-40 disabled:cursor-not-allowed text-white text-[12.5px] font-semibold rounded-lg transition-colors">
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
            Open WhatsApp
            <span className="text-[11px] opacity-75 font-normal">(table copied)</span>
          </button>
          <button onClick={onClose} className="ml-auto px-4 py-2 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600 transition-colors">
            Close
          </button>
        </div>
      </div>
    </div>);
}
