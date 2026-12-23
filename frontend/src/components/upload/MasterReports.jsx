'use client';
import { useEffect, useState } from 'react';
import { Icon } from './ui';

const LOOKS = [
  ['border-l-red-500', 'bg-red-50 text-red-700 border-red-100'],
  ['border-l-blue-500', 'bg-blue-50 text-blue-700 border-blue-100'],
  ['border-l-amber-500', 'bg-amber-50 text-amber-700 border-amber-100'],
  ['border-l-purple-500', 'bg-purple-50 text-purple-700 border-purple-100'],
];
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
      a.download = card.file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  }

  const cards = [
    { key: 'os', title: 'All Salesmen OS Report', tag: 'Overdue', icon: '📑', url: '/api/master-data/reports/download?report=os', file: 'ALL_OS.xlsx',
      desc: data ? `One sheet for each of ${data.all.salesmen} salesmen and Exposure · overdue ${crore(data.all.overdue)}` : 'One sheet per salesman and Exposure' },
    { key: 'exposure', title: 'Exposure', tag: 'AR', icon: '📋', url: '/api/master-data/reports/download?report=exposure', file: 'EXPOSURE.xlsx',
      desc: data ? `Due, not due and total for ${data.exposure.customers} customers · ${crore(data.exposure.total)}` : 'Due, not due and total for every customer' },
    { key: 'master', title: 'Customer Master', tag: 'Master', icon: '🗂️', url: '/api/master-data/customer-master/download', file: `Customer_Master_${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}.xlsx`,
      desc: 'Every customer with payment terms, salesman, reviewer, average days and status' },
    { key: 'baseline', title: 'Weighted Delay Baseline', tag: 'Baseline', icon: '⏱️', url: '/api/master-data/reports/baseline', file: 'Weighted_Delay_Baseline.xlsx',
      desc: 'Each customer\'s baseline delay days. Fixed reference of 16/10/2026' },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
      <div>
        <h2 className="text-[15px] font-semibold tracking-tight text-gray-900">Reports</h2>
        <p className="mt-0.5 text-[12px] text-gray-500">{data ? `Outstanding figures as on ${data.as_on.split('-').reverse().join('/')}, the latest upload.` : 'Excel reports.'}</p>
      </div>
      {error && <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-[12.5px] text-amber-800">{error}</div>}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {cards.map((c, i) => (
          <div key={c.key} className={`flex flex-col gap-3 rounded-xl border border-l-4 border-[#e0ddd4] bg-white p-4 transition-shadow hover:shadow-md ${LOOKS[i % LOOKS.length][0]}`}>
            <div className="flex items-start justify-between">
              <span className="text-[20px] leading-none" aria-hidden="true">{c.icon}</span>
              <span className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.08em] ${LOOKS[i % LOOKS.length][1]}`}>{c.tag}</span>
            </div>
            <div className="flex-1">
              <h3 className="mb-1 text-[13px] font-semibold leading-snug text-gray-900">{c.title}</h3>
              <p className="text-[11.5px] leading-relaxed text-gray-500">{c.desc}</p>
            </div>
            <button type="button" onClick={() => download(c)} disabled={!!busy} aria-label={`Download ${c.title}`}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#18181b] px-3 py-2 text-[12px] font-medium text-white transition-colors hover:bg-[#2d2c28] disabled:opacity-60">
              <Icon name="download" className="h-3.5 w-3.5 text-green-400" />{busy === c.key ? 'Generating…' : 'Download Excel'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}