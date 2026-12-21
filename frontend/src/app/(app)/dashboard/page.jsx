'use client';
import { Fragment, useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useSession } from 'next-auth/react';
import { useDebounce } from '@/lib/useDebounce';
import { formatCurrency, agingBadgeColor, formatDate, getCustomerEmails, getCustomerCcEmails, todayISO } from '@/lib/utils';
import { EmailModal } from '@/components/dashboard/EmailModal';
import { WhatsAppModal } from '@/components/dashboard/WhatsAppModal';
import { CommitmentModal } from '@/components/dashboard/CommitmentModal';
import { CustomerDetailModal } from '@/components/dashboard/CustomerDetailModal';
import { NoteModal } from '@/components/dashboard/NoteModal';
import { exportToExcel, exportCustomerReport } from '@/lib/excel';
import { useToast } from '@/lib/toast';
import { confirmMarkPaid } from '@/lib/confirmMarkPaid';

// Keep the last dashboard payload in memory across route/tab unmounts. This avoids
// re-downloading thousands of rows when users leave Dashboard and return.
const DASHBOARD_CACHE_TTL_MS = 5 * 60 * 1000;
const dashboardPayloadCache = new Map();
// React StrictMode can start the same effect twice in development. Share the
// in-flight GET (including its parsed JSON) so duplicate mounts do not download
// and parse thousands of rows more than once.
const dashboardInFlightRequests = new Map();
function fetchDashboardRequest(url) {
    if (dashboardInFlightRequests.has(url)) return dashboardInFlightRequests.get(url);
    const request = fetch(url, { signal: AbortSignal.timeout(30000) }).then((response) => {
        let jsonPromise;
        const json = () => {
            if (!jsonPromise) jsonPromise = response.clone().json();
            return jsonPromise;
        };
        return { ok: response.ok, status: response.status, json, clone: () => ({ json }) };
    }).finally(() => {
        dashboardInFlightRequests.delete(url);
    });
    dashboardInFlightRequests.set(url, request);
    return request;
}
// A save anywhere (this page or another) makes saved payloads and half-finished reads out of date. Registered once for the
// whole app, because the save often happens while the dashboard is not on screen.
if (typeof window !== 'undefined') window.addEventListener('collections-api-cache-cleared', () => {
    dashboardPayloadCache.clear();
    dashboardInFlightRequests.clear();
});
function getSavedFilters() {
    try {
        const raw = localStorage.getItem('dash_filters');
        return raw ? JSON.parse(raw) : {};
    }
    catch {
        return {};
    }
}
function getSavedStarredCustomers() {
    try {
        const value = JSON.parse(localStorage.getItem('dash_starred_customer_ids') || '[]');
        return new Set(Array.isArray(value) ? value.map(String) : []);
    }
    catch {
        return new Set();
    }
}
export default function DashboardPage() {
    const saved = typeof window !== 'undefined' ? getSavedFilters() : {};
    const [stats, setStats] = useState(null);
    const [customers, setCustomers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [invoiceDataLoaded, setInvoiceDataLoaded] = useState(false);
    const [invoiceDataLoading, setInvoiceDataLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const hasLoadedRef = useRef(false);
    const loadSeqRef = useRef(0);            // only the newest load may update the screen
    const detailShownRef = useRef(false);    // invoice rows are already on screen
    const [search, setSearch] = useState(saved.search || '');
    const debouncedSearch = useDebounce(search, 400);
    const [aging, setAging] = useState(saved.aging || '');
    const [statusFilter, setStatusFilter] = useState(saved.statusFilter || '');
    const [expandedIds, setExpandedIds] = useState(new Set());
    const [sortKey, setSortKey] = useState(saved.sortKey || 'days');
    const [sortDir, setSortDir] = useState(saved.sortDir || 'desc');
    const [view, setView] = useState(saved.view || 'customer');
    const [showFilters, setShowFilters] = useState(false);
    const [amtMin, setAmtMin] = useState(saved.amtMin || '');
    const [amtMax, setAmtMax] = useState(saved.amtMax || '');
    const [dueTill, setDueTill] = useState(saved.dueTill || '');
    const [invSortKey, setInvSortKey] = useState('daysOverdue');
    const [invSortDir, setInvSortDir] = useState('desc');
    const [showSnoozed, setShowSnoozed] = useState(saved.showSnoozed === 'true');
    const [appliedAging, setAppliedAging] = useState(saved.aging || '');
    const [appliedStatusFilter, setAppliedStatusFilter] = useState(saved.statusFilter || '');
    const [appliedAmtMin, setAppliedAmtMin] = useState(saved.amtMin || '');
    const [appliedAmtMax, setAppliedAmtMax] = useState(saved.amtMax || '');
    const [appliedDueTill, setAppliedDueTill] = useState(saved.dueTill || '');
    const [appliedShowSnoozed, setAppliedShowSnoozed] = useState(saved.showSnoozed === 'true');
    // New comprehensive filters
    const [odMin, setOdMin] = useState(saved.odMin || '');
    const [odMax, setOdMax] = useState(saved.odMax || '');
    const [invDateFrom, setInvDateFrom] = useState(saved.invDateFrom || '');
    const [invDateTo, setInvDateTo] = useState(saved.invDateTo || '');
    const [dueDateFrom, setDueDateFrom] = useState(saved.dueDateFrom || '');
    const [invAmtMin, setInvAmtMin] = useState(saved.invAmtMin || '');
    const [invAmtMax, setInvAmtMax] = useState(saved.invAmtMax || '');
    const [invNum, setInvNum] = useState(saved.invNum || '');
    const [payStatus, setPayStatus] = useState(saved.payStatus || 'all');
    const [customerEmail, setCustomerEmail] = useState(saved.customerEmail || '');
    const [customerPhone, setCustomerPhone] = useState(saved.customerPhone || '');
    const [salesmanIds, setSalesmanIds] = useState(Array.isArray(saved.salesmanIds) ? saved.salesmanIds : (saved.salesmanId ? [saved.salesmanId] : []));
    const [srepId, setSrepId] = useState(saved.srepId || '');
    const [appliedOdMin, setAppliedOdMin] = useState(saved.odMin || '');
    const [appliedOdMax, setAppliedOdMax] = useState(saved.odMax || '');
    const [appliedInvDateFrom, setAppliedInvDateFrom] = useState(saved.invDateFrom || '');
    const [appliedInvDateTo, setAppliedInvDateTo] = useState(saved.invDateTo || '');
    const [appliedDueDateFrom, setAppliedDueDateFrom] = useState(saved.dueDateFrom || '');
    const [appliedInvAmtMin, setAppliedInvAmtMin] = useState(saved.invAmtMin || '');
    const [appliedInvAmtMax, setAppliedInvAmtMax] = useState(saved.invAmtMax || '');
    const [appliedInvNum, setAppliedInvNum] = useState(saved.invNum || '');
    const [appliedPayStatus, setAppliedPayStatus] = useState(saved.payStatus || 'all');
    const [appliedCustomerEmail, setAppliedCustomerEmail] = useState(saved.customerEmail || '');
    const [appliedCustomerPhone, setAppliedCustomerPhone] = useState(saved.customerPhone || '');
    const [appliedSalesmanIds, setAppliedSalesmanIds] = useState(Array.isArray(saved.salesmanIds) ? saved.salesmanIds : (saved.salesmanId ? [saved.salesmanId] : []));
    const [appliedSrepId, setAppliedSrepId] = useState(saved.srepId || '');
    function clearAdvanced() {
        setAmtMin('');
        setAmtMax('');
        setDueTill('');
        setShowSnoozed(false);
        setOdMin('');
        setOdMax('');
        setInvDateFrom('');
        setInvDateTo('');
        setDueDateFrom('');
        setInvAmtMin('');
        setInvAmtMax('');
        setInvNum('');
        setPayStatus('all');
        setCustomerEmail('');
        setCustomerPhone('');
        setSalesmanIds([]);
        setSrepId('');
        setAppliedAmtMin('');
        setAppliedAmtMax('');
        setAppliedDueTill('');
        setAppliedShowSnoozed(false);
        setAppliedOdMin('');
        setAppliedOdMax('');
        setAppliedInvDateFrom('');
        setAppliedInvDateTo('');
        setAppliedDueDateFrom('');
        setAppliedInvAmtMin('');
        setAppliedInvAmtMax('');
        setAppliedInvNum('');
        setAppliedPayStatus('all');
        setAppliedCustomerEmail('');
        setAppliedCustomerPhone('');
        setAppliedSalesmanIds([]);
        setAppliedSrepId('');
    }
    function clearAllFilters() {
        setAging('');
        setStatusFilter('');
        clearAdvanced();
        setSearch('');
        setShowStarredOnly(false);
        setAppliedAging('');
        setAppliedStatusFilter('');
    }
    function applyFilters() {
        setAppliedAging(aging);
        setAppliedStatusFilter(statusFilter);
        setAppliedAmtMin(amtMin);
        setAppliedAmtMax(amtMax);
        setAppliedDueTill(dueTill);
        setAppliedShowSnoozed(showSnoozed);
        setAppliedOdMin(odMin);
        setAppliedOdMax(odMax);
        setAppliedInvDateFrom(invDateFrom);
        setAppliedInvDateTo(invDateTo);
        setAppliedDueDateFrom(dueDateFrom);
        setAppliedInvAmtMin(invAmtMin);
        setAppliedInvAmtMax(invAmtMax);
        setAppliedInvNum(invNum);
        setAppliedPayStatus(payStatus);
        setAppliedCustomerEmail(customerEmail);
        setAppliedCustomerPhone(customerPhone);
        setAppliedSalesmanIds(salesmanIds);
        setAppliedSrepId(srepId);
    }
    function revertFilters() {
        setAging(appliedAging);
        setStatusFilter(appliedStatusFilter);
        setAmtMin(appliedAmtMin);
        setAmtMax(appliedAmtMax);
        setDueTill(appliedDueTill);
        setShowSnoozed(appliedShowSnoozed);
        setOdMin(appliedOdMin);
        setOdMax(appliedOdMax);
        setInvDateFrom(appliedInvDateFrom);
        setInvDateTo(appliedInvDateTo);
        setDueDateFrom(appliedDueDateFrom);
        setInvAmtMin(appliedInvAmtMin);
        setInvAmtMax(appliedInvAmtMax);
        setInvNum(appliedInvNum);
        setPayStatus(appliedPayStatus);
        setCustomerEmail(appliedCustomerEmail);
        setCustomerPhone(appliedCustomerPhone);
        setSalesmanIds(appliedSalesmanIds);
        setSrepId(appliedSrepId);
    }
    const isFilterDirty = aging !== appliedAging || statusFilter !== appliedStatusFilter || amtMin !== appliedAmtMin || amtMax !== appliedAmtMax || dueTill !== appliedDueTill || showSnoozed !== appliedShowSnoozed || odMin !== appliedOdMin || odMax !== appliedOdMax || invDateFrom !== appliedInvDateFrom || invDateTo !== appliedInvDateTo || dueDateFrom !== appliedDueDateFrom || invAmtMin !== appliedInvAmtMin || invAmtMax !== appliedInvAmtMax || invNum !== appliedInvNum || payStatus !== appliedPayStatus || customerEmail !== appliedCustomerEmail || customerPhone !== appliedCustomerPhone || JSON.stringify(salesmanIds) !== JSON.stringify(appliedSalesmanIds) || srepId !== appliedSrepId;
    const [staffList, setStaffList] = useState([]);
    const [salesmanOptions, setSalesmanOptions] = useState([]);
    const { data: sessionData } = useSession();
    const userRole = sessionData?.user?.role;
    const [emailModal, setEmailModal] = useState(null);
    const [whatsAppModal, setWhatsAppModal] = useState(null);
    const [commitmentModal, setCommitmentModal] = useState(null);
    const [detailModal, setDetailModal] = useState(null);
    const [noteModal, setNoteModal] = useState(null);
    const [snoozeMenu, setSnoozeMenu] = useState(null);
    const [snoozeCustomDate, setSnoozeCustomDate] = useState('');
    const snoozeRef = useRef(null);
    const [selectedIds, setSelectedIds] = useState(new Set());
    const [starredCustomerIds, setStarredCustomerIds] = useState(() => typeof window !== 'undefined' ? getSavedStarredCustomers() : new Set());
    const [showStarredOnly, setShowStarredOnly] = useState(false);
    const searchRef = useRef(null);
    const { toast, toastWithUndo } = useToast();
    // Keep customer priorities on this browser so they survive refreshes without requiring a backend change.
    useEffect(() => {
        try {
            localStorage.setItem('dash_starred_customer_ids', JSON.stringify([...starredCustomerIds]));
        }
        catch { }
    }, [starredCustomerIds]);
    // Persist filters to localStorage
    useEffect(() => {
        try {
            localStorage.setItem('dash_filters', JSON.stringify({ search, aging: appliedAging, statusFilter: appliedStatusFilter, sortKey, sortDir, view, amtMin: appliedAmtMin, amtMax: appliedAmtMax, dueTill: appliedDueTill, showSnoozed: appliedShowSnoozed ? 'true' : '', odMin: appliedOdMin, odMax: appliedOdMax, invDateFrom: appliedInvDateFrom, invDateTo: appliedInvDateTo, dueDateFrom: appliedDueDateFrom, invAmtMin: appliedInvAmtMin, invAmtMax: appliedInvAmtMax, invNum: appliedInvNum, payStatus: appliedPayStatus, customerEmail: appliedCustomerEmail, customerPhone: appliedCustomerPhone, salesmanIds: appliedSalesmanIds, srepId: appliedSrepId }));
        }
        catch { }
    }, [search, appliedAging, appliedStatusFilter, sortKey, sortDir, view, appliedAmtMin, appliedAmtMax, appliedDueTill, appliedShowSnoozed, appliedOdMin, appliedOdMax, appliedInvDateFrom, appliedInvDateTo, appliedDueDateFrom, appliedInvAmtMin, appliedInvAmtMax, appliedInvNum, appliedPayStatus, appliedCustomerEmail, appliedCustomerPhone, appliedSalesmanIds, appliedSrepId]);
    const loadData = useCallback(async () => {
        setLoadError('');
        const seq = ++loadSeqRef.current;
        const stale = () => seq !== loadSeqRef.current;
        const fetchTimed = fetchDashboardRequest;
        const params = new URLSearchParams();
        if (debouncedSearch)
            params.set('search', debouncedSearch);
        if (appliedAging)
            params.set('aging', appliedAging);
        if (appliedShowSnoozed || appliedStatusFilter === 'snoozed')
            params.set('snoozed', 'true');
        if (appliedStatusFilter === 'overdue')
            params.set('overdue', 'true');
        if (appliedStatusFilter === 'critical')
            params.set('critical', 'true');
        params.set('pageSize', '1000');
        const cacheKey = params.toString();
        const cachedPayload = dashboardPayloadCache.get(cacheKey);
        const hadCachedPayload = Boolean(cachedPayload);
        // A route remount is not a data mutation: show a recent payload instantly.
        // Calls made later by actions in this mounted page still refresh from server.
        if (!hasLoadedRef.current && cachedPayload && Date.now() - cachedPayload.savedAt <= 30 * 60 * 1000) {
            // Paint the last dashboard immediately, then refresh quietly in the background.
            // This avoids a blank/loading screen when users return to this tab.
            setStats(cachedPayload.stats);
            setCustomers(cachedPayload.customers);
            const cachedInvoicesReady = cachedPayload.invoiceDataLoaded === true;
            detailShownRef.current = cachedInvoicesReady;
            setInvoiceDataLoaded(cachedInvoicesReady);
            setInvoiceDataLoading(!cachedInvoicesReady);
            setLoading(false);
            setLoadError('');
            hasLoadedRef.current = true;
        } else if (!hasLoadedRef.current) {
            setLoading(true);
        }
        try {
            // Phase 1: fetch only the compact dashboard summary. Do not make the
            // first usable screen wait for the complete invoice ledger.
            const [statsRes, customersRes] = await Promise.all([
                fetchTimed('/api/stats'),
                fetchTimed(`/api/customers?${params}`),
            ]);
            const failed = [['/api/stats', statsRes], ['/api/customers', customersRes]].find(([, response]) => !response.ok);
            if (failed) throw new Error(`${failed[0]} returned HTTP ${failed[1].status}. Check the Python backend logs and database connection.`);

            let allCustomers = [];
            const firstPage = await customersRes.json();
            allCustomers = Array.isArray(firstPage.customers) ? firstPage.customers : [];
            const customerTotalPages = Math.max(1, Number(firstPage.totalPages) || 1);
            if (customerTotalPages > 1) {
                // Keep the customer summary request fan-out bounded.
                for (let page = 2; page <= customerTotalPages; page += 1) {
                    const pageParams = new URLSearchParams(params);
                    pageParams.set('page', String(page));
                    const response = await fetchTimed(`/api/customers?${pageParams}`);
                    if (!response.ok) throw new Error(`Customer page request returned HTTP ${response.status}`);
                    const pageData = await response.json();
                    if (Array.isArray(pageData.customers)) allCustomers.push(...pageData.customers);
                    if (page < customerTotalPages) await new Promise(resolve => setTimeout(resolve, 0));
                }
            }

            const summaryCustomers = allCustomers.map((customer) => ({
                ...customer,
                invoices: Array.isArray(customer.invoices) ? customer.invoices : [],
                staffLinks: Array.isArray(customer.staffLinks) ? customer.staffLinks : [],
                commitments: Array.isArray(customer.commitments) ? customer.commitments : [],
                totalOutstanding: Number(customer.totalOutstanding ?? customer.outstanding ?? 0),
                totalOverdue: Number(customer.totalOverdue ?? customer.overdue ?? 0),
                maxDaysOverdue: Number(customer.maxDaysOverdue ?? customer.daysOverdue ?? 0),
                invoiceCount: Number(customer.invoiceCount ?? customer.totalInvoices ?? 0),
            }));
            const nextStats = await statsRes.json();
            if (stale()) return;
            // The summary-first paint is for an empty screen only. A refresh keeps the rows already shown and swaps in the
            // new data once complete, so expanded customers and the invoice view never blank out after a save.
            if (!detailShownRef.current) {
                setCustomers(summaryCustomers);
                if (nextStats) setStats(nextStats);
                setInvoiceDataLoaded(false);
                setInvoiceDataLoading(true);
                setLoading(false); // The summary screen is interactive while invoice detail loads.
                hasLoadedRef.current = true;
                dashboardPayloadCache.set(cacheKey, { stats: nextStats, customers: summaryCustomers, invoiceDataLoaded: false, savedAt: Date.now() });
            }

            // Phase 2: load invoice detail in the background. Yield between pages
            // and processing batches so the browser can paint and handle input.
            try {
                const invoicesRes = await fetchTimed('/api/invoices?page=1&pageSize=5000&includePayments=false');
                if (!invoicesRes.ok) throw new Error(`/api/invoices returned HTTP ${invoicesRes.status}`);
                const firstInvoicePage = await invoicesRes.json();
                const allInvoices = Array.isArray(firstInvoicePage.invoices)
                    ? [...firstInvoicePage.invoices]
                    : Array.isArray(firstInvoicePage.data) ? [...firstInvoicePage.data] : [];
                const invoiceTotalPages = Math.max(1, Number(firstInvoicePage.totalPages) || 1);
                for (let page = 2; page <= invoiceTotalPages; page += 1) {
                    if (stale()) return;
                    const response = await fetchTimed(`/api/invoices?page=${page}&pageSize=5000&includePayments=false`);
                    if (!response.ok) throw new Error(`Invoice page ${page} returned HTTP ${response.status}`);
                    const pageData = await response.json();
                    const pageInvoices = Array.isArray(pageData.invoices) ? pageData.invoices : (Array.isArray(pageData.data) ? pageData.data : []);
                    allInvoices.push(...pageInvoices);
                    await new Promise(resolve => setTimeout(resolve, 0));
                }

                const invoicesByCustomer = new Map();
                for (let offset = 0; offset < allInvoices.length; offset += 1000) {
                    const batch = allInvoices.slice(offset, offset + 1000);
                    for (const invoice of batch) {
                        const customerId = invoice.customerId || invoice.customer?.id;
                        if (!customerId) continue;
                        const normalizedInvoice = {
                            ...invoice,
                            invoiceNumber: String(invoice.invoiceNumber ?? ''),
                            invoiceAmount: Number(invoice.invoiceAmount ?? 0),
                            outstandingAmount: Number(invoice.outstandingAmount ?? 0),
                            daysOverdue: Number(invoice.daysOverdue ?? 0),
                            isPaid: Boolean(invoice.isPaid),
                            extraFields: invoice.extraFields && typeof invoice.extraFields === 'object' ? invoice.extraFields : {},
                        };
                        if (!invoicesByCustomer.has(customerId)) invoicesByCustomer.set(customerId, []);
                        invoicesByCustomer.get(customerId).push(normalizedInvoice);
                    }
                    if (offset + 1000 < allInvoices.length) await new Promise(resolve => setTimeout(resolve, 0));
                }

                const customersWithInvoices = summaryCustomers.map((customer) => ({
                    ...customer,
                    invoices: customer.invoices.length ? customer.invoices : (invoicesByCustomer.get(customer.id) || []),
                    _invoiceDetailsLoaded: true,
                    invoiceCount: Number(customer.invoiceCount ?? customer.totalInvoices ?? (invoicesByCustomer.get(customer.id) || []).length),
                }));
                if (stale()) return;
                detailShownRef.current = true;
                hasLoadedRef.current = true;
                setStats(nextStats);
                setCustomers(customersWithInvoices);
                setInvoiceDataLoaded(true);
                dashboardPayloadCache.set(cacheKey, { stats: nextStats, customers: customersWithInvoices, invoiceDataLoaded: true, savedAt: Date.now() });
            } catch (invoiceError) {
                if (stale()) return;
                console.error('Dashboard invoice details load failed:', invoiceError);
                setLoadError(`Dashboard summary is ready, but invoice details could not be loaded: ${invoiceError?.message || 'Unknown error'}. Retry to load the full dashboard.`);
            } finally {
                if (!stale()) { setInvoiceDataLoading(false); setLoading(false); }
            }
        } catch (error) {
            if (stale()) return;
            hasLoadedRef.current = hadCachedPayload;
            setInvoiceDataLoading(false);
            console.error('Dashboard data load failed:', error);
            const message = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'The dashboard refresh timed out.' : (error?.message || 'Unable to refresh dashboard data.');
            setLoadError(hadCachedPayload ? `${message} Showing the last saved data.` : `${message} Check the backend and browser Network tab.`);
            if (!hadCachedPayload) setCustomers([]);
        } finally {
            if (!stale()) setLoading(false);
        }
    }, [debouncedSearch, appliedAging, appliedStatusFilter, appliedShowSnoozed, appliedDueTill, appliedAmtMin, appliedAmtMax]);
    // No longer defaulting dueTill — it was a hidden filter that caused stat card mismatches
    useEffect(() => {
        Promise.all([
            fetchDashboardRequest('/api/staff').then(r => r.ok ? r.json() : []),
            fetchDashboardRequest('/api/invoices/salesmen').then(r => r.ok ? r.json() : []),
        ]).then(([rawStaff, salesmen]) => {
            const staff = Array.isArray(rawStaff) ? rawStaff : [];
            setStaffList(staff);
            if (Array.isArray(salesmen))
                setSalesmanOptions(salesmen);
        }).catch(() => { });
    }, []);
    const SALES_ROLES = ['SALES_TEAM', 'SREP1', 'SREP2', 'SREP3'];
    const staffSreps = staffList.filter((s) => s.role && SALES_ROLES.includes(s.role));
    useEffect(() => { loadData(); }, [loadData]);
    useEffect(() => {
        function handler(e) {
            if (snoozeRef.current && !snoozeRef.current.contains(e.target))
                setSnoozeMenu(null);
        }
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, []);
    function toggleExpand(id) {
        setExpandedIds((prev) => {
            const next = new Set(prev);
            next.has(id) ? next.delete(id) : next.add(id);
            return next;
        });
    }
    function handleSort(key) {
        if (sortKey === key)
            setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        else {
            setSortKey(key);
            setSortDir('desc');
        }
    }
    function handleInvSort(key) {
        if (invSortKey === key)
            setInvSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        else {
            setInvSortKey(key);
            setInvSortDir('desc');
        }
    }
    function handleStatClick(type) {
        const isSame = type === 'overdue' ? statusFilter === 'overdue' : aging === type;
        if (isSame) {
            setStatusFilter('');
            setAging('');
        }
        else {
            setStatusFilter(type === 'overdue' ? 'overdue' : '');
            setAging(type === 'overdue' ? '' : type);
        }
    }
    function SortIcon({ col }) {
        if (sortKey !== col)
            return <span className="text-gray-300 ml-0.5 text-[9px]">↕</span>;
        return <span className="text-[#1b4f99] ml-0.5 font-bold text-[9px]">{sortDir === 'asc' ? '↑' : '↓'}</span>;
    }
    async function handleSnooze(customerId, days) {
        const until = new Date();
        until.setDate(until.getDate() + days);
        await fetch(`/api/customers/${customerId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isSnoozed: true, snoozedUntil: until.toISOString() }),
        });
        setSnoozeMenu(null);
        toastWithUndo('Customer snoozed', async () => {
            await fetch(`/api/customers/${customerId}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isSnoozed: false, snoozedUntil: null }),
            });
            loadData();
        });
        loadData();
    }
    async function handleMarkPaid(invoiceId, isPaid) {
        try {
            const response = await fetch('/api/invoices', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: invoiceId, isPaid }),
            });
            if (!response.ok) {
                const payload = await response.json().catch(() => ({}));
                throw new Error(payload.detail || payload.message || `Update failed (${response.status})`);
            }
            if (isPaid) toastWithUndo('Invoice marked as paid', () => handleMarkPaid(invoiceId, false));
            else toast('Invoice marked as unpaid', 'info');
            await loadData();
        } catch (error) {
            toast(error?.message || 'Could not update invoice. Please try again.', 'error');
        }
    }
    function handleExport() {
        if (!invoiceDataLoaded) {
            toast('Invoice details are still loading. Please try the export again in a moment.', 'info');
            return;
        }
        if (view === 'customer') {
            exportCustomerReport('Dashboard Export', filtered.map((c) => ({
                name: c.name, email1: c.email1, phone: c.phone,
                invoiceCount: c.invoiceCount, totalOutstanding: c.totalOutstanding,
                totalOverdue: c.totalOverdue, maxDaysOverdue: c.maxDaysOverdue,
                payPattern: c.payPattern,
                commitments: c.commitments,
            })), flatInvoices.map((i) => ({
                customerName: i.customerName, invoiceNumber: i.invoiceNumber,
                invoiceDate: i.invoiceDate ? new Date(i.invoiceDate) : null,
                dueDate: i.dueDate ? new Date(i.dueDate) : null,
                invoiceAmount: i.invoiceAmount, outstandingAmount: i.outstandingAmount,
                daysOverdue: i.daysOverdue,
            })), 'Dashboard_Customers');
        }
        else {
            exportToExcel(flatInvoices.map((inv) => ({
                'Customer': inv.customerName, 'Invoice No': inv.invoiceNumber,
                'Invoice Date': formatDate(inv.invoiceDate) || '',
                'Due Date': formatDate(inv.dueDate) || '',
                'Invoice Amount': inv.invoiceAmount, 'Outstanding': inv.outstandingAmount,
                'Days Overdue': inv.daysOverdue, 'Status': inv.daysOverdue >= 0 ? 'Overdue' : 'Not Due',
            })), 'Dashboard_Invoices', 'Invoices');
        }
    }
    const invMatchesFilter = useCallback((inv, ignoreBucket = false) => {
        // ── Aging buckets (from stat cards) ──
        if (aging && !ignoreBucket) {
            const matchAging = aging === 'not-due' ? inv.daysOverdue < 0 :
                aging === '1-30' ? inv.daysOverdue >= 1 && inv.daysOverdue <= 30 :
                    aging === '31-60' ? inv.daysOverdue >= 31 && inv.daysOverdue <= 60 :
                        aging === '61-90' ? inv.daysOverdue >= 61 && inv.daysOverdue <= 90 :
                            aging === '90+' ? inv.daysOverdue >= 91 : true;
            if (!matchAging)
                return false;
        }
        // ── Status quick filters ──
        if (!ignoreBucket && statusFilter === 'overdue' && inv.daysOverdue < 0)
            return false;
        if (!ignoreBucket && statusFilter === 'critical' && inv.daysOverdue < 90)
            return false;
        // ── Due date before ──
        if (dueTill) {
            const parts = dueTill.split('-').map(Number);
            const cutoff = new Date(parts[0], parts[1] - 1, parts[2], 23, 59, 59, 999);
            if (!(inv.dueDate && new Date(inv.dueDate).getTime() <= cutoff.getTime() && !inv.isPaid))
                return false;
        }
        // ── Days Overdue range (supports negatives) ──
        const odMinVal = odMin !== '' ? parseFloat(odMin) : null;
        const odMaxVal = odMax !== '' ? parseFloat(odMax) : null;
        if (odMinVal !== null && inv.daysOverdue < odMinVal)
            return false;
        if (odMaxVal !== null && inv.daysOverdue > odMaxVal)
            return false;
        // ── Invoice date range ──
        if (invDateFrom) {
            const from = new Date(invDateFrom + 'T00:00:00');
            if (!(inv.invoiceDate && new Date(inv.invoiceDate) >= from))
                return false;
        }
        if (invDateTo) {
            const to = new Date(invDateTo + 'T23:59:59.999');
            if (!(inv.invoiceDate && new Date(inv.invoiceDate) <= to))
                return false;
        }
        // ── Due date after ──
        if (dueDateFrom) {
            const from = new Date(dueDateFrom + 'T00:00:00');
            if (!(inv.dueDate && new Date(inv.dueDate) >= from))
                return false;
        }
        // ── Invoice amount range ──
        if (invAmtMin !== '') {
            const v = parseFloat(invAmtMin);
            if (inv.invoiceAmount < v)
                return false;
        }
        if (invAmtMax !== '') {
            const v = parseFloat(invAmtMax);
            if (inv.invoiceAmount > v)
                return false;
        }
        // ── Outstanding amount range (replaces old amtMin/amtMax at customer level) ──
        if (amtMin !== '') {
            const v = parseFloat(amtMin);
            if (inv.outstandingAmount < v)
                return false;
        }
        if (amtMax !== '') {
            const v = parseFloat(amtMax);
            if (inv.outstandingAmount > v)
                return false;
        }
        // ── Invoice number contains ──
        if (invNum && !inv.invoiceNumber.toLowerCase().includes(invNum.toLowerCase()))
            return false;
        // ── Customer email/phone ──
        if (customerEmail) {
            const email = (inv.customerEmail || '').toLowerCase();
            if (!email.includes(customerEmail.toLowerCase()))
                return false;
        }
        if (customerPhone) {
            const phone = (inv.customerPhone || '').toLowerCase();
            if (!phone.includes(customerPhone.toLowerCase()))
                return false;
        }
        // ── Salesman (multi-select: invoice extraFields OR customer-level sales staff link) ──
        if (salesmanIds.length > 0) {
            const wanted = new Set(salesmanIds.map(s => s.toLowerCase().trim()));
            const invSalesman = (inv.extraFields?.Salesman || '').toLowerCase().trim();
            if (!wanted.has(invSalesman)) {
                const SALES_ROLES = ['SALES_TEAM', 'SREP1', 'SREP2', 'SREP3'];
                const links = inv.staffLinks || [];
                const hasSalesStaff = links.some((l) => SALES_ROLES.includes(l.role) && l.staff?.name && wanted.has(l.staff.name.toLowerCase().trim()));
                if (!hasSalesStaff)
                    return false;
            }
        }
        // ── Payment status ──
        if (payStatus === 'paid' && !inv.isPaid)
            return false;
        if (payStatus === 'unpaid' && inv.isPaid)
            return false;
        return true;
    }, [aging, statusFilter, dueTill, odMin, odMax, invDateFrom, invDateTo, dueDateFrom, invAmtMin, invAmtMax, amtMin, amtMax, invNum, customerEmail, customerPhone, salesmanIds, payStatus]);
    // Filter + sort
    const filtered = useMemo(() => customers
        .filter((c) => {
        if (showStarredOnly && !starredCustomerIds.has(String(c.id)))
            return false;
        if (statusFilter === 'overdue' && c.totalOverdue === 0)
            return false;
        if (invoiceDataLoaded && statusFilter === 'critical' && !(c.invoices || []).some((i) => i.daysOverdue >= 90))
            return false;
        // Standard aging/status filters are already applied by /api/customers.
        // Invoice-level filters are applied once the background invoice detail is ready.
        const links = c.staffLinks || [];
        const customerInvMatches = !invoiceDataLoaded || (c.invoices || []).some((i) => invMatchesFilter({ ...i, customerEmail: c.email1, customerPhone: c.phone, staffLinks: links }));
        if (!customerInvMatches)
            return false;
        // SREP filter: check customer staffLinks
        if (srepId) {
            const SALES_ROLES = ['SALES_TEAM', 'SREP1', 'SREP2', 'SREP3'];
            const links = c.staffLinks || [];
            const hasSrep = links.some((l) => l.role && SALES_ROLES.includes(l.role) && l.staffId === srepId);
            if (!hasSrep)
                return false;
        }
        return true;
    })
        .sort((a, b) => {
        const priorityOrder = Number(starredCustomerIds.has(String(b.id))) - Number(starredCustomerIds.has(String(a.id)));
        if (priorityOrder !== 0)
            return priorityOrder;
        const m = sortDir === 'asc' ? 1 : -1;
        if (sortKey === 'name')
            return m * a.name.localeCompare(b.name);
        if (sortKey === 'days')
            return m * (a.maxDaysOverdue - b.maxDaysOverdue);
        if (sortKey === 'overdue')
            return m * (a.totalOverdue - b.totalOverdue);
        if (sortKey === 'outstanding')
            return m * (a.totalOutstanding - b.totalOutstanding);
        if (sortKey === 'invoices')
            return m * (a.invoiceCount - b.invoiceCount);
        if (sortKey === 'payPattern')
            return m * ((a.payPattern ?? 999) - (b.payPattern ?? 999));
        return 0;
    })
        .map((c) => {
        // Always recalculate maxDaysOverdue from invoices to preserve negative values
        const customerInvoices = Array.isArray(c.invoices) ? c.invoices : [];
        if (!invoiceDataLoaded) return { ...c, maxDaysOverdue: Number(c.maxDaysOverdue ?? c.daysOverdue ?? 0) };
        const computedMax = customerInvoices.reduce((m, i) => Math.max(m, Number(i.daysOverdue) || 0), -Infinity);
        const hasAnyFilter = aging !== '' || statusFilter === 'overdue' || statusFilter === 'critical' || dueTill !== '' || odMin !== '' || odMax !== '' || invDateFrom !== '' || invDateTo !== '' || dueDateFrom !== '' || invAmtMin !== '' || invAmtMax !== '' || amtMin !== '' || amtMax !== '' || invNum !== '' || payStatus !== 'all' || customerEmail !== '' || customerPhone !== '' || salesmanIds.length > 0 || srepId !== '';
        if (!hasAnyFilter)
            return { ...c, maxDaysOverdue: computedMax };
        const mapLinks = c.staffLinks || [];
        const matchingInvs = customerInvoices.filter((i) => invMatchesFilter({ ...i, customerEmail: c.email1, customerPhone: c.phone, staffLinks: mapLinks }));
        if (matchingInvs.length === customerInvoices.length)
            return { ...c, maxDaysOverdue: computedMax };
        const totalOutstanding = matchingInvs.reduce((s, i) => s + i.outstandingAmount, 0);
        const totalOverdue = matchingInvs.filter(i => i.daysOverdue >= 0).reduce((s, i) => s + i.outstandingAmount, 0);
        const maxDaysOverdue = matchingInvs.reduce((m, i) => Math.max(m, i.daysOverdue), -Infinity);
        return { ...c, invoices: matchingInvs, totalOutstanding, totalOverdue, maxDaysOverdue, invoiceCount: matchingInvs.length };
    }), [customers, invoiceDataLoaded, statusFilter, srepId, sortDir, sortKey, aging, dueTill, odMin, odMax, invDateFrom, invDateTo, dueDateFrom, invAmtMin, invAmtMax, amtMin, amtMax, invNum, payStatus, customerEmail, customerPhone, salesmanIds, invMatchesFilter, starredCustomerIds, showStarredOnly]);
    // Tables go back to page 1 when the filters or sort change, not when a save merely reloads the same view.
    const pageResetKey = JSON.stringify([search, statusFilter, srepId, sortKey, sortDir, aging, dueTill, odMin, odMax, invDateFrom, invDateTo, dueDateFrom, invAmtMin, invAmtMax, amtMin, amtMax, invNum, payStatus, customerEmail, customerPhone, salesmanIds, showStarredOnly, [...starredCustomerIds].sort()]);
    const selectedCustomers = useMemo(() => filtered.filter((c) => selectedIds.has(c.id)), [filtered, selectedIds]);
    function toggleSelect(id) {
        setSelectedIds((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
    }
    function toggleStarredCustomer(id) {
        const key = String(id);
        setStarredCustomerIds((previous) => {
            const next = new Set(previous);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }
    function toggleSelectAll() {
        setSelectedIds(selectedIds.size === filtered.length ? new Set() : new Set(filtered.map((c) => c.id)));
    }
    async function bulkSnooze(days) {
        const until = new Date();
        until.setDate(until.getDate() + days);
        await Promise.all([...selectedIds].map((id) => fetch(`/api/customers/${id}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isSnoozed: true, snoozedUntil: until.toISOString() }),
        })));
        setSelectedIds(new Set());
        loadData();
    }
    async function bulkEmail() {
        if (selectedCustomers.length > 0)
            setEmailModal({ customer: selectedCustomers[0] });
    }
    function bulkWhatsApp() {
        if (selectedCustomers.length > 0)
            setWhatsAppModal({ customer: selectedCustomers[0] });
    }
    function bulkExport() {
        exportToExcel(selectedCustomers.map((c) => ({
            'Customer': c.name, 'Email': getCustomerEmails(c).join(', '), 'CC Mails': getCustomerCcEmails(c).join(', '), 'Phone': c.phone || '',
            'Outstanding': c.totalOutstanding, 'Overdue': c.totalOverdue, 'Max Days': c.maxDaysOverdue,
            'Pay Pattern': c.payPattern ?? '', 'Invoices': c.invoiceCount,
        })), 'Selected_Customers', 'Customers');
    }
    function invSortCompare(a, b) {
        const dir = invSortDir === 'desc' ? -1 : 1;
        switch (invSortKey) {
            case 'customerName': return dir * a.customerName.localeCompare(b.customerName);
            case 'invoiceNumber': return dir * a.invoiceNumber.localeCompare(b.invoiceNumber);
            case 'invoiceDate': return dir * ((a.invoiceDate ? new Date(a.invoiceDate).getTime() : 0) - (b.invoiceDate ? new Date(b.invoiceDate).getTime() : 0));
            case 'dueDate': return dir * ((a.dueDate ? new Date(a.dueDate).getTime() : 0) - (b.dueDate ? new Date(b.dueDate).getTime() : 0));
            case 'invoiceAmount': return dir * (a.invoiceAmount - b.invoiceAmount);
            case 'outstandingAmount': return dir * (a.outstandingAmount - b.outstandingAmount);
            case 'daysOverdue': return dir * (a.daysOverdue - b.daysOverdue);
            case 'itemDescription': return dir * getInvoiceItemDescription(a).localeCompare(getInvoiceItemDescription(b));
            default: return 0;
        }
    }
    const flatInvoices = useMemo(() => filtered.flatMap((c) => (Array.isArray(c.invoices) ? c.invoices : [])
        .filter((i) => !i.isPaid)
        .map((i) => ({ ...i, customerName: c.name, customerId: c.id, customer: c }))).sort(invSortCompare), [filtered, invSortKey, invSortDir]);
    // KPI cards describe exactly the customers/invoices in the current scope (search, salesman, SREP, amount/date filters ...),
    // not the whole company. The aging / overdue quick-filters set by clicking a card itself are ignored here so the cards stay
    // comparable with each other while one of them is selected.
    const kpiScope = useMemo(() => {
        const hasSrep = !!srepId;
        const SALES_ROLES = ['SALES_TEAM', 'SREP1', 'SREP2', 'SREP3'];
        let outstanding = 0, overdue = 0, notDue = 0, countNotDue = 0, customersN = 0, overdueCustomers = 0;
        const bucket = { a: [0, 0], b: [0, 0], c: [0, 0], d: [0, 0] };
        for (const c of customers) {
            const links = c.staffLinks || [];
            if (hasSrep && !links.some((l) => l.role && SALES_ROLES.includes(l.role) && l.staffId === srepId)) continue;
            let any = false, anyOverdue = false;
            for (const i of (c.invoices || [])) {
                if (i.isPaid) continue;
                if (!invMatchesFilter({ ...i, customerEmail: c.email1, customerPhone: c.phone, staffLinks: links }, true)) continue;
                const amt = Number(i.outstandingAmount) || 0, d = Number(i.daysOverdue) || 0;
                any = true; outstanding += amt;
                if (d >= 0) { overdue += amt; anyOverdue = true; } else { notDue += amt; countNotDue += 1; }
                const k = d >= 91 ? 'd' : d >= 61 ? 'c' : d >= 31 ? 'b' : d >= 1 ? 'a' : null;
                if (k) { bucket[k][0] += amt; bucket[k][1] += 1; }
            }
            if (any) customersN += 1;
            if (anyOverdue) overdueCustomers += 1;
        }
        return { totalOutstanding: outstanding, totalOverdue: overdue, notYetDue: notDue, countNotYetDue: countNotDue,
            totalCustomers: customersN, overdueCustomers,
            aging: { bucket1_30: bucket.a[0], count1_30: bucket.a[1], bucket31_60: bucket.b[0], count31_60: bucket.b[1], bucket61_90: bucket.c[0], count61_90: bucket.c[1], bucket90plus: bucket.d[0], count90plus: bucket.d[1] } };
    }, [customers, srepId, invMatchesFilter]);
    const kpi = stats && invoiceDataLoaded && customers.length > 0 ? kpiScope : stats;
    const agingBuckets = kpi ? [
        { label: '1–30 Days', value: '1-30', amount: kpi.aging.bucket1_30, count: kpi.aging.count1_30, colorVal: 'text-amber-700', border: 'border-l-amber-400' },
        { label: '31–60 Days', value: '31-60', amount: kpi.aging.bucket31_60, count: kpi.aging.count31_60, colorVal: 'text-orange-700', border: 'border-l-orange-500' },
        { label: '61–90 Days', value: '61-90', amount: kpi.aging.bucket61_90, count: kpi.aging.count61_90, colorVal: 'text-red-600', border: 'border-l-red-500' },
        { label: '90+ Days', value: '90+', amount: kpi.aging.bucket90plus, count: kpi.aging.count90plus, colorVal: 'text-red-800 font-bold', border: 'border-l-red-800' },
    ] : [];
    const hasActiveFilters = !!(appliedAging || appliedDueTill || appliedAmtMin || appliedAmtMax || appliedStatusFilter || appliedShowSnoozed || appliedOdMin || appliedOdMax || appliedInvDateFrom || appliedInvDateTo || appliedDueDateFrom || appliedInvAmtMin || appliedInvAmtMax || appliedInvNum || appliedPayStatus !== 'all' || appliedCustomerEmail || appliedCustomerPhone || appliedSalesmanIds.length > 0 || appliedSrepId);
    if (loading)
        return (<div className="p-4 md:p-6 space-y-4">
      <div className="kpi-scroll-row grid grid-cols-4 gap-3">
        {Array.from({ length: 4 }).map((_, i) => (<div key={i} className="bg-white border border-[#e0ddd4] rounded-lg px-4 py-3 animate-pulse">
            <div className="h-3 bg-gray-200 rounded w-16 mb-2"/>
            <div className="h-5 bg-gray-200 rounded w-24"/>
          </div>))}
      </div>
      <div className="bg-white border border-[#e0ddd4] rounded-lg p-4 animate-pulse space-y-3">
        {Array.from({ length: 6 }).map((_, i) => (<div key={i} className="flex gap-4">
            <div className="h-4 bg-gray-200 rounded w-1/4"/>
            <div className="h-4 bg-gray-200 rounded w-1/6"/>
            <div className="h-4 bg-gray-200 rounded w-1/6"/>
            <div className="h-4 bg-gray-200 rounded w-1/6"/>
            <div className="h-4 bg-gray-200 rounded w-12 ml-auto"/>
          </div>))}
      </div>
    </div>);
    const isEmpty = customers.length === 0 && !loading;
    const hasNoData = isEmpty && !search && !aging && !statusFilter && !amtMin && !amtMax && !dueTill && !showStarredOnly;
    return (<>
      <div className="p-3 md:p-4 flex flex-col gap-2.5 bg-[#f4f3ef] h-full">
          {loadError && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{loadError} <button onClick={loadData} className="ml-2 underline font-semibold">Retry</button></div>}
          {invoiceDataLoading && <div className="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-[11px] text-blue-800" role="status">Dashboard summary is ready. Loading invoice details in the background; you can continue using the customer list.</div>}
          {/* ── Stats Row ── */}
          {kpi && (<div className="kpi-scroll-row grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2">
              <StatCard label="Total Outstanding" value={formatCurrency(kpi.totalOutstanding)} sub={`${kpi.totalCustomers} customers · click to clear filters`} borderClass="border-l-gray-400" valueClass="text-gray-800" onClick={() => { setAging(''); setStatusFilter(''); setAmtMin(''); setAmtMax(''); setDueTill(''); setSearch(''); setShowStarredOnly(false); }} active={false}/>
              <StatCard label="Total Overdue" value={formatCurrency(kpi.totalOverdue)} sub={`${kpi.overdueCustomers} customers`} borderClass="border-l-red-500" valueClass="text-red-600" onClick={() => handleStatClick('overdue')} active={statusFilter === 'overdue'}/>
              <StatCard label="Not Yet Due" value={formatCurrency(kpi.notYetDue)} sub={`${kpi.countNotYetDue} invoices`} borderClass="border-l-green-500" valueClass="text-green-700" onClick={() => handleStatClick('not-due')} active={aging === 'not-due'}/>
              {agingBuckets.map((b) => (<StatCard key={b.value} label={b.label} value={formatCurrency(b.amount)} sub={`${b.count} inv`} borderClass={b.border} valueClass={b.colorVal} onClick={() => handleStatClick(b.value)} active={aging === b.value}/>))}
            </div>)}

          {/* ── Toolbar ── */}
          <div className="flex flex-wrap items-center gap-2 bg-white border border-[#e0ddd4] rounded-lg px-3 py-2 shadow-sm sticky top-0 z-20">
            {/* Search */}
            <div className="relative">
              <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/>
              </svg>
              <input ref={searchRef} type="text" placeholder="Search customer or invoice…" value={search} onChange={(e) => setSearch(e.target.value)} className={`pl-8 pr-3 py-1.5 border rounded-full text-[12.5px] w-52 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-[#c5c2ae]'}`}/>
            </div>

            {/* View toggle */}
            <div className="flex border border-[#c5c2ae] rounded-md overflow-hidden text-[12px]">
              <button onClick={() => setView('customer')} className={`px-3 py-1.5 font-medium transition-colors ${view === 'customer' ? 'bg-[#18181b] text-white' : 'bg-white text-gray-600 hover:bg-[#f4f3ef]'}`}>
                By Customer
              </button>
              <button onClick={() => setView('invoice')} className={`px-3 py-1.5 font-medium transition-colors border-l border-[#c5c2ae] ${view === 'invoice' ? 'bg-[#18181b] text-white' : 'bg-white text-gray-600 hover:bg-[#f4f3ef]'}`}>
                By Invoice
              </button>
            </div>

            {/* Right side */}
            <div className="ml-auto flex items-center gap-1.5">
              <span className="text-[12px] text-gray-400 tabular-nums">{filtered.length} customers</span>
              <button type="button" onClick={() => setShowStarredOnly(value => !value)} aria-pressed={showStarredOnly} className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium border transition-colors ${showStarredOnly ? 'bg-amber-50 text-amber-800 border-amber-300' : 'bg-white text-gray-600 border-[#c5c2ae] hover:bg-[#f4f3ef]'}`} title="Show only starred customers">
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill={showStarredOnly ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m12 3 2.7 5.47 6.03.88-4.36 4.25 1.03 6.01L12 16.77l-5.4 2.84 1.03-6.01-4.36-4.25 6.03-.88L12 3z"/></svg>
                Starred ({starredCustomerIds.size})
              </button>
              <button onClick={() => setShowFilters(!showFilters)} className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium border transition-colors ${hasActiveFilters ? 'bg-red-600 text-white border-red-600' : 'bg-white text-gray-600 border-[#c5c2ae] hover:bg-[#f4f3ef]'}`}>
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4h18M7 12h10M11 20h2"/>
                </svg>
                Filters{hasActiveFilters ? ' ●' : ''}
              </button>
              <button onClick={handleExport} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium border border-[#c5c2ae] bg-white hover:bg-[#f4f3ef] text-gray-700 transition-colors">
                <svg className="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/>
                </svg>
                Export
              </button>
            </div>
          </div>

          {/* ── Active Filter Chips ── */}
          {hasActiveFilters && (<div className="flex items-center flex-wrap gap-1.5">
              {appliedAging && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-50 border border-red-200 rounded-md text-[11px] font-medium text-red-700">
                  {appliedAging === 'not-due' ? 'Not Yet Due' : appliedAging === '1-30' ? '1-30 days' : appliedAging === '31-60' ? '31-60 days' : appliedAging === '61-90' ? '61-90 days' : '90+ days'}
                  <button onClick={() => { setAging(''); setAppliedAging(''); }} className="hover:text-red-900 ml-0.5">&times;</button>
                </span>)}
              {appliedStatusFilter === 'overdue' && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-50 border border-red-200 rounded-md text-[11px] font-medium text-red-700">
                  Overdue
                  <button onClick={() => { setStatusFilter(''); setAppliedStatusFilter(''); }} className="hover:text-red-900 ml-0.5">&times;</button>
                </span>)}
              {appliedStatusFilter === 'critical' && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-50 border border-red-200 rounded-md text-[11px] font-medium text-red-700">
                  Critical (90+)
                  <button onClick={() => { setStatusFilter(''); setAppliedStatusFilter(''); }} className="hover:text-red-900 ml-0.5">&times;</button>
                </span>)}
              {appliedOdMin !== '' && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-50 border border-red-200 rounded-md text-[11px] font-medium text-red-700">
                  OD ≥ {appliedOdMin}
                  <button onClick={() => { setOdMin(''); setAppliedOdMin(''); }} className="hover:text-red-900 ml-0.5">&times;</button>
                </span>)}
              {appliedOdMax !== '' && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-50 border border-red-200 rounded-md text-[11px] font-medium text-red-700">
                  OD ≤ {appliedOdMax}
                  <button onClick={() => { setOdMax(''); setAppliedOdMax(''); }} className="hover:text-red-900 ml-0.5">&times;</button>
                </span>)}
              {appliedAmtMin && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-50 border border-amber-200 rounded-md text-[11px] font-medium text-amber-700">
                  Out≥₹{appliedAmtMin}
                  <button onClick={() => { setAmtMin(''); setAppliedAmtMin(''); }} className="hover:text-amber-900 ml-0.5">&times;</button>
                </span>)}
              {appliedAmtMax && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-50 border border-amber-200 rounded-md text-[11px] font-medium text-amber-700">
                  Out≤₹{appliedAmtMax}
                  <button onClick={() => { setAmtMax(''); setAppliedAmtMax(''); }} className="hover:text-amber-900 ml-0.5">&times;</button>
                </span>)}
              {appliedInvAmtMin && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-50 border border-amber-200 rounded-md text-[11px] font-medium text-amber-700">
                  Inv≥₹{appliedInvAmtMin}
                  <button onClick={() => { setInvAmtMin(''); setAppliedInvAmtMin(''); }} className="hover:text-amber-900 ml-0.5">&times;</button>
                </span>)}
              {appliedInvAmtMax && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-50 border border-amber-200 rounded-md text-[11px] font-medium text-amber-700">
                  Inv≤₹{appliedInvAmtMax}
                  <button onClick={() => { setInvAmtMax(''); setAppliedInvAmtMax(''); }} className="hover:text-amber-900 ml-0.5">&times;</button>
                </span>)}
              {appliedDueTill && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-purple-50 border border-purple-200 rounded-md text-[11px] font-medium text-purple-700">
                  Due ≤ {appliedDueTill}
                  <button onClick={() => { setDueTill(''); setAppliedDueTill(''); }} className="hover:text-purple-900 ml-0.5">&times;</button>
                </span>)}
              {appliedDueDateFrom && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-purple-50 border border-purple-200 rounded-md text-[11px] font-medium text-purple-700">
                  Due ≥ {appliedDueDateFrom}
                  <button onClick={() => { setDueDateFrom(''); setAppliedDueDateFrom(''); }} className="hover:text-purple-900 ml-0.5">&times;</button>
                </span>)}
              {appliedInvDateFrom && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-cyan-50 border border-cyan-200 rounded-md text-[11px] font-medium text-cyan-700">
                  Inv≥{appliedInvDateFrom}
                  <button onClick={() => { setInvDateFrom(''); setAppliedInvDateFrom(''); }} className="hover:text-cyan-900 ml-0.5">&times;</button>
                </span>)}
              {appliedInvDateTo && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-cyan-50 border border-cyan-200 rounded-md text-[11px] font-medium text-cyan-700">
                  Inv≤{appliedInvDateTo}
                  <button onClick={() => { setInvDateTo(''); setAppliedInvDateTo(''); }} className="hover:text-cyan-900 ml-0.5">&times;</button>
                </span>)}
              {appliedInvNum && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-orange-50 border border-orange-200 rounded-md text-[11px] font-medium text-orange-700">
                  Inv#: {appliedInvNum}
                  <button onClick={() => { setInvNum(''); setAppliedInvNum(''); }} className="hover:text-orange-900 ml-0.5">&times;</button>
                </span>)}
              {appliedPayStatus !== 'all' && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-green-50 border border-green-200 rounded-md text-[11px] font-medium text-green-700">
                  {appliedPayStatus === 'paid' ? 'Paid' : 'Unpaid'}
                  <button onClick={() => { setPayStatus('all'); setAppliedPayStatus('all'); }} className="hover:text-green-900 ml-0.5">&times;</button>
                </span>)}
              {appliedCustomerEmail && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-gray-50 border border-gray-200 rounded-md text-[11px] font-medium text-gray-600">
                  Email: {appliedCustomerEmail}
                  <button onClick={() => { setCustomerEmail(''); setAppliedCustomerEmail(''); }} className="hover:text-gray-800 ml-0.5">&times;</button>
                </span>)}
              {appliedCustomerPhone && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-gray-50 border border-gray-200 rounded-md text-[11px] font-medium text-gray-600">
                  Phone: {appliedCustomerPhone}
                  <button onClick={() => { setCustomerPhone(''); setAppliedCustomerPhone(''); }} className="hover:text-gray-800 ml-0.5">&times;</button>
                </span>)}
              {appliedSalesmanIds.length > 0 && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-indigo-50 border border-indigo-200 rounded-md text-[11px] font-medium text-indigo-700">
                  Salesman: {appliedSalesmanIds.join(', ')}
                  <button onClick={() => { setSalesmanIds([]); setAppliedSalesmanIds([]); }} className="hover:text-indigo-900 ml-0.5">&times;</button>
                </span>)}
              {appliedSrepId && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-indigo-50 border border-indigo-200 rounded-md text-[11px] font-medium text-indigo-700">
                  SREP: {staffSreps.find(s => s.id === appliedSrepId)?.name || appliedSrepId}
                  <button onClick={() => { setSrepId(''); setAppliedSrepId(''); }} className="hover:text-indigo-900 ml-0.5">&times;</button>
                </span>)}
              {appliedShowSnoozed && (<span className="inline-flex items-center gap-1 px-2 py-0.5 bg-gray-50 border border-gray-200 rounded-md text-[11px] font-medium text-gray-600">
                  Incl. Snoozed
                  <button onClick={() => { setShowSnoozed(false); setAppliedShowSnoozed(false); }} className="hover:text-gray-800 ml-0.5">&times;</button>
                </span>)}
              <button onClick={clearAllFilters} className="px-2 py-0.5 text-[11px] text-red-600 hover:text-red-800 font-medium underline underline-offset-2">
                Clear all
              </button>
            </div>)}

          {/* ── Filter Popout Drawer ── */}
          {showFilters && (<>
              {/* Overlay */}
              <div className="fixed inset-0 bg-black/20 z-30" onClick={() => { revertFilters(); setShowFilters(false); }}/>
              {/* Drawer */}
              <div className="fixed right-0 top-0 h-full w-[520px] max-w-[95vw] bg-white shadow-2xl z-40 overflow-y-auto flex flex-col">
                {/* Header */}
                <div className="flex items-center justify-between px-5 py-3 border-b border-[#edecea] shrink-0">
                  <span className="text-[13px] font-semibold text-gray-900">Advanced Filters</span>
                  <div className="flex items-center gap-2">
                    <button onClick={clearAllFilters} className="text-[12px] text-red-500 hover:text-red-700 font-medium">Clear all</button>
                    <button onClick={() => { revertFilters(); setShowFilters(false); }} className="w-7 h-7 flex items-center justify-center rounded-md hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-colors">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
                    </button>
                  </div>
                </div>

                {/* Body */}
                <div className="flex-1 px-5 py-4 space-y-5 overflow-y-auto">
                  {/* SECTION: Amount Filters */}
                  <div>
                    <h4 className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-2.5">Amount Filters</h4>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Outstanding Min (₹)</label>
                        <input type="number" value={amtMin} onChange={(e) => setAmtMin(e.target.value)} placeholder="0" className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Outstanding Max (₹)</label>
                        <input type="number" value={amtMax} onChange={(e) => setAmtMax(e.target.value)} placeholder="No limit" className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Invoice Amount Min (₹)</label>
                        <input type="number" value={invAmtMin} onChange={(e) => setInvAmtMin(e.target.value)} placeholder="0" className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Invoice Amount Max (₹)</label>
                        <input type="number" value={invAmtMax} onChange={(e) => setInvAmtMax(e.target.value)} placeholder="No limit" className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                    </div>
                  </div>

                  {/* SECTION: Days Overdue (supports negatives) */}
                  <div>
                    <h4 className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-2.5">Days Overdue</h4>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Min Days (supports negatives)</label>
                        <input type="number" value={odMin} onChange={(e) => setOdMin(e.target.value)} placeholder="e.g. -30" className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Max Days (supports negatives)</label>
                        <input type="number" value={odMax} onChange={(e) => setOdMax(e.target.value)} placeholder="e.g. 60" className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                    </div>
                  </div>

                  {/* SECTION: Date Filters */}
                  <div>
                    <h4 className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-2.5">Date Filters</h4>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Invoice Date From</label>
                        <input type="date" value={invDateFrom} onChange={(e) => setInvDateFrom(e.target.value)} className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Invoice Date To</label>
                        <input type="date" value={invDateTo} onChange={(e) => setInvDateTo(e.target.value)} className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Due Date From</label>
                        <input type="date" value={dueDateFrom} onChange={(e) => setDueDateFrom(e.target.value)} className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Due Date To (Before)</label>
                        <input type="date" value={dueTill} onChange={(e) => setDueTill(e.target.value)} className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                    </div>
                  </div>

                  {/* SECTION: Text & Identity Filters */}
                  <div>
                    <h4 className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-2.5">Text &amp; Identity</h4>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="col-span-2">
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Invoice Number (contains)</label>
                        <input type="text" value={invNum} onChange={(e) => setInvNum(e.target.value)} placeholder="Search invoice number..." className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Customer Email (contains)</label>
                        <input type="text" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} placeholder="Email..." className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Customer Phone (contains)</label>
                        <input type="text" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder="Phone..." className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]"/>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Salesman (multi-select)</label>
                        <div className="border border-gray-300 rounded-md bg-[#f4f3ef] p-1.5 max-h-40 overflow-y-auto space-y-1">
                          {salesmanOptions.map((s) => {
                const checked = salesmanIds.includes(s);
                return (<label key={s} className={`flex items-center gap-2 px-2 py-1 rounded text-[12.5px] cursor-pointer ${checked ? 'bg-[#1b4f99] text-white' : 'hover:bg-white text-gray-700'}`}>
                                <input type="checkbox" checked={checked} onChange={(e) => {
                        setSalesmanIds(prev => e.target.checked ? [...prev, s] : prev.filter(x => x !== s));
                    }} className="accent-[#1b4f99]"/>
                                {s}
                              </label>);
            })}
                          {salesmanOptions.length === 0 && <p className="text-[11px] text-gray-400 px-2 py-1">No salesmen found</p>}
                        </div>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">SREP</label>
                        <select value={srepId} onChange={(e) => setSrepId(e.target.value)} className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]">
                          <option value="">All SREPs</option>
                          {staffSreps.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* SECTION: Status Filters */}
                  <div>
                    <h4 className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-2.5">Status</h4>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Quick Status</label>
                        <select value={statusFilter === 'snoozed' ? '' : statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]">
                          <option value="">All status</option>
                          <option value="overdue">Overdue</option>
                          <option value="not-due">Not Yet Due</option>
                          <option value="critical">Critical (90+)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-gray-600 mb-1">Payment Status</label>
                        <select value={payStatus} onChange={(e) => setPayStatus(e.target.value)} className="w-full border border-gray-300 rounded-md px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1b4f99] bg-[#f4f3ef]">
                          <option value="all">All invoices</option>
                          <option value="unpaid">Unpaid only</option>
                          <option value="paid">Paid only</option>
                        </select>
                      </div>
                      <div className="flex items-end pb-2">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input type="checkbox" checked={showSnoozed} onChange={(e) => setShowSnoozed(e.target.checked)} className="w-3.5 h-3.5 accent-[#1b4f99]"/>
                          <span className="text-[12px] text-gray-600">{showSnoozed ? 'Including' : 'Excluding'} snoozed</span>
                        </label>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Footer with Apply/Cancel */}
                <div className="flex items-center gap-2 px-5 py-3 border-t border-[#edecea] shrink-0">
                  <button onClick={() => { applyFilters(); setShowFilters(false); }} className={`px-5 py-2 bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12.5px] font-medium rounded-lg transition-colors ${!isFilterDirty ? 'opacity-40' : ''}`}>
                    Apply Filters
                  </button>
                  <button onClick={() => { revertFilters(); setShowFilters(false); }} className="px-4 py-2 text-[12.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600 transition-colors">
                    Cancel
                  </button>
                  {isFilterDirty && <span className="text-[11px] text-amber-600 ml-auto font-medium">Unsaved changes</span>}
                </div>
              </div>
            </>)}

          {/* ── Bulk Action Bar ── */}
          {selectedIds.size > 0 && view === 'customer' && (<div className="flex items-center gap-2 bg-[#18181b] text-white px-4 py-2.5 rounded-lg shadow-sm flex-wrap">
              <span className="text-[12.5px] font-semibold">{selectedIds.size} selected</span>
              <div className="w-px h-4 bg-white/20"/>
              <button onClick={bulkEmail} className="flex items-center gap-1.5 px-3 py-1 bg-white/10 hover:bg-white/20 rounded-md text-[12px] font-medium border border-white/10 transition-colors">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                Email First
              </button>
              <button onClick={bulkWhatsApp} className="flex items-center gap-1.5 px-3 py-1 bg-white/10 hover:bg-white/20 rounded-md text-[12px] font-medium border border-white/10 transition-colors">
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                WhatsApp First
              </button>
              <button onClick={bulkExport} className="flex items-center gap-1.5 px-3 py-1 bg-white/10 hover:bg-white/20 rounded-md text-[12px] font-medium border border-white/10 transition-colors">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
                Export Selected
              </button>
              <div className="relative group">
                <button className="flex items-center gap-1.5 px-3 py-1 bg-white/10 hover:bg-white/20 rounded-md text-[12px] font-medium border border-white/10 transition-colors">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                  Snooze All ▾
                </button>
                <div className="hidden group-hover:block absolute top-full left-0 mt-1 bg-white text-gray-800 rounded-lg shadow-xl border border-[#e0ddd4] py-1.5 z-50 min-w-[140px]">
                  {[3, 7, 14, 30].map((d) => (<button key={d} onClick={() => bulkSnooze(d)} className="flex items-center w-full px-4 py-2 text-[12.5px] hover:bg-[#f4f3ef] text-gray-700">{d} days</button>))}
                </div>
              </div>
              <button onClick={() => setSelectedIds(new Set())} className="ml-auto text-white/50 hover:text-white text-[12px] px-2 py-1 hover:bg-white/10 rounded">
                ✕ Clear selection
              </button>
            </div>)}

          {/* ── Main Table / Empty State ── */}
          <div className="bg-white rounded-lg border border-[#e0ddd4] overflow-hidden shadow-sm flex-1 min-h-0 flex flex-col">
            {isEmpty ? (<div className="flex flex-col items-center justify-center py-16 text-center flex-1">
                <svg className={`w-14 h-14 ${hasNoData ? 'text-gray-300' : 'text-gray-200'} mb-3`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"/>
                </svg>
                {hasNoData ? (<>
                    <h3 className="text-lg font-semibold text-gray-700 mb-1">No data yet</h3>
                    <p className="text-sm text-gray-500 mb-5">Upload your first invoice file to get started</p>
                    <a href="/upload" className="bg-[#1b4f99] hover:bg-[#163d80] text-white px-5 py-2 rounded-lg text-[13px] font-medium">Upload Invoices</a>
                  </>) : (<>
                    <h3 className="text-base font-semibold text-gray-700 mb-1">No matching results</h3>
                    <p className="text-sm text-gray-400 mb-5">Try adjusting your search or filters</p>
                    <button onClick={clearAllFilters} className="bg-[#18181b] hover:bg-[#2d2c28] text-white px-5 py-2 rounded-lg text-[13px] font-medium">Clear all filters</button>
                  </>)}
              </div>) : view === 'customer' ? (<CustomerTable resetKey={pageResetKey} customers={filtered} loading={loading} invoiceDataLoading={invoiceDataLoading} expandedIds={expandedIds} toggleExpand={toggleExpand} sortKey={sortKey} sortDir={sortDir} handleSort={handleSort} SortIcon={SortIcon} agingFilter={aging} setEmailModal={setEmailModal} openWhatsApp={(c, inv) => setWhatsAppModal({ customer: c, invoice: inv })} setCommitmentModal={setCommitmentModal} setSnoozeMenu={setSnoozeMenu} setNoteModal={setNoteModal} setDetailModal={setDetailModal} handleMarkPaid={handleMarkPaid} selectedIds={selectedIds} toggleSelect={toggleSelect} toggleSelectAll={toggleSelectAll} starredCustomerIds={starredCustomerIds} toggleStarredCustomer={toggleStarredCustomer}/>) : (<InvoiceTable resetKey={`${pageResetKey}|${invSortKey}|${invSortDir}`} invoices={flatInvoices} loading={loading || invoiceDataLoading} handleMarkPaid={handleMarkPaid} setEmailModal={setEmailModal} openWhatsApp={(c, inv) => setWhatsAppModal({ customer: c, invoice: inv })} setNoteModal={setNoteModal} invSortKey={invSortKey} invSortDir={invSortDir} handleInvSort={handleInvSort}/>)}
          </div>
        </div>

      {/* Snooze dropdown */}
      {snoozeMenu && (<div ref={snoozeRef} className="fixed z-50 bg-white border border-[#e0ddd4] rounded-lg shadow-xl py-1 min-w-[160px]" style={{
                top: snoozeMenu.y > window.innerHeight - 300 ? window.innerHeight - 320 : snoozeMenu.y,
                left: snoozeMenu.x > window.innerWidth - 220 ? window.innerWidth - 230 : snoozeMenu.x
            }}>
          <div className="px-3 py-1.5 bg-amber-50 border-b border-[#e0ddd4]">
          <p className="text-[10px] text-amber-700 leading-relaxed">💤 While snoozed, customer won't receive any automated emails, WhatsApp messages, or rule-based actions from preset or custom automations until the snooze expires.</p>
        </div>
        {[{ label: '3 days', days: 3 }, { label: '7 days', days: 7 }, { label: '14 days', days: 14 }, { label: '30 days', days: 30 }].map((o) => (<button key={o.days} onClick={() => handleSnooze(snoozeMenu.customerId, o.days)} className="flex items-center w-full px-4 py-2 text-[12.5px] hover:bg-[#f4f3ef] text-gray-700">
              {o.label}
            </button>))}
          <div className="border-t border-[#e0ddd4] mt-1 pt-1 px-3 pb-2">
            <p className="text-[10px] text-gray-400 font-semibold uppercase tracking-wide mb-1">Custom date</p>
            <div className="flex gap-1">
              <input type="date" value={snoozeCustomDate} onChange={(e) => setSnoozeCustomDate(e.target.value)} min={todayISO()} className="flex-1 border border-[#c5c2ae] rounded px-2 py-1 text-[11.5px] focus:outline-none focus:border-[#1b4f99]"/>
              <button disabled={!snoozeCustomDate} onClick={() => {
                if (!snoozeCustomDate)
                    return;
                const days = Math.ceil((new Date(snoozeCustomDate).getTime() - Date.now()) / 86400000);
                handleSnooze(snoozeMenu.customerId, Math.max(1, days));
                setSnoozeCustomDate('');
            }} className="px-2 py-1 bg-[#18181b] text-white rounded text-[11px] disabled:opacity-40 hover:bg-[#2d2c28]">
                Set
              </button>
            </div>
          </div>
        </div>)}

      {emailModal && <EmailModal customer={emailModal.customer} onClose={() => setEmailModal(null)} onSent={loadData}/>}
      {whatsAppModal && <WhatsAppModal customer={whatsAppModal.customer} invoice={whatsAppModal.invoice} onClose={() => setWhatsAppModal(null)} onSent={loadData}/>}
      {commitmentModal && <CommitmentModal customer={commitmentModal.customer} onClose={() => setCommitmentModal(null)} onSaved={loadData}/>}
      {detailModal && <CustomerDetailModal customer={detailModal.customer} onClose={() => setDetailModal(null)} onRefresh={loadData}/>}
      {noteModal && <NoteModal customer={noteModal.customer} invoice={noteModal.invoice} onClose={() => setNoteModal(null)} onSaved={loadData}/>}
    </>);
}
// ── Stat Card ──────────────────────────────────────────────────────────────────
function StatCard({ label, value, sub, borderClass, valueClass, onClick, active }) {
    return (<div onClick={onClick} className={`border border-[#e0ddd4] border-l-4 ${borderClass} rounded-lg px-3 py-2.5 relative overflow-hidden
        ${onClick ? 'cursor-pointer hover:border-[#c5c2ae] hover:shadow-sm' : ''}
        ${active ? 'bg-[#1b4f99] border-l-[#1b4f99] border-[#1b4f99]' : 'bg-white'}
        transition-all`}>
      <p className={`text-[9.5px] font-semibold uppercase tracking-[0.07em] mb-1 ${active ? 'text-white/80' : 'text-gray-400'}`}>{label}</p>
      <p className={`text-[14px] font-semibold leading-none tabular-nums ${active ? 'text-white' : valueClass}`}>{value}</p>
      {sub && <p className={`text-[10px] mt-1 ${active ? 'text-white/70' : 'text-gray-400'}`}>{sub}</p>}
    </div>);
}
// ── Customer Table ─────────────────────────────────────────────────────────────
function CustomerTable({ resetKey, customers, loading, invoiceDataLoading, expandedIds, toggleExpand, sortKey, sortDir, handleSort, SortIcon, agingFilter, setEmailModal, openWhatsApp, setCommitmentModal, setSnoozeMenu, setNoteModal, setDetailModal, handleMarkPaid, selectedIds, toggleSelect, toggleSelectAll, starredCustomerIds, toggleStarredCustomer }) {
    const [visibleStart, setVisibleStart] = useState(0);
    const [visibleCount, setVisibleCount] = useState(50);
    const [companySearch, setCompanySearch] = useState('');
    const [showCompanyMatches, setShowCompanyMatches] = useState(false);
    const [pendingScrollId, setPendingScrollId] = useState(null);
    const scrollContainerRef = useRef(null);
    useEffect(() => { setVisibleStart(0); setVisibleCount(50); }, [resetKey]);
    const pageCustomers = customers.slice(visibleStart, visibleStart + visibleCount);
    const matchingCompanies = useMemo(() => {
        const query = companySearch.trim().toLowerCase();
        if (!query) return [];
        return customers
            .filter((customer) => String(customer.name || '').toLowerCase().includes(query))
            .sort((a, b) => Number(String(b.name || '').toLowerCase().startsWith(query)) - Number(String(a.name || '').toLowerCase().startsWith(query)))
            .slice(0, 8);
    }, [customers, companySearch]);
    function jumpToCompany(customer) {
        const index = customers.findIndex((item) => String(item.id) === String(customer.id));
        if (index < 0) return;
        setVisibleStart(Math.floor(index / 50) * 50);
        setVisibleCount(50);
        setPendingScrollId(String(customer.id));
        setCompanySearch(customer.name || '');
        setShowCompanyMatches(false);
    }
    useEffect(() => {
        if (pendingScrollId == null) return;
        const rows = scrollContainerRef.current?.querySelectorAll('tr[data-customer-id]') || [];
        const row = Array.from(rows).find((item) => item.dataset.customerId === String(pendingScrollId));
        if (!row) return;
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row.classList.add('ring-2', 'ring-inset', 'ring-blue-300');
        const highlightTimer = window.setTimeout(() => row.classList.remove('ring-2', 'ring-inset', 'ring-blue-300'), 1800);
        setPendingScrollId(null);
        return () => window.clearTimeout(highlightTimer);
    }, [pendingScrollId, pageCustomers.length]);
    const hasPrevious = visibleStart > 0;
    const hasMore = visibleStart + visibleCount < customers.length;
    const allSelected = customers.length > 0 && customers.every((c) => selectedIds.has(c.id));
    const someSelected = customers.some((c) => selectedIds.has(c.id));
    return (<div ref={scrollContainerRef} className="flex flex-col h-full overflow-x-auto overflow-y-auto flex-1 min-h-0">
      <div className="px-3 py-2 border-b border-[#e0ddd4] bg-white flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-md">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/></svg>
          <input
            type="search"
            value={companySearch}
            onChange={(event) => { setCompanySearch(event.target.value); setShowCompanyMatches(true); }}
            onFocus={() => setShowCompanyMatches(true)}
            onBlur={() => window.setTimeout(() => setShowCompanyMatches(false), 120)}
            onKeyDown={(event) => {
                if (event.key === 'Enter' && matchingCompanies.length) { event.preventDefault(); jumpToCompany(matchingCompanies[0]); }
                if (event.key === 'Escape') setShowCompanyMatches(false);
            }}
            placeholder="Find a company by keyword, then press Enter to jump"
            aria-label="Find company by keyword"
            className="w-full pl-8 pr-3 py-1.5 border border-[#c5c2ae] rounded-full text-[12px] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100"
          />
          {showCompanyMatches && companySearch.trim() && <div className="absolute left-0 right-0 top-full mt-1 z-30 max-h-64 overflow-y-auto rounded-lg border border-[#e0ddd4] bg-white shadow-xl">
            {matchingCompanies.length ? matchingCompanies.map((company) => <button key={company.id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => jumpToCompany(company)} className="block w-full px-3 py-2 text-left text-[12px] text-gray-700 hover:bg-blue-50">
              <span className="font-semibold">{company.name}</span>
              <span className="ml-2 text-[10px] text-gray-400">{starredCustomerIds.has(String(company.id)) ? '★ Priority' : 'Company'}</span>
            </button>) : <p className="px-3 py-2 text-[11px] text-gray-400">No matching company names</p>}
          </div>}
        </div>
        <span className="text-[10.5px] text-gray-400">{customers.length ? `Showing ${visibleStart + 1}–${visibleStart + pageCustomers.length} of ${customers.length}` : 'No companies'}</span>
      </div>
      <table className="w-full text-[13px] min-w-[1060px]">
        <thead className="sticky top-0 z-10">
          <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
            <th className="w-9 px-3 py-2.5">
              <input type="checkbox" checked={allSelected} ref={el => { if (el)
        el.indeterminate = someSelected && !allSelected; }} onChange={toggleSelectAll} className="w-3.5 h-3.5 rounded accent-[#1b4f99] cursor-pointer"/>
            </th>
            <th className="w-6 px-2 py-2.5"/>
            <th className="w-12 px-2 py-2.5 text-center font-semibold text-gray-500 text-[10px] uppercase tracking-[0.07em]">Star</th>
            <SortTh col="name" current={sortKey} dir={sortDir} onSort={handleSort} align="left">Customer</SortTh>
            <SortTh col="invoices" current={sortKey} dir={sortDir} onSort={handleSort} align="right">Inv</SortTh>
            <SortTh col="outstanding" current={sortKey} dir={sortDir} onSort={handleSort} align="right">Outstanding</SortTh>
            <SortTh col="overdue" current={sortKey} dir={sortDir} onSort={handleSort} align="right">Overdue</SortTh>
            <SortTh col="days" current={sortKey} dir={sortDir} onSort={handleSort} align="center">Max Days</SortTh>
            <SortTh col="payPattern" current={sortKey} dir={sortDir} onSort={handleSort} align="center">Pay Pattern</SortTh>
            <th className="text-right px-3 py-2.5 font-semibold text-right text-gray-500 text-[10px] uppercase tracking-[0.07em]">Payment</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#f0efe9]">
          {loading ? (Array.from({ length: 8 }).map((_, i) => (<tr key={i} className="animate-pulse">
                <td className="px-3 py-2.5"><div className="w-3.5 h-3.5 bg-gray-200 rounded"/></td>
                <td className="px-2 py-2.5"><div className="w-3.5 h-3.5 bg-gray-200 rounded"/></td>
                <td className="px-2 py-2.5"><div className="w-4 h-4 mx-auto bg-gray-200 rounded"/></td>
                <td className="px-3 py-2.5"><div className="h-3 bg-gray-200 rounded w-36"/></td>
                <td className="px-3 py-2.5"><div className="h-3 bg-gray-200 rounded w-6 ml-auto"/></td>
                <td className="px-3 py-2.5"><div className="h-3 bg-gray-200 rounded w-20 ml-auto"/></td>
                <td className="px-3 py-2.5"><div className="h-3 bg-gray-200 rounded w-20 ml-auto"/></td>
                <td className="px-3 py-2.5"><div className="h-5 bg-gray-200 rounded-full w-10 mx-auto"/></td>
                <td className="px-3 py-2.5"><div className="h-5 bg-gray-200 rounded-full w-10 mx-auto"/></td>
                <td className="px-3 py-2.5"><div className="h-6 bg-gray-200 rounded w-20 ml-auto"/></td>
              </tr>))) : customers.length === 0 ? (<tr>
              <td colSpan={10} className="text-center py-16">
                <div className="text-gray-400">
                  <svg className="w-10 h-10 mx-auto mb-3 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
                  </svg>
                  <p className="text-[13px] font-medium text-gray-600">No customers match your filters</p>
                  <p className="text-[12px] mt-1">Try adjusting filters or upload invoice data</p>
                </div>
              </td>
            </tr>) : (pageCustomers.map((c) => {
            const expanded = expandedIds.has(c.id);
            const hasBrokenCommitment = c.commitments?.some((cm) => cm.status === 'BROKEN');
            const hasPendingCommitment = c.commitments?.some((cm) => cm.status === 'PENDING' || cm.status === 'PARTIAL');
            const isStarred = starredCustomerIds.has(String(c.id));
            return (<Fragment key={c.id}>
                  <tr data-customer-id={String(c.id)} className={`hover:bg-[#fafaf7] cursor-pointer transition-colors ${expanded ? 'bg-[#f3f2ed]' : c.note ? 'bg-yellow-50/60' : ''} ${selectedIds.has(c.id) ? 'bg-blue-50/40' : ''}`}>
                    <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={selectedIds.has(c.id)} onChange={() => toggleSelect(c.id)} className="w-3.5 h-3.5 rounded accent-[#1b4f99] cursor-pointer"/>
                    </td>
                    <td className="px-2 py-2.5 text-gray-400" onClick={() => toggleExpand(c.id)}>
                      <svg className={`w-3.5 h-3.5 transition-transform ${expanded ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/>
                      </svg>
                    </td>
                    <td className="px-2 py-2.5 text-center" onClick={(event) => event.stopPropagation()}>
                      <button type="button" onClick={() => toggleStarredCustomer(c.id)} aria-label={isStarred ? `Remove ${c.name} from priority customers` : `Star ${c.name} as a priority customer`} aria-pressed={isStarred} title={isStarred ? 'Remove priority star' : 'Mark as priority'} className={`inline-flex items-center justify-center rounded-md p-1 transition-colors ${isStarred ? 'text-amber-500 hover:bg-amber-50' : 'text-gray-300 hover:text-amber-500 hover:bg-amber-50'}`}>
                        <svg className="w-4 h-4" viewBox="0 0 24 24" fill={isStarred ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m12 3 2.7 5.47 6.03.88-4.36 4.25 1.03 6.01L12 16.77l-5.4 2.84 1.03-6.01-4.36-4.25 6.03-.88L12 3z"/></svg>
                      </button>
                    </td>
                    <td className="px-3 py-2.5" onClick={() => toggleExpand(c.id)}>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-semibold text-gray-900">{c.name}</span>
                        {c.isSnoozed && <span className="px-1.5 py-0.5 text-[9.5px] font-semibold rounded bg-amber-50 text-amber-600 border border-amber-100">💤 Snoozed</span>}
                      </div>
                      {c.note && (<div className="mt-0.5">
                          <span className="text-[10.5px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-100">{c.note}</span>
                        </div>)}
                    </td>
                    <td className="px-3 py-2.5 text-right text-gray-500 tabular-nums" onClick={() => toggleExpand(c.id)}>{c.invoiceCount}</td>
                    <td className="px-3 py-2.5 text-right" onClick={() => toggleExpand(c.id)}>
                      <span className="font-semibold text-gray-800 tabular-nums">{formatCurrency(c.totalOutstanding)}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums" onClick={() => toggleExpand(c.id)}>
                      {c.totalOverdue >= 0
                    ? <span className={`font-semibold ${c.totalOverdue > 0 ? 'text-red-600' : 'text-amber-600'}`}>{formatCurrency(c.totalOverdue)}</span>
                    : <span className="font-semibold text-blue-600">{formatCurrency(c.totalOverdue)}</span>}
                    </td>
                    <td className="px-3 py-2.5 text-center" onClick={() => toggleExpand(c.id)}>
                      {c.maxDaysOverdue > 0 ? (<span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${agingBadgeColor(c.maxDaysOverdue)}`}>{c.maxDaysOverdue}d</span>) : c.maxDaysOverdue === 0 ? (<span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800">0d</span>) : <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-green-100 text-green-700">{c.maxDaysOverdue}d</span>}
                    </td>
                    <td className="px-3 py-2.5 text-center" onClick={() => toggleExpand(c.id)}>
                      {c.payPattern == null ? (<span className="text-gray-300 text-[12px]">—</span>) : (<PayPatternBadge customer={c}/>)}
                    </td>
                    <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-0.5">
                        <ActionBtn title="View Detail" onClick={() => setDetailModal({ customer: c })} icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>} hoverClass="hover:bg-blue-50 hover:text-blue-600"/>
                        <ActionBtn title="Send Email" onClick={() => setEmailModal({ customer: c })} icon={<svg className="w-3.5 h-3.5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>} hoverClass="hover:bg-blue-50 hover:text-blue-600"/>
                        <ActionBtn title="WhatsApp" onClick={() => openWhatsApp(c)} icon={<svg className="w-3.5 h-3.5 text-green-600" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>} hoverClass="hover:bg-green-50 hover:text-green-600"/>
                        <ActionBtn title="Record Commitment" onClick={() => setCommitmentModal({ customer: c })} icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>} hoverClass="hover:bg-purple-50 hover:text-purple-600"/>
                        <ActionBtn title="Add Note" onClick={() => setNoteModal({ customer: c })} icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>} hoverClass="hover:bg-gray-100 hover:text-gray-700"/>
                        <ActionBtn title="Snooze" onClick={(e) => {
                    const rect = e.target.closest('button').getBoundingClientRect();
                    setSnoozeMenu({ customerId: c.id, x: rect.left, y: rect.bottom + 4 });
                }} icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>} hoverClass="hover:bg-gray-100 hover:text-gray-700"/>
                      </div>
                    </td>
                  </tr>
                  {expanded && (<tr className="bg-[#eeede7]">
                      <td colSpan={10} className="px-3 pb-4 pt-1">
                        {invoiceDataLoading && !(c.invoices || []).length ? <div className="rounded-lg bg-white border border-[#e0ddd4] p-4 text-[12px] text-gray-500">Loading this customer's invoice details…</div> : <InvoiceSubTable customer={c} agingFilter={agingFilter} handleMarkPaid={handleMarkPaid} setEmailModal={setEmailModal} openWhatsApp={openWhatsApp} setNoteModal={setNoteModal}/>}
                      </td>
                    </tr>)}
                </Fragment>);
        }))}
        </tbody>
      </table>
      {!loading && (hasPrevious || hasMore) && <div className="border-t border-[#e0ddd4] bg-white px-3 py-2 flex items-center justify-center gap-2">
        {hasPrevious && <button type="button" onClick={() => { setVisibleStart(Math.max(0, visibleStart - 50)); setVisibleCount(50); }} className="rounded-lg border border-[#c5c2ae] px-4 py-1.5 text-[11.5px] font-semibold text-gray-600 hover:bg-[#f4f3ef]">
          Previous 50 companies
        </button>}
        {hasMore && <button type="button" onClick={() => setVisibleCount(c => c + 50)} className="rounded-lg border border-[#c5c2ae] px-5 py-1.5 text-[11.5px] font-semibold text-[#1b4f99] hover:bg-[#f0f5fc]">
          Show more ({customers.length - (visibleStart + visibleCount)} remaining)
        </button>}
      </div>}
    </div>);
}
function PayPatternBadge({ customer: c }) {
    const badgeCls = c.payPattern <= 0 ? 'bg-green-50 text-green-700 border-green-200' :
        c.payPattern <= 15 ? 'bg-gray-100 text-gray-600 border-gray-200' :
            c.payPattern <= 45 ? 'bg-amber-50 text-amber-700 border-amber-200' :
                'bg-red-50 text-red-700 border-red-200';
    return (<span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold border ${badgeCls}`}>
      {c.payPattern > 0 ? `+${c.payPattern}d` : `${c.payPattern}d`}
    </span>);
}
function SortTh({ col, current, dir, onSort, align, children }) {
    const active = current === col;
    return (<th className={`px-3 py-2.5 font-semibold text-[10px] uppercase tracking-[0.07em] cursor-pointer select-none transition-colors text-${align} ${active ? 'text-[#1b4f99]' : 'text-gray-500 hover:text-gray-700'}`} onClick={() => onSort(col)}>
      {children}{' '}
      <span className={`text-[9px] ${active ? 'text-[#1b4f99]' : 'text-gray-300'}`}>
        {active ? (dir === 'asc' ? '↑' : '↓') : '↕'}
      </span>
    </th>);
}
// ── Invoice Sub-Table ──────────────────────────────────────────────────────────
function InvoiceSubTable({ customer, agingFilter, handleMarkPaid, setEmailModal, openWhatsApp, setNoteModal }) {
    function invMatchAging(inv) {
        if (!agingFilter)
            return true;
        if (agingFilter === 'not-due')
            return inv.daysOverdue < 0;
        if (agingFilter === '1-30')
            return inv.daysOverdue >= 1 && inv.daysOverdue <= 30;
        if (agingFilter === '31-60')
            return inv.daysOverdue >= 31 && inv.daysOverdue <= 60;
        if (agingFilter === '61-90')
            return inv.daysOverdue >= 61 && inv.daysOverdue <= 90;
        if (agingFilter === '90+')
            return inv.daysOverdue >= 91;
        return true;
    }
    const invs = [...(Array.isArray(customer.invoices) ? customer.invoices : [])].filter(invMatchAging).sort((a, b) => b.daysOverdue - a.daysOverdue);
    const filteredOutstanding = invs.reduce((s, i) => s + i.outstandingAmount, 0);
    const filteredOverdue = invs.filter(i => i.daysOverdue >= 0).reduce((s, i) => s + i.outstandingAmount, 0);
    return (<div className="ml-7 mt-2">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-500">
          {invs.length} Invoice{invs.length !== 1 ? 's' : ''}
        </span>
        <div className="flex gap-3 text-[11px] text-gray-500">
          <span>Outstanding: <strong className="text-gray-800">{formatCurrency(filteredOutstanding)}</strong></span>
          <span>·</span>
          <span>Overdue: <strong className="text-red-600">{formatCurrency(filteredOverdue)}</strong></span>
        </div>
      </div>
      <div className="bg-white border border-[#e0ddd4] rounded-lg overflow-hidden shadow-sm border-l-4 border-l-[#1b4f99]">
        <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
          <table className="w-full min-w-[720px] text-[12.5px] border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#f2f0ea] border-b border-[#e0ddd4]">
                <th className="text-left px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Invoice #</th>
                <th className="text-center px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Invoice Date</th>
                <th className="text-center px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Due Date</th>
                <th className="text-right px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Inv Amt</th>
                <th className="text-right px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Outstanding</th>
                <th className="text-center px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">O/D Days</th>
                <th className="text-center px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Status</th>
                <th className="text-right px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Actions</th>
              </tr>
            </thead>
            <tbody>
              {invs.map((inv) => (<tr key={inv.id} className="border-b border-[#edecea] hover:bg-[#fafaf7]">
                  <td className="px-3 py-2 font-mono text-[#1b4f99] font-medium text-[11.5px]">{inv.invoiceNumber}</td>
                  <td className="px-3 py-2 text-center text-gray-500 text-[11.5px]">{formatDate(inv.invoiceDate)}</td>
                  <td className="px-3 py-2 text-center text-gray-500 text-[11.5px]">{formatDate(inv.dueDate)}</td>
                  <td className="px-3 py-2 text-right text-gray-600 tabular-nums">{formatCurrency(inv.invoiceAmount)}</td>
                  <td className="px-3 py-2 text-right font-semibold text-gray-900 tabular-nums">{formatCurrency(inv.outstandingAmount)}</td>
                  <td className="px-3 py-2 text-center">
                    {inv.daysOverdue >= 0 ? (<span className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${agingBadgeColor(inv.daysOverdue)}`}>{inv.daysOverdue === 0 ? '0d' : `${inv.daysOverdue}d`}</span>) : (<span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-green-100 text-green-900 border border-green-300">{inv.daysOverdue}d</span>)}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${inv.isPaid ? 'bg-green-100 text-green-700' : inv.daysOverdue >= 0 ? 'bg-red-50 text-red-700' : 'bg-blue-50 text-blue-700'}`}>
                      {inv.isPaid ? 'Paid' : inv.daysOverdue >= 0 ? 'Overdue' : 'Not Due'}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center justify-end gap-0.5">
                      <ActionBtn title="Email" onClick={() => setEmailModal({ customer, invoice: inv })} icon={<svg className="w-3 h-3 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>} hoverClass="hover:bg-green-50 hover:text-green-700"/>
                      <ActionBtn title="WhatsApp" onClick={() => openWhatsApp(customer, inv)} icon={<svg className="w-3 h-3 text-green-600" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>} hoverClass="hover:bg-green-50 hover:text-green-600"/>
                      <ActionBtn title="Note" onClick={() => setNoteModal({ customer, invoice: inv })} icon={<svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>} hoverClass="hover:bg-gray-100 hover:text-gray-700"/>
                      {!inv.isPaid && (<ActionBtn title="Mark as Paid" onClick={() => { if (confirmMarkPaid({ invoiceNumber: inv.invoiceNumber }))
                handleMarkPaid(inv.id, true); }} icon={<svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7"/></svg>} hoverClass="hover:bg-green-50 hover:text-green-700"/>)}
                    </div>
                  </td>
                </tr>))}
            </tbody>
          </table>
        </div>
      </div>
    </div>);
}
// ── Flat Invoice Table ─────────────────────────────────────────────────────────
function InvSortIcon({ col, current, dir }) {
    if (current !== col)
        return <span className="text-gray-300 ml-0.5 text-[9px]">↕</span>;
    return <span className="text-[#1b4f99] ml-0.5 font-bold text-[9px]">{dir === 'asc' ? '↑' : '↓'}</span>;
}
function getInvoiceItemDescription(inv) {
    const fields = inv?.extraFields && typeof inv.extraFields === 'object' ? inv.extraFields : {};
    const wanted = ['item description', 'item desc', 'description', 'product description', 'item name', 'product'];
    const key = Object.keys(fields).find((name) => wanted.includes(String(name).trim().toLowerCase()));
    const raw = key ? fields[key] : '';
    return String(raw ?? '').replace(/\s+/g, ' ').trim();
}
function getInvoiceItemCode(inv) {
    const fields = inv?.extraFields && typeof inv.extraFields === 'object' ? inv.extraFields : {};
    const key = Object.keys(fields).find((name) => ['item code', 'itemcode', 'product code', 'sku'].includes(String(name).trim().toLowerCase()));
    return String(key ? fields[key] ?? '' : '').trim();
}
function InvoiceTable({ resetKey, invoices, loading, handleMarkPaid, setEmailModal, openWhatsApp, setNoteModal, invSortKey, invSortDir, handleInvSort }) {
    const [visibleCount, setVisibleCount] = useState(50);
    useEffect(() => { setVisibleCount(50); }, [resetKey, invoices.length]);
    const visibleInvoices = invoices;
    const pageInvoices = visibleInvoices.slice(0, visibleCount);
    const hasMore = visibleCount < visibleInvoices.length;
    return (<div className="overflow-x-auto overflow-y-auto flex-1 min-h-0">
      <table className="w-full text-[13px] min-w-[1120px]">
        <thead className="sticky top-0 z-10">
          <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
            <th className="text-left px-3 py-2.5 font-semibold text-[10px] uppercase tracking-[0.07em] cursor-pointer select-none transition-colors hover:text-gray-700" onClick={() => handleInvSort('customerName')}>
              Customer <InvSortIcon col="customerName" current={invSortKey} dir={invSortDir}/>
            </th>
            <th className="text-left px-3 py-2.5 font-semibold text-[10px] uppercase tracking-[0.07em] cursor-pointer select-none transition-colors hover:text-gray-700" onClick={() => handleInvSort('invoiceNumber')}>
              Invoice # <InvSortIcon col="invoiceNumber" current={invSortKey} dir={invSortDir}/>
            </th>
            <th className="text-left px-3 py-2.5 font-semibold text-[10px] uppercase tracking-[0.07em] cursor-pointer select-none transition-colors hover:text-gray-700 min-w-[260px]" onClick={() => handleInvSort('itemDescription')}>
              Item / Product <InvSortIcon col="itemDescription" current={invSortKey} dir={invSortDir}/>
            </th>
            <th className="text-center px-3 py-2.5 font-semibold text-[10px] uppercase tracking-[0.07em] cursor-pointer select-none transition-colors hover:text-gray-700" onClick={() => handleInvSort('invoiceDate')}>
              Invoice Date <InvSortIcon col="invoiceDate" current={invSortKey} dir={invSortDir}/>
            </th>
            <th className="text-center px-3 py-2.5 font-semibold text-[10px] uppercase tracking-[0.07em] cursor-pointer select-none transition-colors hover:text-gray-700" onClick={() => handleInvSort('dueDate')}>
              Due Date <InvSortIcon col="dueDate" current={invSortKey} dir={invSortDir}/>
            </th>
            <th className="text-right px-3 py-2.5 font-semibold text-[10px] uppercase tracking-[0.07em] cursor-pointer select-none transition-colors hover:text-gray-700" onClick={() => handleInvSort('invoiceAmount')}>
              Inv Amt <InvSortIcon col="invoiceAmount" current={invSortKey} dir={invSortDir}/>
            </th>
            <th className="text-right px-3 py-2.5 font-semibold text-[10px] uppercase tracking-[0.07em] cursor-pointer select-none transition-colors hover:text-gray-700" onClick={() => handleInvSort('outstandingAmount')}>
              Outstanding <InvSortIcon col="outstandingAmount" current={invSortKey} dir={invSortDir}/>
            </th>
            <th className="text-center px-3 py-2.5 font-semibold text-[10px] uppercase tracking-[0.07em] cursor-pointer select-none transition-colors hover:text-gray-700" onClick={() => handleInvSort('daysOverdue')}>
              O/D Days <InvSortIcon col="daysOverdue" current={invSortKey} dir={invSortDir}/>
            </th>
            <th className="text-center px-3 py-2.5 font-semibold text-gray-500 text-[10px] uppercase tracking-[0.07em]">Status</th>
            <th className="text-center px-3 py-2.5 font-semibold text-gray-500 text-[10px] uppercase tracking-[0.07em]">Action</th>
            <th className="text-right px-3 py-2.5 font-semibold text-right text-gray-500 text-[10px] uppercase tracking-[0.07em]">Payment</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#f0efe9]">
          {loading ? (<tr><td colSpan={11} className="text-center py-12 text-gray-400">Loading…</td></tr>) : invoices.length === 0 ? (<tr><td colSpan={11} className="text-center py-12 text-gray-400">No invoices found</td></tr>) : visibleInvoices.length === 0 ? (<tr><td colSpan={11} className="text-center py-12 text-gray-400">No invoices found</td></tr>) : pageInvoices.map((inv) => (<tr key={inv.id} className="hover:bg-[#fafaf7]">
              <td className="px-3 py-2.5 font-semibold text-gray-900">{inv.customerName}</td>
              <td className="px-3 py-2.5 font-mono text-[11.5px] text-[#1b4f99] bg-blue-50/30">{inv.invoiceNumber}</td>
              <td className="px-3 py-2.5 text-left min-w-[260px]">
                <div className="font-medium text-gray-800 whitespace-normal break-words">{getInvoiceItemDescription(inv) || <span className="text-gray-400 italic">Item description unavailable</span>}</div>
                {getInvoiceItemCode(inv) && <div className="text-[10px] text-gray-500 mt-0.5">Code: {getInvoiceItemCode(inv)}</div>}
              </td>
              <td className="px-3 py-2.5 text-center text-gray-500 text-[12.5px]">{formatDate(inv.invoiceDate)}</td>
              <td className="px-3 py-2.5 text-center text-gray-500 text-[12.5px]">{formatDate(inv.dueDate)}</td>
              <td className="px-3 py-2.5 text-right text-gray-600 tabular-nums">{formatCurrency(inv.invoiceAmount)}</td>
              <td className="px-3 py-2.5 text-right font-semibold text-gray-900 tabular-nums">{formatCurrency(inv.outstandingAmount)}</td>
              <td className="px-3 py-2.5 text-center">
                {inv.daysOverdue >= 0
                ? <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${agingBadgeColor(inv.daysOverdue)}`}>{inv.daysOverdue === 0 ? '0d' : `${inv.daysOverdue}d`}</span>
                : <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-green-100 text-green-900 border border-green-300">{inv.daysOverdue}d</span>}
              </td>
              <td className="px-3 py-2.5 text-center">
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${inv.isPaid ? 'bg-green-100 text-green-700' : inv.daysOverdue >= 0 ? 'bg-red-50 text-red-700' : 'bg-blue-50 text-blue-700'}`}>
                  {inv.isPaid ? 'Paid' : inv.daysOverdue >= 0 ? 'Overdue' : 'Not Due'}
                </span>
              </td>
              <td className="px-3 py-2.5">
                <div className="flex items-center justify-center gap-0.5">
                  <ActionBtn title="Email" onClick={() => setEmailModal({ customer: { id: inv.customerId, name: inv.customerName }, invoice: inv })} icon={<svg className="w-3 h-3 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>} hoverClass="hover:bg-blue-50 hover:text-blue-600"/>
                  <ActionBtn title="WhatsApp" onClick={() => openWhatsApp({ id: inv.customerId, name: inv.customerName }, inv)} icon={<svg className="w-3 h-3 text-green-600" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>} hoverClass="hover:bg-green-50 hover:text-green-600"/>
                  <ActionBtn title="Note" onClick={() => setNoteModal({ customer: { id: inv.customerId, name: inv.customerName }, invoice: inv })} icon={<svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>} hoverClass="hover:bg-gray-100 hover:text-gray-700"/>
                </div>
              </td>
              <td className="px-3 py-2.5">
                <div className="flex items-center justify-end">
                  {!inv.isPaid ? <button type="button" onClick={() => { if (confirmMarkPaid({ invoiceNumber: inv.invoiceNumber })) handleMarkPaid(inv.id, true); }} className="rounded-md bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700">Mark Paid</button> : <span className="text-[11px] font-semibold text-emerald-700">Paid</span>}
                </div>
              </td>
            </tr>))}
        </tbody>
      </table>
      {!loading && hasMore && <div className="border-t border-[#e0ddd4] bg-white px-3 py-2 text-center">
        <button type="button" onClick={() => setVisibleCount(c => c + 50)} className="rounded-lg border border-[#c5c2ae] px-5 py-1.5 text-[11.5px] font-semibold text-[#1b4f99] hover:bg-[#f0f5fc]">
          Show more ({visibleInvoices.length - visibleCount} remaining)
        </button>
      </div>}
    </div>);
}
// ── Action Button ──────────────────────────────────────────────────────────────
function ActionBtn({ title, onClick, icon, hoverClass }) {
    return (<button title={title} onClick={onClick} className={`p-1.5 rounded-md text-gray-400 transition-colors ${hoverClass}`}>
      {icon}
    </button>);
}
