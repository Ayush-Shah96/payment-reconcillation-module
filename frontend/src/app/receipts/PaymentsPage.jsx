'use client';
import SubTabs from '@/app/shared/SubTabs';
import { useTabAccess, NO_VIEW } from '@/lib/shared/useTabAccess';
import { useState } from 'react';
import { todayISO } from '@/lib/shared/utils';
import SalesReceipts from './SalesReceipts';
import KnockedOff from './KnockedOff';
import DiscountsReview from './DiscountsReview';
import PaymentCollection from './PaymentCollection';
import { useSession } from 'next-auth/react';
import { useEffectiveSession } from '@/lib/shared/effective-session';

/** Payments page: Invoices (the sales team picks invoices for each bank receipt and marks it paid) and Collected (the
 *  bank receipts the sales team has knocked off). Who can open the page at all is decided by the administrator (Settings -> tab access). */
const BASE_VIEWS = [['invoices', 'Invoices'], ['collected', 'Collected']];
const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'SUPERADMIN'];

export default function PaymentsPage() {
    const [view, setView] = useState('invoices');
    const [discountDate, setDiscountDate] = useState(todayISO());
    const [discountRefresh, setDiscountRefresh] = useState(0);
    const { data: session } = useSession();
    const { effectiveUser, isImpersonating } = useEffectiveSession();
    const me = (isImpersonating ? effectiveUser : session?.user) || {};
    const { ready, allowed } = useTabAccess();
    const roleViews = ADMIN_ROLES.includes(String(me.role || '').toUpperCase()) ? [...BASE_VIEWS, ['discounts', 'Discounts'], ['collection', 'Receipt Collection']] : BASE_VIEWS;
    const views = roleViews.filter(([key]) => allowed(`payments.${key}`));
    const shown = views.some(([key]) => key === view) ? view : views[0]?.[0];
    if (!ready) return <div className="enterprise-state">Loading…</div>;
    if (!shown) return <div className="enterprise-state">{NO_VIEW}</div>;
    return (<div className="flex flex-col h-full overflow-hidden bg-[#f4f3ef]">
      <SubTabs label="Receipts view" tabs={views} active={shown} onChange={setView} />
      {shown === 'discounts' && <div className="mx-4 mt-3 flex items-center gap-2 md:mx-5"><label className="text-xs text-slate-500" htmlFor="discount-review-date">Date</label><input id="discount-review-date" type="date" value={discountDate} onChange={e=>setDiscountDate(e.target.value)} className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"/><button type="button" onClick={()=>setDiscountRefresh(v=>v+1)} className="rounded-md border bg-white px-3 py-1.5 text-xs">Refresh</button></div>}
      {shown === 'collection' ? <div className="flex-1 min-h-0 overflow-auto px-4 md:px-5 py-3"><PaymentCollection /></div>
        : <div className="flex-1 min-h-0 overflow-auto px-4 md:px-5 py-3 [--dash-stick:-12px]">
            {shown === 'invoices' ? <SalesReceipts /> : shown === 'discounts' ? <DiscountsReview day={discountDate} setDay={setDiscountDate} onRefresh={()=>setDiscountRefresh(v=>v+1)} key={`${discountDate}-${discountRefresh}`} /> : <div className="flex flex-col gap-[11px]"><KnockedOff /></div>}
          </div>}
    </div>);
}
