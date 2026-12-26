import React from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import Providers from './Providers';
import { AppShell } from '@/app/shared/AppShell';
import { UsageTracker } from '@/app/shared/UsageTracker';
import LoginPage from '@/app/login/LoginPage';
import DashboardPage from '@/app/collections/DashboardPage';
import MonitoringPage from '@/app/collections/MonitoringPage';
import FollowUpPage from '@/app/collections/FollowUpPage';
import CustomersPage from '@/app/collections/CustomersPage';
import InvoicesPage from '@/app/collections/InvoicesPage';
import PaymentsPage from '@/app/receipts/PaymentsPage';
import CreditLimitPage from '@/app/credit-limits/CreditLimitPage';
import UploadPage from '@/app/master-data/MasterDataPage';
import AutomationPage from '@/app/settings/AutomationPage';
import ForecastPage from '@/app/forecast/ForecastPage';
import ReconciliationPage from '@/app/reconciliation/ReconciliationPage';
import DiscountingOptionPage from '@/app/discounting/DiscountingOptionPage';
import ReportsPage from '@/app/forecast/ReportsPage';
import AnalyticsPage from '@/app/forecast/AnalyticsPage';
import SettingsPage from '@/app/settings/SettingsPage';
import CommitmentsPage from '@/app/collections/CommitmentsPage';
import RemindersPage from '@/app/collections/RemindersPage';
import SalesPage from '@/app/offers/OffersPage';
import { useSession } from '@/lib/shared/auth';
import { PageErrorBoundary } from '@/app/shared/PageErrorBoundary';
function Guard({ children }) { const { status } = useSession(); return status === 'loading' ? <div className="h-screen grid place-items-center text-sm text-gray-500">Loading…</div> : status === 'authenticated' ? children : <Navigate to="/login" replace />; }
// ONE shell for all signed-in pages. It stays mounted while the person moves between pages, so the sidebar, settings and access
// are loaded once instead of on every click.
function ShellLayout() { const { pathname } = useLocation(); return <Guard><AppShell><UsageTracker /><PageErrorBoundary key={pathname} page={pathname}><Outlet /></PageErrorBoundary></AppShell></Guard>; }
function ShellPage({ children }) { return <Guard><AppShell><UsageTracker /><PageErrorBoundary page={window.location.pathname}>{children}</PageErrorBoundary></AppShell></Guard>; }
export default function App() { return <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Providers><Routes>
<Route path="/login" element={<LoginPage/>}/><Route path="/" element={<Navigate to="/dashboard" replace/>}/>
<Route element={<ShellLayout/>}><Route path="/work/bank-receipts" element={<Navigate to="/payments" replace/>}/><Route path="/dashboard" element={<DashboardPage/>}/><Route path="/monitoring" element={<MonitoringPage/>}/><Route path="/follow-up" element={<FollowUpPage/>}/><Route path="/customers" element={<CustomersPage/>}/><Route path="/customers/:id" element={<CustomersPage/>}/><Route path="/invoices" element={<InvoicesPage/>}/><Route path="/payments" element={<PaymentsPage/>}/><Route path="/credit-limit" element={<CreditLimitPage/>}/><Route path="/upload" element={<UploadPage/>}/><Route path="/automation" element={<AutomationPage/>}/><Route path="/forecast" element={<ForecastPage/>}/><Route path="/reconciliation" element={<ReconciliationPage/>}/><Route path="/discounting-option" element={<DiscountingOptionPage/>}/><Route path="/reports" element={<ReportsPage/>}/><Route path="/analytics" element={<AnalyticsPage/>}/><Route path="/settings" element={<SettingsPage/>}/><Route path="/commitments" element={<CommitmentsPage/>}/><Route path="/reminders" element={<RemindersPage/>}/><Route path="/sales" element={<SalesPage/>}/></Route><Route path="*" element={<Navigate to="/dashboard" replace/>}/>
</Routes></Providers></BrowserRouter>; }
