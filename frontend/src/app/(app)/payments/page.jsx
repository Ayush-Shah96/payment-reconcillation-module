'use client';
import { useState } from 'react';
import SalesReceipts from '@/components/payments/SalesReceipts';
import CollectedView from '@/components/reconciliation/CollectedView';
import PaymentsLedger from '@/components/payments/PaymentsLedger';

/** Payments page: Invoices (the sales team picks invoices for each bank receipt and marks it paid), Collected (from
 *  outstanding uploads) and the payment ledger. Who can open the page at all is decided by the administrator (Settings -> tab access). */
const VIEWS = [['invoices', 'Invoices'], ['collected', 'Collected'], ['ledger', 'Payment Ledger']];

export default function PaymentsPage() {
    const [view, setView] = useState('invoices');
    return (<div className="flex flex-col h-full overflow-hidden bg-[#f4f3ef]">
      <div className="recon-view-tabs mx-4 md:mx-5 mt-3" role="tablist" aria-label="Payments view">
        {VIEWS.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={view === key} className={view === key ? 'is-active' : ''} onClick={() => setView(key)}>{label}</button>)}
      </div>
      {view === 'ledger' ? <div className="flex-1 min-h-0 flex flex-col"><PaymentsLedger /></div>
        : <div className="flex-1 min-h-0 overflow-auto px-4 md:px-5 py-3">
            {view === 'invoices' ? <SalesReceipts /> : <div className="flex flex-col gap-[11px]"><CollectedView endpoint="/api/reconciliation/sales/collections" /></div>}
          </div>}
    </div>);
}
