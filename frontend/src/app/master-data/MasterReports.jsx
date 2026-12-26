'use client';
import { useEffect, useState } from 'react';
import { Icon } from '@/app/shared/ui';

const LOOKS = [
  ['border-l-red-500', 'bg-red-50 text-red-700 border-red-100'],
  ['border-l-blue-500', 'bg-blue-50 text-blue-700 border-blue-100'],
  ['border-l-amber-500', 'bg-amber-50 text-amber-700 border-amber-100'],
  ['border-l-purple-500', 'bg-purple-50 text-purple-700 border-purple-100'],
  ['border-l-teal-500', 'bg-teal-50 text-teal-700 border-teal-100'],
];
const TABS = [['due', 'DUE'], ['notdue', 'NOT DUE'], ['all', 'OVERALL']];
const crore = (n) => `₹${(n / 1e7).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Cr`;

async function problem(res) {
  const data = await res.json().catch(() => ({}));
  return typeof data.detail === 'string' ? data.detail : `Request failed (${res.status})`;
}

/** Master Data > Reports (administrators only): one card per workbook. */
export default function MasterReports() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [bucket, setBucket] = useState('all');       // which part of the detailed report to download

  useEffect(() => {
    fetch('/api/master-data/reports', { cache: 'no-store' })
      .then(async (res) => { if (!res.ok) throw new Error(await problem(res)); setData(await res.json()); })
      .catch((e) => setError(e.message));
  }, []);

  async function download(card) {
    setBusy(card.key); setError('');
    try {
      const res = await fetch(card.url, { cache: 'no-store' });
      if (!res.ok) throw new Error(await problem(res));
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || card.file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  }

  const dmy = (iso) => iso.split('-').reverse().join('/');
  // The upload before the newest one, offered beside today's figures.
  const earlier = (report, name) => data?.previous && { key: `${report}-previous`, label: `Previous: ${dmy(data.previous)}`,
    url: `/api/master-data/reports/download?report=${report}&day=previous${report === 'os' ? `&bucket=${bucket}` : ''}`, file: `${name}_${dmy(data.previous).replaceAll('/', '-')}.xlsx` };
  const dated = (name) => (data ? `${name}_${dmy(data.as_on).replaceAll('/', '-')}.xlsx` : `${name}.xlsx`);

  const osName = { all: 'ALL_OS', due: 'ALL_OS_DUE', notdue: 'ALL_OS_NOT_DUE' }[bucket];
  const detail = !data ? 'Every open invoice, one sheet per salesman' : {
    all: `Every open invoice, due and not due, one sheet for each of ${data.all.salesmen} salesmen · ${crore(data.all.outstanding)}`,
    due: `Only invoices due as on ${dmy(data.as_on)}, one sheet per salesman · ${crore(data.all.overdue)}`,
    notdue: `Only invoices not yet due, one sheet per salesman · ${crore(data.all.notDue)}`,
  }[bucket];
  const cards = [
    { key: 'os', title: 'Weekly Detailed Report', tag: 'Invoice wise', icon: '📑', tabs: true, url: `/api/master-data/reports/download?report=os&bucket=${bucket}`,
      file: dated(osName), previous: earlier('os', osName), desc: detail },
    { key: 'weekly', title: 'Weekly Summary Report', tag: 'Party wise', icon: '📊', url: '/api/master-data/reports/download?report=weekly', file: dated('Weekly_Summary'), previous: earlier('weekly', 'Weekly_Summary'),
      desc: data ? `Due amounts and deductions by customer, one sheet for each of ${data.weekly.salesmen} salesmen · due ${crore(data.weekly.outstanding)}, deductions ${crore(data.weekly.partly)}` : 'Due amounts and deductions, one sheet per salesman' },
    { key: 'exposure', title: 'Exposure', tag: 'AR', icon: '📋', url: '/api/master-data/reports/download?report=exposure', file: dated('EXPOSURE'), previous: earlier('exposure', 'EXPOSURE'),
      desc: data ? `Due, not due and total for ${data.exposure.customers} customers · ${crore(data.exposure.total)}` : 'Due, not due and total for every customer' },
    { key: 'master', title: 'Customer Master', tag: 'Master', icon: '🗂️', url: '/api/master-data/customer-master/download', file: `Customer_Master_${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}.xlsx`,
      desc: 'Every customer with payment terms, salesman, reviewer, average days and status' },
    { key: 'baseline', title: 'Weighted Delay Baseline', tag: 'Baseline', icon: '⏱️', url: '/api/master-data/reports/baseline', file: 'Weighted_Delay_Baseline.xlsx',
      desc: 'Each customer\'s baseline delay days. Fixed reference of 16/10/2026' },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      <div>
        <h2 className="text-[15px] font-semibold tracking-tight text-gray-900">Reports</h2>
        <p className="mt-0.5 text-[12px] text-gray-500">{data ? `Outstanding figures as on ${dmy(data.as_on)}, the latest upload.` : 'Excel reports.'}</p>
      </div>
      {error && <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-[12.5px] text-amber-800">{error}</div>}
      {/* Cards stretched to the bottom of the page. */}
      <div className="grid flex-1 auto-rows-fr grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {cards.map((c, i) => (
          <div key={c.key} className={`flex min-h-[190px] flex-col gap-3 rounded-xl border border-l-4 border-[#e0ddd4] bg-white p-5 transition-shadow hover:shadow-md ${LOOKS[i % LOOKS.length][0]}`}>
            <div className="flex items-start justify-between">
              <span className="text-[26px] leading-none" aria-hidden="true">{c.icon}</span>
              <span className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.08em] ${LOOKS[i % LOOKS.length][1]}`}>{c.tag}</span>
            </div>
            <div className="flex-1">
              <h3 className="mb-1 text-[14px] font-semibold leading-snug text-gray-900">{c.title}</h3>
              <p className="text-[12px] leading-relaxed text-gray-500">{c.desc}</p>
            </div>
            {c.tabs && <div role="tablist" aria-label="Which invoices" className="grid grid-cols-3 gap-1 rounded-lg bg-[#f1f2f5] p-1">
              {TABS.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={bucket === key} onClick={() => setBucket(key)}
                className={`rounded-md py-1.5 text-[11px] font-semibold tracking-wide transition-colors ${bucket === key ? 'bg-white text-[#1b4f99] shadow-sm' : 'text-gray-500 hover:text-gray-800'}`}>{label}</button>)}
            </div>}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => download(c)} disabled={!!busy} aria-label={`Download ${c.title}`}
                className="flex min-w-[150px] flex-1 items-center justify-center gap-2 rounded-lg bg-[#18181b] px-3 py-2 text-[12px] font-medium text-white transition-colors hover:bg-[#2d2c28] disabled:opacity-60">
                <Icon name="download" className="h-3.5 w-3.5 text-green-400" />{busy === c.key ? 'Generating…' : 'Download Excel'}
              </button>
              {c.previous && <button type="button" onClick={() => download(c.previous)} disabled={!!busy} aria-label={`Download previous ${c.title}`}
                className="flex items-center justify-center gap-2 rounded-lg border border-[#d5d9e2] bg-white px-3 py-2 text-[12px] font-medium text-gray-700 transition-colors hover:bg-[#f6f7fa] disabled:opacity-60">
                <Icon name="download" className="h-3.5 w-3.5 text-gray-400" />{busy === c.previous.key ? 'Generating…' : c.previous.label}
              </button>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
