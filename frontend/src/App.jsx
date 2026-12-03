import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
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
import { useSession } from './compat/auth';
import { PageErrorBoundary } from './components/PageErrorBoundary';
function Guard({ children }) { const { status } = useSession(); return status === 'loading' ? <div className="h-screen grid place-items-center text-sm text-gray-500">Loading…</div> : status === 'authenticated' ? children : <Navigate to="/login" replace />; }
function ShellPage({ children }) { return <Guard><AppShell><UsageTracker /><PageErrorBoundary page={window.location.pathname}>{children}</PageErrorBoundary></AppShell></Guard>; }
export default function App() { return <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Providers><Routes>
<Route path="/login" element={<LoginPage/>}/><Route path="/" element={<Navigate to="/dashboard" replace/>}/>
<Route path="/dashboard" element={<ShellPage><DashboardPage/></ShellPage>}/><Route path="/monitoring" element={<ShellPage><MonitoringPage/></ShellPage>}/><Route path="/follow-up" element={<ShellPage><FollowUpPage/></ShellPage>}/><Route path="/customers" element={<ShellPage><CustomersPage/></ShellPage>}/><Route path="/invoices" element={<ShellPage><InvoicesPage/></ShellPage>}/><Route path="/payments" element={<ShellPage><PaymentsPage/></ShellPage>}/><Route path="/credit-limit" element={<ShellPage><CreditLimitPage/></ShellPage>}/><Route path="/upload" element={<ShellPage><UploadPage/></ShellPage>}/><Route path="/automation" element={<ShellPage><AutomationPage/></ShellPage>}/><Route path="/forecast" element={<ShellPage><ForecastPage/></ShellPage>}/><Route path="/reconciliation" element={<ShellPage><ReconciliationPage/></ShellPage>}/><Route path="/discounting-option" element={<ShellPage><DiscountingOptionPage/></ShellPage>}/><Route path="/reports" element={<ShellPage><ReportsPage/></ShellPage>}/><Route path="/analytics" element={<ShellPage><AnalyticsPage/></ShellPage>}/><Route path="/settings" element={<ShellPage><SettingsPage/></ShellPage>}/><Route path="/commitments" element={<ShellPage><CommitmentsPage/></ShellPage>}/><Route path="/reminders" element={<ShellPage><RemindersPage/></ShellPage>}/><Route path="*" element={<Navigate to="/dashboard" replace/>}/>
</Routes></Providers></BrowserRouter>; }
