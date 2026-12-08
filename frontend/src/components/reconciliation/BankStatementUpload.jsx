'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';

function inr(value) {
    const n = Number(value || 0);
    return '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
}
async function errorOf(res, fallback) {
    const json = await res.json().catch(() => ({}));
    return new Error(json.detail || json.message || `${fallback} (${res.status})`);
}

export default function BankStatementUpload() {
    const fileRef = useRef(null);
    const legacyRef = useRef(null);
    const [uploading, setUploading] = useState(false);
    const [report, setReport] = useState(null);
    const [legacyReport, setLegacyReport] = useState(null);
    const [error, setError] = useState('');
    const [rules, setRules] = useState({ exclude: '', discountingPayers: '' });
    const [rulesSaved, setRulesSaved] = useState('');
    const [savingRules, setSavingRules] = useState(false);
    const [excluded, setExcluded] = useState(null);

    const loadRules = useCallback(async () => {
        try {
            const res = await apiFetch('/api/reconciliation/upload/rules', { cache: 'no-store' });
            if (!res.ok) return;
            const json = await res.json();
            setRules({ exclude: (json.exclude || []).join('\n'), discountingPayers: (json.discountingPayers || []).join('\n') });
        } catch { /* the editor simply stays empty */ }
    }, []);
    useEffect(() => { loadRules(); }, [loadRules]);

    async function upload(event) {
        const files = Array.from(event.target.files || []);
        if (!files.length) return;
        setUploading(true); setError(''); setReport(null);
        try {
            const fd = new FormData();
            files.forEach(file => fd.append('files', file));
            const res = await apiFetch('/api/reconciliation/upload/statements', { method: 'POST', body: fd });
            if (!res.ok) throw await errorOf(res, 'Upload failed');
            setReport((await res.json()).summary);
            setExcluded(null);
        } catch (err) {
            setError(err?.message || 'Upload failed.');
        } finally {
            setUploading(false);
            if (fileRef.current) fileRef.current.value = '';
        }
    }

    async function uploadLegacy(event) {
        const file = event.target.files?.[0];
        if (!file) return;
        setUploading(true); setError(''); setLegacyReport(null);
        try {
            const fd = new FormData();
            fd.append('file', file);
            const res = await apiFetch('/api/reconciliation/upload', { method: 'POST', body: fd });
            if (!res.ok) throw await errorOf(res, 'Upload failed');
            setLegacyReport((await res.json()).summary);
        } catch (err) {
            setError(err?.message || 'Upload failed.');
        } finally {
            setUploading(false);
            if (legacyRef.current) legacyRef.current.value = '';
        }
    }

    async function saveRules() {
        setSavingRules(true); setRulesSaved(''); setError('');
        try {
            const lines = value => value.split('\n').map(line => line.trim()).filter(Boolean);
            const res = await apiFetch('/api/reconciliation/upload/rules', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ exclude: lines(rules.exclude), discountingPayers: lines(rules.discountingPayers), applyToPending: true }),
            });
            if (!res.ok) throw await errorOf(res, 'Could not save the rules');
            const json = await res.json();
            setRulesSaved(`Saved. ${json.reapplied} pending credit${json.reapplied === 1 ? '' : 's'} re-checked with the new rules.`);
            setExcluded(null);
        } catch (err) {
            setError(err?.message || 'Could not save the rules.');
        } finally {
            setSavingRules(false);
        }
    }

    async function showExcluded() {
        setError('');
        try {
            const res = await apiFetch('/api/reconciliation/excluded', { cache: 'no-store' });
            if (!res.ok) throw await errorOf(res, 'Could not load');
            setExcluded(await res.json());
        } catch (err) { setError(err?.message || 'Could not load the excluded credits.'); }
    }

    async function restore(row) {
        setError('');
        try {
            const res = await apiFetch(`/api/reconciliation/${row.id}/exclusion`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ excluded: false }),
            });
            if (!res.ok) throw await errorOf(res, 'Could not include the credit');
            await showExcluded();
        } catch (err) { setError(err?.message || 'Could not include the credit.'); }
    }

    const card = 'bg-white border border-[#e0ddd4] rounded-xl shadow-sm p-5';
    const button = 'inline-flex px-4 py-2 rounded-lg bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12px] font-semibold shadow-sm cursor-pointer';
    const textarea = 'w-full min-h-[110px] rounded-lg border border-[#d8d5cc] px-3 py-2 text-[12px] font-mono';

    return (<div className="flex flex-col gap-3 max-w-[820px]">
      <div className={card}>
        <h3 className="font-semibold text-[13px] text-gray-900 mb-1">Bank Statements</h3>
        <p className="text-[12px] text-gray-500 mb-4">Select all the bank statements together - several files at once are fine (.xlsx / .xls; .csv and ZIP also work) for YES, Kotak, RBL, ICICI and HSBC. The bank is identified from the contents, never from the file name. Only credits are taken and the exclusion rules below are applied. Each credit is then matched, on the Reconcillation page, to the system's own invoices (the Outstanding Invoices data) and a consolidated Excel can be downloaded there.</p>
        <input ref={fileRef} type="file" multiple accept=".zip,.csv,.xls,.xlsx,.xlsm" onChange={upload} className="hidden" id="bank-statement-upload" />
        <label htmlFor="bank-statement-upload" className={`${button} ${uploading ? 'opacity-60 pointer-events-none' : ''}`}>
          {uploading ? 'Reading statements…' : 'Upload bank statements (one or many files)'}
        </label>
        {error && <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{error}</div>}
        {report && (<div role="status" className="mt-3 flex flex-col gap-2 text-[12px]">
          {report.missingBanks?.length > 0 && <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-800">Not in this upload: <strong>{report.missingBanks.join(', ')}</strong>. Check that no statement is missing.</div>}
          <ol className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-green-800 list-decimal list-inside leading-5">
            <li><strong>Credits:</strong> {report.rowsRead} rows read, {report.debitsDropped} debits / non-credits dropped, <strong>{report.credits} credits</strong> worth {inr(report.creditsAmount)}. {report.excluded} excluded by your rules ({inr(report.excludedAmount)}) leaves <strong>{report.salesCredits}</strong> ({inr(report.salesAmount)}); {report.regular} regular, {report.discounting} discounting.</li>
            <li><strong>Customer:</strong> {report.matchedToCustomer} matched, {report.unmatchedToCustomer} not matched.</li>
            <li><strong>Invoice:</strong> {report.matchedToInvoice} matched to a system invoice (number in narration or exact amount), {report.customerOnly} customer-only. Filter these on the Reconcillation page.</li>
            <li>{report.imported} imported, {report.alreadyPresent} already present.</li>
            {!report.invoicesAvailable && <li className="text-amber-800 list-none">The system has no open invoices yet, so credits cannot be matched to invoices. Upload them in the Outstanding Invoices tab.</li>}
            {!report.rulesConfigured && <li className="text-amber-800 list-none">No exclusion rules are set yet, so internal transfers, loan drawdowns and partner funding are still counted. Add them below.</li>}
          </ol>
          <table className="w-full text-[11px] border border-[#e0ddd4] rounded-lg overflow-hidden">
            <thead className="bg-[#f6f4ee] text-left"><tr><th className="px-2 py-1">File / sheet</th><th className="px-2 py-1">Bank</th><th className="px-2 py-1 text-right">Rows</th><th className="px-2 py-1 text-right">Credits</th><th className="px-2 py-1 text-right">Amount</th><th className="px-2 py-1 text-right">Debits dropped</th><th className="px-2 py-1 text-right">No date</th></tr></thead>
            <tbody>{(report.files || []).filter(f => f.status === 'read').map(f => <tr key={f.file} className="border-t border-[#eee9dd]">
              <td className="px-2 py-1">{f.file}{f.layout === 'generic' && <span className="ml-1 text-amber-700">(unfamiliar layout, read by column names)</span>}</td><td className="px-2 py-1">{f.bank}</td><td className="px-2 py-1 text-right">{f.rows}</td>
              <td className="px-2 py-1 text-right">{f.credits}</td><td className="px-2 py-1 text-right">{inr(f.creditsAmount)}</td><td className="px-2 py-1 text-right">{f.debitsDropped}</td><td className="px-2 py-1 text-right">{f.skippedNoDate}</td></tr>)}</tbody>
          </table>
          <table className="w-full text-[11px] border border-[#e0ddd4] rounded-lg overflow-hidden">
            <thead className="bg-[#f6f4ee] text-left"><tr><th className="px-2 py-1">Bank</th><th className="px-2 py-1 text-right">Credits</th><th className="px-2 py-1 text-right">Amount</th><th className="px-2 py-1 text-right">Excluded</th><th className="px-2 py-1 text-right">Imported</th></tr></thead>
            <tbody>{Object.entries(report.banks || {}).map(([bank, b]) => <tr key={bank} className="border-t border-[#eee9dd]">
              <td className="px-2 py-1 font-semibold">{bank}</td><td className="px-2 py-1 text-right">{b.credits}</td><td className="px-2 py-1 text-right">{inr(b.creditsAmount)}</td>
              <td className="px-2 py-1 text-right">{b.excluded} · {inr(b.excludedAmount)}</td><td className="px-2 py-1 text-right">{b.imported}{b.alreadyPresent ? ` (+${b.alreadyPresent} existing)` : ''}</td></tr>)}</tbody>
          </table>
          {report.files?.some(f => f.status !== 'read') && <ul className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700 list-disc list-inside">
            {report.files.filter(f => f.status !== 'read').map(f => <li key={f.file}>{f.file}: {f.message}</li>)}</ul>}
        </div>)}
      </div>

      <div className={card}>
        <h3 className="font-semibold text-[13px] text-gray-900 mb-1">Exclusion rules and discounting payers</h3>
        <p className="text-[12px] text-gray-500 mb-3">One entry per line, matched against the narration (case ignored). Start an entry with <code>re:</code> to use a regular expression. These lists are owned by the business: nothing is built in, so add the transfers between your own accounts, loan drawdowns and partner funding here. Credits that match an exclusion are kept out of reconciliation but listed below, so nothing disappears silently.</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="text-[11px] font-semibold text-gray-700">Exclude (non-sales credits)
            <textarea value={rules.exclude} onChange={e => setRules(r => ({ ...r, exclude: e.target.value }))} className={textarea} placeholder={'one pattern per line'} /></label>
          <label className="text-[11px] font-semibold text-gray-700">Discounting payers (type DISCOUNTING)
            <textarea value={rules.discountingPayers} onChange={e => setRules(r => ({ ...r, discountingPayers: e.target.value }))} className={textarea} placeholder={'one payer name per line'} /></label>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" onClick={saveRules} disabled={savingRules} className={`${button} ${savingRules ? 'opacity-60' : ''}`}>{savingRules ? 'Saving…' : 'Save rules and re-check pending credits'}</button>
          <button type="button" onClick={showExcluded} className="px-3 py-2 rounded-lg border border-[#d8d5cc] text-[12px] font-semibold text-gray-700">View excluded credits</button>
          {rulesSaved && <span className="text-[12px] text-green-700">{rulesSaved}</span>}
        </div>
        {excluded && <div className="mt-3 max-h-[320px] overflow-auto rounded-lg border border-[#e0ddd4]">
          <div className="px-3 py-2 text-[11px] bg-[#f6f4ee]">{excluded.count} excluded credits · {inr(excluded.amount)}</div>
          <table className="w-full text-[11px]"><thead className="text-left"><tr><th className="px-2 py-1">Date</th><th className="px-2 py-1">Bank</th><th className="px-2 py-1">Narration</th><th className="px-2 py-1 text-right">Amount</th><th className="px-2 py-1">Rule</th><th /></tr></thead>
            <tbody>{excluded.rows.map(row => <tr key={row.id} className="border-t border-[#eee9dd]">
              <td className="px-2 py-1 whitespace-nowrap">{row.receiptDate}</td><td className="px-2 py-1">{row.bank}</td><td className="px-2 py-1">{row.particulars}</td>
              <td className="px-2 py-1 text-right">{inr(row.amount)}</td><td className="px-2 py-1">{row.reason}</td>
              <td className="px-2 py-1"><button type="button" onClick={() => restore(row)} className="text-[#1b4f99] font-semibold">Include</button></td></tr>)}</tbody></table>
        </div>}
      </div>

      <div className={card}>
        <h3 className="font-semibold text-[13px] text-gray-900 mb-1">Consolidated statement (older format)</h3>
        <p className="text-[12px] text-gray-500 mb-3">The previous single consolidated workbook with Date, Particulars and AMT columns is still accepted.</p>
        <input ref={legacyRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" onChange={uploadLegacy} className="hidden" id="bank-statement-legacy-upload" />
        <label htmlFor="bank-statement-legacy-upload" className={`px-3 py-2 rounded-lg border border-[#d8d5cc] text-[12px] font-semibold text-gray-700 cursor-pointer inline-flex ${uploading ? 'opacity-60 pointer-events-none' : ''}`}>Upload consolidated file</label>
        {legacyReport && <div role="status" className="mt-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-[12px] text-green-800">{legacyReport.filename}: {legacyReport.imported} receipts imported, {legacyReport.alreadyPresent} already present. Total in file {inr(legacyReport.sourceTotal)}.</div>}
      </div>
    </div>);
}
