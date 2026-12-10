'use client';
import { useState, useEffect, useCallback } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { safeJson } from '@/lib/http';
import { useToast } from '@/lib/toast';
import { todayISO } from '@/lib/utils';
import { jsPDF } from 'jspdf';
const REPORTS = [
    { key: 'overdue', label: 'Overdue Invoices', desc: 'All overdue invoices grouped by customer with aging buckets', color: 'border-l-red-500', tag: 'Collections', tagCls: 'bg-red-50 text-red-700 border-red-100' },
    { key: 'not_due', label: 'Upcoming (Not Due)', desc: 'Invoices not yet due — upcoming payment schedule', color: 'border-l-blue-500', tag: 'AR', tagCls: 'bg-blue-50 text-blue-700 border-blue-100' },
    { key: 'watchlist', label: 'Weekly Watchlist', desc: 'Overdue + upcoming invoices for weekly management review', color: 'border-l-amber-500', tag: 'Management', tagCls: 'bg-amber-50 text-amber-700 border-amber-100' },
    { key: 'commitments', label: 'Commitments Register', desc: 'All payment commitments with status (pending, broken, fulfilled)', color: 'border-l-purple-500', tag: 'Collections', tagCls: 'bg-purple-50 text-purple-700 border-purple-100' },
    { key: 'srep15', label: 'Sales Rep Alert (15d+)', desc: 'Customers 15+ days overdue — sales rep escalation list', color: 'border-l-orange-500', tag: 'Escalation', tagCls: 'bg-orange-50 text-orange-700 border-orange-100' },
    { key: 'head20', label: 'Head Escalation (20d+)', desc: 'Customers 20+ days overdue — senior management action required', color: 'border-l-red-700', tag: 'Escalation', tagCls: 'bg-red-50 text-red-800 border-red-200' },
    { key: 'payments', label: 'Payments History', desc: 'All recorded payments with invoice and customer details', color: 'border-l-green-500', tag: 'Finance', tagCls: 'bg-green-50 text-green-700 border-green-100' },
    { key: 'full', label: 'Full Collections Report', desc: 'Multi-sheet: summary + invoice detail + overdue breakdown', color: 'border-l-[#1b4f99]', tag: 'Management', tagCls: 'bg-blue-50 text-blue-700 border-blue-100' },
    { key: 'srep', label: 'SRep Report', desc: 'SREP-wise report with customer overdue summary — one sheet per sales rep', color: 'border-l-[#0d9488]', tag: 'SREP', tagCls: 'bg-teal-50 text-teal-700 border-teal-200' },
    { key: 'srep_shortage', label: 'SRep (Shortage) Report', desc: 'SREP-wise report for shortage-tagged invoices only', color: 'border-l-[#dc2626]', tag: 'SREP', tagCls: 'bg-red-50 text-red-700 border-red-200' },
    { key: 'customer_summary', label: 'Customer Summary', desc: 'All customers with overdue, not-due and total outstanding in Crore', color: 'border-l-[#002060]', tag: 'AR', tagCls: 'bg-blue-50 text-blue-700 border-blue-200' },
];
const DOWNLOAD_ICONS = {
    overdue: '📋', not_due: '📅', watchlist: '👁', commitments: '🤝',
    srep15: '⚠️', head20: '🚨', payments: '💳', full: '📊', srep: '📑', srep_shortage: '🔴', customer_summary: '📋',
};
export default function ReportsPage() {
    const searchParams = useSearchParams();
    const router = useRouter();
    const [tab, setTab] = useState(() => searchParams.get('tab') || 'reports');
    const [loading, setLoading] = useState(null);
    const [configs, setConfigs] = useState([]);
    const [newName, setNewName] = useState('');
    const [newKey, setNewKey] = useState('overdue');
    const [saving, setSaving] = useState(false);
    const [customers, setCustomers] = useState([]);
    const [stmtCustomerId, setStmtCustomerId] = useState('');
    const [stmtLoading, setStmtLoading] = useState(false);
    const [companyName, setCompanyName] = useState('Your Company');
    const defaultFrom = todayISO().slice(0, 8) + '01';
    const defaultTo = todayISO();
    const [realisFrom, setRealisFrom] = useState(defaultFrom);
    const [realisTo, setRealisTo] = useState(defaultTo);
    const [realisLoading, setRealisLoading] = useState(false);
    const { toast } = useToast();
    useEffect(() => {
        // The endpoint returns one page at a time; the picker needs every customer.
        (async () => {
            const all = [];
            for (let page = 1, pages = 1; page <= pages; page += 1) {
                const response = await fetch(`/api/customers?pageSize=1000&page=${page}`);
                if (!response.ok)
                    throw new Error(`Customer list returned ${response.status}`);
                const payload = await response.json();
                all.push(...(payload.customers || []));
                pages = payload.totalPages || 1;
            }
            setCustomers(all.sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''))));
        })().catch(() => toast('Could not load the customer list', 'error'));
        fetch('/api/settings').then(r => r.json()).then((s) => {
            if (s.company_name)
                setCompanyName(s.company_name);
        });
    }, []);
    const loadConfigs = useCallback(async () => {
        const res = await fetch('/api/report-configs');
        if (res.ok)
            setConfigs(await safeJson(res, []));
    }, []);
    useEffect(() => { loadConfigs(); }, [loadConfigs]);
    async function downloadReport(type, label) {
        setLoading(type);
        try {
            if (type === 'full') {
                const { buildSheet } = await import('@/lib/excel');
                const [res1, res2, res3] = await Promise.all([
                    fetch('/api/reports?type=overdue'),
                    fetch('/api/reports?type=not_due'),
                    fetch('/api/reports?type=commitments'),
                ]);
                const d1 = await safeJson(res1, {});
                const d2 = await safeJson(res2, {});
                const d3 = await safeJson(res3, {});
                const XLSX = await import('xlsx');
                const wb = XLSX.utils.book_new();
                if (d1.rows?.length) {
                    const hdrs = Object.keys(d1.rows[0]);
                    const data = d1.rows.map(r => hdrs.map(h => {
                        const v = r[h];
                        return v ?? '';
                    }));
                    XLSX.utils.book_append_sheet(wb, buildSheet(hdrs, data, hdrs.map(() => 18)), 'Overdue Invoices');
                }
                if (d2.rows?.length) {
                    const hdrs = Object.keys(d2.rows[0]);
                    const data = d2.rows.map(r => hdrs.map(h => {
                        const v = r[h];
                        return v ?? '';
                    }));
                    XLSX.utils.book_append_sheet(wb, buildSheet(hdrs, data, hdrs.map(() => 18)), 'Upcoming (Not Due)');
                }
                if (d3.rows?.length) {
                    const hdrs = Object.keys(d3.rows[0]);
                    const data = d3.rows.map(r => hdrs.map(h => {
                        const v = r[h];
                        return v ?? '';
                    }));
                    XLSX.utils.book_append_sheet(wb, buildSheet(hdrs, data, hdrs.map(() => 18)), 'Commitments Register');
                }
                if (!d1.rows?.length && !d2.rows?.length && !d3.rows?.length) {
                    toast('No data to generate report', 'info');
                    setLoading(null);
                    return;
                }
                XLSX.writeFile(wb, `Full_Collections_Report_${todayISO()}.xlsx`);
                setLoading(null);
                return;
            }
            if (type === 'srep' || type === 'srep_shortage') {
                setLoading(type);
                const res = await fetch(`/api/reports?type=${type}`);
                const data = await safeJson(res, { sheets: [], companyName: 'Company' });
                const hasData = data.sheets.some(s => s.rows.length > 0);
                if (!hasData) {
                    toast('No data to generate report', 'info');
                    setLoading(null);
                    return;
                }
                const XLSX = await import('xlsx');
                const wb = XLSX.utils.book_new();
                const yellowSt = { font: { bold: true, sz: 14 }, fill: { fgColor: { rgb: 'FFFF00' } }, alignment: { horizontal: 'center', vertical: 'center' }, numFmt: '#,##0.00' };
                const blueSt = { font: { bold: true, sz: 12, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '2F75B5' } }, alignment: { horizontal: 'center', vertical: 'center' } };
                const crSt = { numFmt: '#,##0.00', alignment: { horizontal: 'right', vertical: 'center' } };
                const altSt = { fill: { fgColor: { rgb: 'F4F3EF' } } };
                const dateSt = { numFmt: 'DD-MMM-YYYY', alignment: { horizontal: 'center', vertical: 'center' } };
                const numSt = { numFmt: '#,##0', alignment: { horizontal: 'right', vertical: 'center' } };
                const txtSt = { alignment: { horizontal: 'left', vertical: 'center' } };
                for (const sheet of data.sheets) {
                    const { srepName, rows } = sheet;
                    const numRows = rows.length;
                    const dataR0 = 3;
                    const dataR1 = dataR0 + numRows - 1;
                    const cols = 6;
                    const aoa = [];
                    aoa.push(new Array(cols).fill(''));
                    const r2 = new Array(cols).fill('');
                    r2[1] = srepName;
                    r2[2] = 0;
                    r2[3] = data.companyName;
                    r2[4] = 0;
                    if (type === 'srep_shortage')
                        r2[5] = 'DEDUCTION';
                    aoa.push(r2);
                    const r3 = new Array(cols).fill('');
                    r3[1] = 'NAME OF THE PARTY';
                    r3[2] = 'DUE AMT IN CR';
                    r3[3] = 'DUE FROM';
                    r3[4] = 'EXPOSURE';
                    r3[5] = 'OD DAYS';
                    aoa.push(r3);
                    const CR = 10000000;
                    for (const row of rows) {
                        const dr = new Array(cols).fill('');
                        dr[1] = row.customerName;
                        dr[2] = row.totalOverdue / CR;
                        dr[3] = row.oldestDueDate ? new Date(row.oldestDueDate + 'T00:00:00') : '';
                        dr[4] = row.totalOutstanding / CR;
                        dr[5] = row.oldestOverdueDays;
                        aoa.push(dr);
                    }
                    const ws = XLSX.utils.aoa_to_sheet(aoa);
                    for (let c = 1; c <= 5; c++) {
                        const c2 = XLSX.utils.encode_cell({ r: 1, c });
                        if (ws[c2])
                            ws[c2].s = yellowSt;
                    }
                    for (let c = 1; c <= 5; c++) {
                        const c3 = XLSX.utils.encode_cell({ r: 2, c });
                        if (ws[c3])
                            ws[c3].s = blueSt;
                    }
                    if (numRows > 0) {
                        const cFormula = XLSX.utils.encode_cell({ r: 1, c: 2 });
                        ws[cFormula] = { t: 'n', f: `SUM(C${dataR0 + 1}:C${dataR1 + 1})`, v: null, s: yellowSt };
                        const eFormula = XLSX.utils.encode_cell({ r: 1, c: 4 });
                        ws[eFormula] = { t: 'n', f: `SUM(E${dataR0 + 1}:E${dataR1 + 1})`, v: null, s: yellowSt };
                    }
                    for (let ri = 0; ri < numRows; ri++) {
                        const rr = dataR0 + ri;
                        const isAlt = ri % 2 === 0;
                        for (let c = 0; c < cols; c++) {
                            const ref = XLSX.utils.encode_cell({ r: rr, c });
                            if (!ws[ref])
                                continue;
                            const base = isAlt ? { ...altSt } : {};
                            if (c === 1)
                                ws[ref].s = { ...base, ...txtSt };
                            else if (c === 2 || c === 4)
                                ws[ref].s = { ...base, ...crSt };
                            else if (c === 5)
                                ws[ref].s = { ...base, ...numSt };
                            else if (c === 3) {
                                ws[ref].s = { ...base, ...dateSt };
                                if (ws[ref].v instanceof Date)
                                    ws[ref].t = 'd';
                            }
                            else
                                ws[ref].s = base;
                        }
                    }
                    /* no merges */
                    ws['!cols'] = [{ wch: 3 }, { wch: 30 }, { wch: 18 }, { wch: 16 }, { wch: 18 }, { wch: 14 }];
                    XLSX.utils.book_append_sheet(wb, ws, srepName.slice(0, 31));
                }
                XLSX.writeFile(wb, `SRep_Report_${todayISO()}.xlsx`);
                setLoading(null);
                return;
            }
            if (type === 'customer_summary') {
                setLoading('customer_summary');
                const res = await fetch('/api/reports?type=customer_summary');
                const data = await safeJson(res, { rows: [], companyName: '' });
                if (!data.rows.length) {
                    toast('No data to generate report', 'info');
                    setLoading(null);
                    return;
                }
                const XLSX = await import('xlsx');
                const wb = XLSX.utils.book_new();
                const CR = 10000000;
                const titleSt = { font: { bold: true, sz: 18 }, alignment: { horizontal: 'center', vertical: 'center' } };
                const hdrSt = { font: { bold: true, sz: 14, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '002060' } }, alignment: { horizontal: 'center', vertical: 'center' } };
                const altSt = { fill: { fgColor: { rgb: 'F4F3EF' } } };
                const crSt = { numFmt: '#,##0.00', alignment: { horizontal: 'right', vertical: 'center' } };
                const txtSt = { alignment: { horizontal: 'left', vertical: 'center' } };
                const cols = 4;
                const aoa = [];
                const todayStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
                const title = `${(data.companyName || 'Your Company').toUpperCase()} EXPOSURE AS ON ${todayStr}`;
                aoa.push([title, '', '', '']);
                aoa.push(new Array(cols).fill(''));
                aoa.push(['NAME OF THE PARTY', 'DUE', 'NOT DUE', 'GRAND TOTAL']);
                for (const row of data.rows) {
                    const dr = new Array(cols).fill('');
                    dr[0] = row.customerName;
                    dr[1] = row.due / CR;
                    dr[2] = row.notDue / CR;
                    dr[3] = row.due / CR + row.notDue / CR;
                    aoa.push(dr);
                }
                const ws = XLSX.utils.aoa_to_sheet(aoa);
                for (let c = 0; c < cols; c++) {
                    const r1 = XLSX.utils.encode_cell({ r: 0, c });
                    if (ws[r1])
                        ws[r1].s = titleSt;
                }
                for (let c = 0; c < cols; c++) {
                    const r3 = XLSX.utils.encode_cell({ r: 2, c });
                    if (ws[r3])
                        ws[r3].s = hdrSt;
                }
                const numRows = data.rows.length;
                for (let ri = 0; ri < numRows; ri++) {
                    const rr = 3 + ri;
                    const isAlt = ri % 2 === 0;
                    for (let c = 0; c < cols; c++) {
                        const ref = XLSX.utils.encode_cell({ r: rr, c });
                        if (!ws[ref])
                            continue;
                        const base = isAlt ? { ...altSt } : {};
                        if (c === 0)
                            ws[ref].s = { ...base, ...txtSt };
                        else
                            ws[ref].s = { ...base, ...crSt };
                    }
                }
                ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }];
                ws['!cols'] = [{ wch: 30 }, { wch: 18 }, { wch: 18 }, { wch: 18 }];
                XLSX.utils.book_append_sheet(wb, ws, 'Customer Summary');
                XLSX.writeFile(wb, `Customer_Summary_${todayISO()}.xlsx`);
                setLoading(null);
                return;
            }
            const res = await fetch(`/api/reports?type=${type}`);
            const data = await safeJson(res, {});
            if (!res.ok) {
                toast(data.error || 'Failed to generate report', 'error');
                setLoading(null);
                return;
            }
            if (!data.rows?.length) {
                toast('No data to generate report', 'info');
                setLoading(null);
                return;
            }
            const { exportToExcel } = await import('@/lib/excel');
            exportToExcel(data.rows, label, label.slice(0, 31));
            setLoading(null);
        }
        catch {
            toast('Error generating report', 'error');
            setLoading(null);
        }
    }
    async function generateStatement() {
        if (!stmtCustomerId) {
            toast('Select a customer first', 'error');
            return;
        }
        setStmtLoading(true);
        const [custRes, invRes] = await Promise.all([
            fetch(`/api/customers/${stmtCustomerId}`),
            fetch(`/api/invoices?customerId=${stmtCustomerId}`),
        ]);
        const cust = await custRes.json();
        const invData = await invRes.json();
        const invList = Array.isArray(invData.invoices) ? invData.invoices : Array.isArray(invData) ? invData : [];
        const invoices = invList.map((i) => ({
            ...i, invoiceAmount: Number(i.invoiceAmount), outstandingAmount: Number(i.outstandingAmount),
        }));
        setStmtLoading(false);
        const unpaid = invoices.filter(i => !i.isPaid);
        const totalOutstanding = unpaid.reduce((s, i) => s + i.outstandingAmount, 0);
        const totalOverdue = unpaid.filter(i => i.daysOverdue >= 0).reduce((s, i) => s + i.outstandingAmount, 0);
        const today = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        const doc = new jsPDF();
        let y = 20;
        doc.setFontSize(16).setTextColor(27, 79, 153);
        doc.text(companyName, 14, y);
        y += 8;
        doc.setFontSize(10).setTextColor(100, 100, 100);
        doc.text(`Account Statement - ${cust.name} - As of ${today}`, 14, y);
        y += 12;
        doc.setFontSize(11).setTextColor(0, 0, 0);
        doc.text(`Total Outstanding: ${totalOutstanding.toLocaleString('en-IN')}`, 14, y);
        doc.text(`Total Overdue: ${totalOverdue.toLocaleString('en-IN')}`, 80, y);
        doc.text(`Open Invoices: ${unpaid.length}`, 160, y);
        y += 14;
        const rows = unpaid.sort((a, b) => (b.daysOverdue || 0) - (a.daysOverdue || 0));
        const cols = ['Invoice #', 'Date', 'Due Date', 'Amt', 'Outstd.', 'Status'];
        const w = [40, 30, 30, 28, 28, 24];
        const rowH = 7;
        const pageW = 190;
        // Draw header
        doc.setFontSize(8).setFont(undefined, 'bold').setTextColor(255);
        let x = 10;
        cols.forEach((c, i) => {
            doc.setFillColor(24, 24, 27);
            doc.rect(x, y, w[i], rowH, 'F');
            doc.text(c, x + 1, y + 5);
            x += w[i];
        });
        doc.setFont(undefined, 'normal');
        y += rowH;
        // Draw rows
        rows.forEach((inv, ri) => {
            if (y > 270) {
                doc.addPage();
                y = 20;
            }
            x = 10;
            const isAlt = ri % 2 === 0;
            const cells = [
                inv.invoiceNumber,
                inv.invoiceDate ? new Date(inv.invoiceDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' }) : '-',
                inv.dueDate ? new Date(inv.dueDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' }) : '-',
                inv.invoiceAmount.toLocaleString('en-IN'),
                inv.outstandingAmount.toLocaleString('en-IN'),
                inv.daysOverdue >= 0 ? `${inv.daysOverdue}d` : 'Current',
            ];
            cells.forEach((c, i) => {
                if (isAlt) {
                    doc.setFillColor(244, 243, 239);
                    doc.rect(x, y, w[i], rowH, 'F');
                }
                doc.setFontSize(7).setTextColor(0, 0, 0);
                doc.text(c, x + 1, y + 5);
                x += w[i];
            });
            y += rowH;
        });
        // Draw footer
        if (y > 260) {
            doc.addPage();
            y = 20;
        }
        doc.setFont(undefined, 'bold').setFillColor(240, 239, 233);
        doc.rect(10, y, 156, rowH, 'F');
        doc.setFontSize(8);
        doc.text(`Total Outstanding: ${totalOutstanding.toLocaleString('en-IN')}`, 11, y + 5);
        doc.text(totalOutstanding.toLocaleString('en-IN'), 166, y + 5, { align: 'right' });
        doc.setFontSize(8).setTextColor(150, 150, 150).setFont(undefined, 'normal');
        doc.text(`Generated by Collections App - ${today}`, 14, doc.internal.pageSize.height - 10);
        doc.save(`Statement_${cust.name.replace(/\s+/g, '_')}.pdf`);
        toast('Statement PDF downloaded!');
    }
    async function saveConfig() {
        if (!newName.trim())
            return;
        setSaving(true);
        await fetch('/api/report-configs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: newName.trim(), config: { reportKey: newKey, label: REPORTS.find(r => r.key === newKey)?.label || newKey } }),
        });
        setNewName('');
        setSaving(false);
        loadConfigs();
    }
    return (<div className="p-4 md:p-5 flex flex-col gap-4 h-full overflow-hidden bg-[#f4f3ef]">
      <div>
        <h2 className="text-[15px] font-semibold text-gray-900 tracking-tight">Reports & Exports</h2>
        <p className="text-[12px] text-gray-500 mt-0.5">Generate styled Excel reports for collections, escalation, and management review.</p>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 p-1 bg-white border border-[#e0ddd4] rounded-lg w-fit shadow-sm">
        {[['reports', 'Standard Reports'], ['realisations', 'Realisations'], ['statement', 'Statement PDF'], ['saved', 'Saved Presets']].map(([k, l]) => (<button key={k} onClick={() => { setTab(k); router.replace(`/reports?tab=${k}`, { scroll: false }); }} className={`px-4 py-1.5 rounded-md text-[12.5px] font-medium transition-all ${tab === k ? 'bg-[#18181b] text-white shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
            {l}
          </button>))}
      </div>

      {tab === 'realisations' && (<div className="max-w-lg bg-white border border-[#e0ddd4] rounded-xl p-6 shadow-sm">
          <h3 className="font-semibold text-gray-900 text-[14px] mb-1">Realisations Report</h3>
          <p className="text-[12px] text-gray-500 mb-4">Export actual collections (payments received) for a selected period as Excel. Includes customer, invoice, amount, source, and reference.</p>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">From Date</label>
                <input type="date" value={realisFrom} onChange={e => setRealisFrom(e.target.value)} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100"/>
              </div>
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">To Date</label>
                <input type="date" value={realisTo} onChange={e => setRealisTo(e.target.value)} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100"/>
              </div>
            </div>
            <button disabled={realisLoading} onClick={async () => {
                setRealisLoading(true);
                const res = await fetch(`/api/reports?type=realisations&from=${realisFrom}&to=${realisTo}`);
                const data = await safeJson(res, {});
                const { exportToExcel } = await import('@/lib/excel');
                const label = `Realisations_${realisFrom}_to_${realisTo}`;
                exportToExcel(data.rows || [], label, 'Realisations');
                setRealisLoading(false);
                toast(`Exported ${data.rows?.length || 0} records`);
            }} className="flex items-center gap-2 px-5 py-2.5 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[13px] font-medium rounded-lg transition-colors w-full justify-center">
              {realisLoading
                ? <><svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>Generating…</>
                : <><svg className="w-4 h-4 text-green-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>Download Excel</>}
            </button>
          </div>
        </div>)}

      {tab === 'statement' && (<div className="max-w-lg bg-white border border-[#e0ddd4] rounded-xl p-6 shadow-sm">
          <h3 className="font-semibold text-gray-900 text-[14px] mb-1">Customer Account Statement</h3>
          <p className="text-[12px] text-gray-500 mb-4">Generate a printable statement showing all outstanding invoices for a customer. Opens in a new tab — use browser print to save as PDF.</p>
          <div className="space-y-3">
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">Select Customer</label>
              <select value={stmtCustomerId} onChange={e => setStmtCustomerId(e.target.value)} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100">
                <option value="">— Choose customer —</option>
                {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <button onClick={generateStatement} disabled={stmtLoading || !stmtCustomerId} className="flex items-center gap-2 px-5 py-2.5 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[13px] font-medium rounded-lg transition-colors w-full justify-center">
              {stmtLoading
                ? <><svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>Generating…</>
                : <><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>Generate Statement</>}
            </button>
          </div>
        </div>)}

      {tab === 'reports' && (<div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {REPORTS.map((r) => (<div key={r.key} className={`bg-white border border-[#e0ddd4] border-l-4 ${r.color} rounded-xl p-4 flex flex-col gap-3 hover:shadow-md transition-shadow`}>
              <div className="flex items-start justify-between">
                <span className="text-[20px] leading-none">{DOWNLOAD_ICONS[r.key]}</span>
                <span className={`text-[9.5px] font-semibold uppercase tracking-[0.08em] px-2 py-0.5 rounded-full border ${r.tagCls}`}>{r.tag}</span>
              </div>
              <div className="flex-1">
                <h3 className="font-semibold text-gray-900 text-[13px] leading-snug mb-1">{r.label}</h3>
                <p className="text-[11.5px] text-gray-500 leading-relaxed">{r.desc}</p>
              </div>
              <button onClick={() => downloadReport(r.key, r.label)} disabled={loading === r.key} className="flex items-center justify-center gap-2 w-full px-3 py-2 bg-[#18181b] hover:bg-[#2d2c28] disabled:opacity-60 text-white text-[12px] font-medium rounded-lg transition-colors">
                {loading === r.key ? (<><svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>Generating…</>) : (<><svg className="w-3.5 h-3.5 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>Download Excel</>)}
              </button>
            </div>))}
        </div>)}

      {tab === 'saved' && (<div className="space-y-4 max-w-2xl">
          <div className="bg-white border border-[#e0ddd4] rounded-xl p-5 shadow-sm">
            <h3 className="font-semibold text-gray-900 text-[13px] mb-3">Save a Report Preset</h3>
            <div className="flex items-center gap-2">
              <select value={newKey} onChange={e => setNewKey(e.target.value)} className="border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef] flex-1">
                {REPORTS.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
              </select>
              <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Preset name…" className="border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] w-44 focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
              <button onClick={saveConfig} disabled={saving || !newName.trim()} className="px-4 py-2 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[12.5px] font-medium rounded-lg whitespace-nowrap">
                {saving ? 'Saving…' : 'Save Preset'}
              </button>
            </div>
          </div>

          {configs.length === 0 ? (<p className="text-[12.5px] text-gray-400 px-1">No saved presets yet.</p>) : (<div className="bg-white border border-[#e0ddd4] rounded-xl overflow-hidden shadow-sm">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
                    <th className="text-left px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Preset Name</th>
                    <th className="text-left px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Report Type</th>
                    <th className="px-4 py-2.5"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f0efe9]">
                  {configs.map(c => (<tr key={c.id} className="hover:bg-[#fafaf7]">
                      <td className="px-4 py-2.5 font-medium text-gray-900">{c.name}</td>
                      <td className="px-4 py-2.5 text-gray-500 text-[12.5px]">{c.config.label}</td>
                      <td className="px-4 py-2.5 text-right flex items-center justify-end gap-2">
                        <button onClick={() => downloadReport(c.config.reportKey, c.config.label)} disabled={loading === c.config.reportKey} className="px-3 py-1 text-[11px] bg-[#18181b] text-white rounded-md hover:bg-[#2d2c28] disabled:opacity-60">
                          {loading === c.config.reportKey ? '…' : 'Download'}
                        </button>
                        <button onClick={async () => { await fetch(`/api/report-configs?id=${c.id}`, { method: 'DELETE' }); loadConfigs(); }} className="px-3 py-1 text-[11px] border border-red-200 text-red-600 rounded-md hover:bg-red-50">Delete</button>
                      </td>
                    </tr>))}
                </tbody>
              </table>
            </div>)}
        </div>)}
    </div>);
}
