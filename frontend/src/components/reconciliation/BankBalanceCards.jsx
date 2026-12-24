'use client';
import { useState } from 'react';
import { dateLabel, inr } from '@/components/reconciliation/format';

export const BANKS = ['YES BANK', 'KOTAK', 'RBL', 'ICICI', 'HSBC'];
const TINTS = ['bg-blue-700', 'bg-green-700', 'bg-red-700'];   // blue, green, red, in turn

/** Opening / closing balance of the five banks. Shared by the Bank Statement page and Daily Analysis; click a card to switch. */
export default function BankBalanceCards({ closing = [] }) {
  const [showOpening, setShowOpening] = useState({});
  return <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2" aria-label="Opening and closing balances for five banks">
    {BANKS.map((bank, index) => {
      const item = closing.find(c => String(c.bank || '').toUpperCase() === bank || (bank === 'YES BANK' && String(c.bank || '').toUpperCase() === 'YES'));
      const opening = !!showOpening[bank];
      const amount = item ? (opening ? item.opening : item.balance) : null;
      return <button key={bank} type="button" onClick={() => setShowOpening(v => ({ ...v, [bank]: !v[bank] }))}
        aria-pressed={opening} title="Click to switch between closing and opening balance"
        className={`min-h-[82px] rounded-xl px-3 py-2.5 text-left text-white shadow-sm transition hover:brightness-110 ${TINTS[index % TINTS.length]} ${opening ? 'ring-2 ring-offset-1 ring-slate-500' : ''}`}>
        <span className="block text-[10px] font-extrabold uppercase tracking-wider">{bank}</span>
        <span className="mt-1 block text-[9px] font-semibold text-white/80">{opening ? 'Opening balance' : 'Closing balance'}</span>
        <strong className="mt-0.5 block text-[17px] tabular-nums">{amount == null ? '—' : inr(amount)}</strong>
        <span className="mt-1 block text-[9px] text-white/80">
          {opening ? (item?.openingDate ? dateLabel(item.openingDate) : 'No data') : (item?.closingDate ? dateLabel(item.closingDate) : 'No data')} · click to switch
        </span>
      </button>;
    })}
  </div>;
}
