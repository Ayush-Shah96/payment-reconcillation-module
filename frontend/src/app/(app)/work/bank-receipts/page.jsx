'use client';
import React from 'react';
import SalesReceipts from '@/components/payments/SalesReceipts';
export default function BankReceiptsPage() {
  return <div className="work-center work-sales-inbox">
    <header className="work-center-hero"><div><div className="work-eyebrow">SALES WORKSPACE</div><h1>My payment inbox</h1><p>Review credits received from your customers and confirm which invoices they settle.</p></div><a className="work-back-link" href="/work">← My work queue</a></header>
    <div className="work-principle-note"><strong>One job: confirm the payment allocation.</strong><span>Check the customer, amount and UTR. Review the suggested invoice allocation, then mark the receipt Paid when it is correct. Accounts will see confirmed receipts.</span></div>
    <SalesReceipts />
  </div>;
}
