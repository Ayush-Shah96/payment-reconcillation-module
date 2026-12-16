import React from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import Providers from './Providers';
import { AppShell } from './components/layout/AppShell';
import { UsageTracker } from './components/UsageTracker';
import LoginPage from './app/login/page';
import DashboardPage from './app/(app)/dashboard/page';
import MonitoringPage from './app/(app)/monitoring/page';
import FollowUpPage from './app/(app)/follow-up/page';
import CustomersPage from './app/(app)/customers/page';
import InvoicesPage from './app/(app)/invoices/page';
import PaymentsPage from './app/(app)/payments/page';
import CreditLimitPage from './app/(app)/credit-limit/page';
import UploadPage from './app/(app)/upload/page';
import AutomationPage from './app/(app)/automation/page';
import ForecastPage from './app/(app)/forecast/page';
import ReconciliationPage from './app/(app)/reconciliation/page';
import DiscountingOptionPage from './app/(app)/discounting-option/page';
import ReportsPage from './app/(app)/reports/page';
import AnalyticsPage from './app/(app)/analytics/page';
import SettingsPage from './app/(app)/settings/page';
import CommitmentsPage from './app/(app)/commitments/page';
import RemindersPage from './app/(app)/reminders/page';
import SalesPage from './app/(app)/sales/page';
import { useSession } from './compat/auth';
import { PageErrorBoundary } from './components/PageErrorBoundary';
function Guard({ children }) { const { status } = useSession(); return status === 'loading' ? <div className="h-screen grid place-items-center text-sm text-gray-500">Loading…</div> : status === 'authenticated' ? children : <Navigate to="/login" replace />; }
// ONE shell for all signed-in pages. It stays mounted while the person moves between pages, so the sidebar, settings and access
// are loaded once instead of on every click.
function ShellLayout() { const { pathname } = useLocation(); return <Guard><AppShell><UsageTracker /><PageErrorBoundary key={pathname} page={pathname}><Outlet /></PageErrorBoundary></AppShell></Guard>; }
function ShellPage({ children }) { return <Guard><AppShell><UsageTracker /><PageErrorBoundary page={window.location.pathname}>{children}</PageErrorBoundary></AppShell></Guard>; }
export default function App() { return <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Providers><Routes>
<Route path="/login" element={<LoginPage/>}/><Route path="/" element={<Navigate to="/dashboard" replace/>}/>
<Route element={<ShellLayout/>}><Route path="/work/bank-receipts" element={<Navigate to="/payments" replace/>}/><Route path="/dashboard" element={<DashboardPage/>}/><Route path="/monitoring" element={<MonitoringPage/>}/><Route path="/follow-up" element={<FollowUpPage/>}/><Route path="/customers" element={<CustomersPage/>}/><Route path="/customers/:id" element={<CustomersPage/>}/><Route path="/invoices" element={<InvoicesPage/>}/><Route path="/payments" element={<PaymentsPage/>}/><Route path="/credit-limit" element={<CreditLimitPage/>}/><Route path="/upload" element={<UploadPage/>}/><Route path="/automation" element={<AutomationPage/>}/><Route path="/forecast" element={<ForecastPage/>}/><Route path="/reconciliation" element={<ReconciliationPage/>}/><Route path="/discounting-option" element={<DiscountingOptionPage/>}/><Route path="/reports" element={<ReportsPage/>}/><Route path="/analytics" element={<AnalyticsPage/>}/><Route path="/settings" element={<SettingsPage/>}/><Route path="/commitments" element={<CommitmentsPage/>}/><Route path="/reminders" element={<RemindersPage/>}/><Route path="/sales" element={<SalesPage/>}/></Route><Route path="*" element={<Navigate to="/dashboard" replace/>}/>
</Routes></Providers></BrowserRouter>; }
