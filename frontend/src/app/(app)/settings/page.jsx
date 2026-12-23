'use client';
import { useEffect, useState, useCallback, useRef } from 'react';
import { useSession } from 'next-auth/react';
import { useSearchParams, useRouter } from 'next/navigation';
import { fetchJson, safeJson } from '@/lib/http';
import { useUnsavedWarning } from '@/hooks/useUnsavedWarning';
import { ALL_COLUMNS, getEnabledColumns, setEnabledColumns, getAllColumnDefs, extraFieldColumnId, getColumnDef, EXT_PREFIX } from '@/lib/invoiceColumns';
import { useEffectiveSession } from '@/lib/effective-session';
import { DEFAULT_TEMPLATES } from '@/lib/defaultTemplates';
import { SalesmanMultiSelect } from '@/components/settings/SalesmanMultiSelect';
import UsageLogs from '@/components/settings/UsageLogs';
import MappingTab from '@/components/settings/MappingTab';
const baseTabs = [
    { key: 'templates', label: 'Templates' },
    { key: 'users', label: 'Users' },
    { key: 'activity', label: 'Usage Logs', adminOnly: true },
    { key: 'app-access', label: 'App Access', adminOnly: true },
    { key: 'mapping', label: 'Mapping', adminOnly: true },
    { key: 'profile', label: 'My Profile' },
];
export default function SettingsPage() {
    const { data: session } = useSession();
    const searchParams = useSearchParams();
    const router = useRouter();
    const [settings, setSettings] = useState({});
    const [savedSettings, setSavedSettings] = useState({});
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [activeTab, setActiveTab] = useState(() => { const t = searchParams.get('tab'); return (t && t !== 'email') ? t : 'templates'; });
    const isDirty = JSON.stringify(settings) !== JSON.stringify(savedSettings);
    useUnsavedWarning(isDirty);
    const { effectiveUser, isImpersonating } = useEffectiveSession();
    const userRole = isImpersonating ? effectiveUser?.role : session?.user?.role;
    const isSuperAdmin = userRole === 'SUPER_ADMIN' || userRole === 'SUPERADMIN';
    const isAdmin = userRole === 'ADMIN';
    const canManageUsers = userRole === 'ADMIN' || isSuperAdmin;
    const filteredTabs = baseTabs.filter(t => !t.adminOnly || isAdmin || isSuperAdmin);
    function handleTabChange(key) {
        setActiveTab(key);
        router.replace(`/settings?tab=${key}`, { scroll: false });
    }
    useEffect(() => {
        fetchJson('/api/settings', undefined, {}).then(s => { setSettings(s); setSavedSettings(s); });
    }, []);
    async function handleSave() {
        setSaving(true);
        await fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(settings),
        });
        setSaving(false);
        setSaved(true);
        setSavedSettings(settings);
        setTimeout(() => setSaved(false), 2000);
    }
    const inp = 'w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white';
    return (<div className="flex h-full overflow-hidden settings-workspace">
      {/* Settings tabs — horizontal navigation */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        <div className="settings-tabs-bar shrink-0 border-b border-slate-200 bg-white">
          <div className="flex overflow-x-auto" role="tablist" aria-label="Settings sections">
            {filteredTabs.map((t) => (<button key={t.key} role="tab" aria-selected={activeTab === t.key} onClick={() => handleTabChange(t.key)} className={`inline-flex items-center whitespace-nowrap border-b-2 px-5 py-3.5 text-[12.5px] font-semibold transition-all ${activeTab === t.key ? 'border-[#1b4f99] text-[#1b4f99]' : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300'}`}>
              {t.label}
            </button>))}
          </div>
        </div>
      {/* Main content */}
      <main className={`settings-main flex-1 min-h-0 overflow-y-auto bg-[#f8f9fb] ${activeTab === 'users' ? 'flex flex-col p-3' : 'p-4 md:p-6'}`}>
        <div className={`settings-card mx-auto ${['users','templates','activity','app-access','mapping','profile'].includes(activeTab) ? 'max-w-none' : 'max-w-5xl'} ${activeTab === 'users' ? 'flex min-h-[420px] flex-1 flex-col' : 'space-y-4'}`}>

          {activeTab === 'company' && (<>
            <Section title="Company Information" desc="Appears in reports, email signatures, and the sidebar.">
              <Field label="Company Name">
                <input value={settings.company_name || ''} onChange={(e) => setSettings({ ...settings, company_name: e.target.value })} className={inp} placeholder="Your company name"/>
              </Field>
              <Field label="Logo">
                <p className="text-[11px] text-gray-400 mb-2">Shown in the sidebar. PNG/JPG, ideally square, under 200 KB.</p>
                <div className="flex items-center gap-3">
                  {settings.logo_url && <img src={settings.logo_url} alt="logo" className="w-10 h-10 rounded-md object-cover border border-[#e0ddd4]"/>}
                  <label className="cursor-pointer flex items-center gap-2 px-3 py-2 border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-[12.5px] text-gray-600 bg-white">
                    <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
                    {settings.logo_url ? 'Change Logo' : 'Upload Logo'}
                    <input type="file" accept="image/*" className="hidden" onChange={e => {
                const f = e.target.files?.[0];
                if (!f)
                    return;
                const reader = new FileReader();
                reader.onload = ev => setSettings({ ...settings, logo_url: ev.target?.result });
                reader.readAsDataURL(f);
            }}/>
                  </label>
                  {settings.logo_url && <button onClick={() => setSettings({ ...settings, logo_url: '' })} className="text-[12px] text-red-500 hover:text-red-700">Remove</button>}
                </div>
              </Field>
              <SaveBtn saving={saving} saved={saved} onClick={handleSave}/>
            </Section>
            {(isAdmin || isSuperAdmin) && (<Section title="Danger Zone" desc="Irreversible actions that wipe data.">
                <ResetDataSection />
              </Section>)}
            </>)}

          {activeTab === 'email' && (<Section title="Email Configuration" desc="Configure how emails are sent from the collections system.">
              <Field label="Email Provider">
                <select value={settings.email_provider || 'draft'} onChange={(e) => setSettings({ ...settings, email_provider: e.target.value })} className={inp}>
                  <option value="draft">Draft Mode (open in mail client manually)</option>
                  <option value="m365">Microsoft 365 (auto-send via Graph API)</option>
                  <option value="gmail">Gmail (auto-send via Gmail API)</option>
                </select>
              </Field>
              <Field label="From Email Address">
                <input type="email" value={settings.email_from || ''} onChange={(e) => setSettings({ ...settings, email_from: e.target.value })} className={inp} placeholder="collections@yourcompany.com"/>
                <p className="text-[11px] text-gray-400 mt-1">Used as the sender address for all outgoing emails.</p>
              </Field>

              {settings.email_provider === 'draft' && (<div className="border border-blue-200 bg-blue-50 rounded-lg p-4 space-y-3">
                  <p className="text-[12.5px] font-semibold text-blue-800">Draft Client Settings</p>
                  <Field label="How to open drafts">
                    <select value={settings.email_draft_client || 'outlook'} onChange={(e) => setSettings({ ...settings, email_draft_client: e.target.value })} className="w-full border border-blue-300 rounded-lg px-3 py-2 text-[13px] focus:outline-none bg-white">
                      <option value="outlook">Outlook Desktop (.eml)</option>
                      <option value="outlook_web">Outlook Web (compose URL)</option>
                      <option value="outlook_pwa">Outlook PWA / App (compose URL)</option>
                      <option value="gmail_web">Gmail Web (compose URL)</option>
                      <option value="other">Other (.html draft)</option>
                    </select>
                  </Field>
                  <p className="text-[11px] text-blue-700 bg-blue-100 px-3 py-2 rounded">
                    {settings.email_draft_client === 'outlook' && 'Downloads a .eml file — open in Outlook Desktop, review, and send manually.'}
                    {settings.email_draft_client === 'outlook_web' && 'Opens Outlook Web with subject/body pre-filled.'}
                    {settings.email_draft_client === 'outlook_pwa' && 'Opens Outlook PWA or desktop app with subject/body pre-filled.'}
                    {settings.email_draft_client === 'gmail_web' && 'Opens Gmail with subject/body pre-filled.'}
                    {(!settings.email_draft_client || settings.email_draft_client === 'other') && 'Downloads an .html file you can copy into any mail client.'}
                  </p>
                </div>)}

              {settings.email_provider === 'm365' && (<div className="border border-[#e0ddd4] bg-[#f4f3ef] rounded-lg p-4 space-y-3">
                  <p className="text-[12.5px] font-semibold text-gray-800">Microsoft 365 — Azure App Settings</p>
                  <p className="text-[11px] text-gray-500">Register an app in Azure AD with <code className="bg-white px-1 rounded text-[11px]">Mail.Send</code> permission. Enter credentials below.</p>
                  {[
                    { key: 'ms_tenant_id', label: 'Tenant ID', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' },
                    { key: 'ms_client_id', label: 'Client (App) ID', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' },
                    { key: 'ms_client_secret', label: 'Client Secret', placeholder: 'Your Azure App client secret', type: 'password' },
                ].map((f) => (<Field key={f.key} label={f.label}>
                      <input type={f.type || 'text'} value={settings[f.key] || ''} onChange={(e) => setSettings({ ...settings, [f.key]: e.target.value })} className={inp} placeholder={f.placeholder}/>
                    </Field>))}
                </div>)}

              {settings.email_provider === 'gmail' && (<div className="border border-[#e0ddd4] bg-[#f4f3ef] rounded-lg p-4 space-y-3">
                  <p className="text-[12.5px] font-semibold text-gray-800">Gmail — Google OAuth Settings</p>
                  <p className="text-[11px] text-gray-500">Create an OAuth 2.0 credential in Google Cloud Console with <code className="bg-white px-1 rounded text-[11px]">gmail.send</code> scope.</p>
                  <Field label="Google OAuth Client ID">
                    <input value={settings.google_client_id || ''} onChange={(e) => setSettings({ ...settings, google_client_id: e.target.value })} className={inp} placeholder="Your Google Cloud OAuth client ID"/>
                  </Field>
                </div>)}

              <SaveBtn saving={saving} saved={saved} onClick={handleSave}/>
            </Section>)}

          {activeTab === 'templates' && (<>
              <Section title="Email & WhatsApp Templates" desc="Customise message templates. Saved versions override built-in defaults.">
                <TemplatesTab />
              </Section>
              <Section title="Invoice Table Columns" desc="Control which columns appear in email and WhatsApp invoice tables. Select the fields that are most relevant for your team — only enabled columns will be shown in sent invoices.">
                <InvoiceColumnSettings />
              </Section>
            </>)}

          {activeTab === 'users' && <UsersTab />}

          {activeTab === 'mapping' && (isAdmin || isSuperAdmin) && (<Section title="Mapping" desc="Tell the system which users, and which company names, are really the same.">
              <MappingTab />
            </Section>)}
          {activeTab === 'activity' && (isAdmin || isSuperAdmin) && (<Section title="Usage Logs" desc="Per-user action summary — emails, WhatsApps, payments, time used in the app, and more.">
              <UsageLogs />
            </Section>)}
          {activeTab === 'app-access' && (isAdmin || isSuperAdmin) && (<Section title="App Access" desc="Choose which application sections each user can access.">
              <AppAccessTab currentUserId={session?.user?.id} />
            </Section>)}

          {activeTab === 'history' && (<Section title="Upload History" desc="Each outstanding invoice upload creates a snapshot. Delete or rollback uploads here.">
              <SnapshotsTab />
            </Section>)}

          {activeTab === 'sidebar' && (<Section title="Sidebar Navigation" desc="Toggle visibility of each sidebar menu item. Hidden items are removed for all users. Only you can change these settings.">
              <SidebarTab />
            </Section>)}

          {activeTab === 'manual' && (<Section title="User Manual" desc="Quick reference for each section of the application — written for Salesman accounts.">
              <ManualContent />
            </Section>)}

          {activeTab === 'profile' && (<>
              <Section title="Profile" desc="Update your personal information.">
                <ProfileEditForm />
              </Section>
              <Section title="Appearance" desc="Customize the app's visual theme.">
                <ThemeToggle />
              </Section>
              <Section title="Change Password" desc="Update your account password.">
                <ChangePasswordForm />
              </Section>
            </>)}
        </div>
      </main>
      </div>
    </div>);
}
// ── User Manual ────────────────────────────────────────────────────────────────
const MANUAL_SECTIONS = [
    {
        title: 'Dashboard', sidebarKey: 'dashboard',
        desc: 'Your main operational hub for monitoring outstanding invoices and taking action.',
        items: [
            'View your total outstanding, overdue amounts, DSO, and aging bucket breakdown.',
            'Filter invoices by Salesman to see only your assigned portfolio.',
            'Mark invoices as Paid / Unpaid using the checkbox.',
            'Send emails and WhatsApp messages directly from invoice cards.',
            'Record payment commitments (promises to pay) on any invoice.',
            'Add notes to customer accounts for internal reference.',
        ],
    },
    {
        title: 'Monitoring', sidebarKey: 'monitoring',
        desc: 'Real-time overview of all customer accounts with key metrics at a glance.',
        items: [
            'Browse the full customer list with outstanding and overdue totals.',
            'Quick-view payment patterns and follow-up status per customer.',
            'Identify accounts needing immediate attention.',
        ],
    },
    {
        title: 'Follow-ups', sidebarKey: 'follow-up',
        desc: 'Track and manage payment commitments made by customers.',
        items: [
            'View all pending, partial, broken, and fulfilled commitments.',
            'See promised amounts, due dates, and who made the commitment.',
            'Mark commitments as fulfilled or follow up on broken ones.',
        ],
    },
    {
        title: 'Customers', sidebarKey: 'customers',
        desc: 'Detailed view of each customer with their invoices, staff assignments, and commitments.',
        items: [
            'Search customers by name or invoice number.',
            'Filter by aging buckets (1-30, 31-60, 61-90, 90+ days overdue).',
            'Drill into a customer to see all invoices, payment history, and commitments.',
            'View assigned Sales Team members.',
        ],
    },
    {
        title: 'Invoices', sidebarKey: 'invoices',
        desc: 'Full invoice listing with search, sort, and bulk actions.',
        items: [
            'Search by invoice number or customer name.',
            'Filter by status: Overdue, Paid, or All.',
            'Sort by customer name, amount, due date, or days overdue.',
            'Select multiple invoices and mark them as Paid / Unpaid in bulk.',
            'View detailed invoice information including extra fields from uploads.',
        ],
    },
    {
        title: 'Payments', sidebarKey: 'payments',
        desc: 'View all payment records across your customers.',
        items: [
            'See payment amounts, dates, source (Manual / Imported / Inferred), and notes.',
            'Filter by date range and customer.',
            'Trace payments back to their original invoice.',
        ],
    },
    {
        title: 'Credit Limits', sidebarKey: 'credit-limit',
        desc: 'View and manage customer credit limits and monitor utilisation.',
        items: [
            'See each customer\'s credit limit, original limit, and current outstanding.',
            'Identify customers approaching or exceeding their limit.',
            'Update credit limits as needed.',
        ],
    },
    {
        title: 'Master Data', sidebarKey: 'upload',
        desc: 'Upload invoice files and manage directory data — the starting point for all collections activity.',
        items: [
            'Upload Excel or CSV invoice files to create/update invoices and customers.',
            'People tab: View and manage staff profiles (Sales Team).',
            'Customer tab: Assign Sales Team members to customers (SREP1, SREP2, SREP3).',
            'Uploads are stored as snapshots — you can review them in Upload History.',
        ],
    },
    {
        title: 'Automation', sidebarKey: 'automation',
        desc: 'Configure automated email rules to trigger based on invoice conditions.',
        items: [
            'Set up Due Reminders, Follow-ups, SREP 15-day, Head 20-day, and Watchlist alerts.',
            'Configure how many days overdue before each rule triggers.',
            'Each rule uses its own email template (customisable in Settings > Templates).',
            'Toggle rules on/off independently.',
        ],
    },
    {
        title: 'Forecast', sidebarKey: 'forecast',
        desc: 'Cash flow projection tool based on outstanding invoices and historical data.',
        items: [
            'View projected collections by month for the coming period.',
            'See a breakdown of overdue vs. not-yet-due amounts per month.',
            'Adjust forecast projections from Settings > My Profile.',
        ],
    },
    {
        title: 'Reports', sidebarKey: 'reports',
        desc: 'Generate downloadable reports for analysis and stakeholder communication.',
        items: [
            'Overdue Report: All unpaid invoices with days overdue.',
            'SREP Report: Grouped by Sales Team member with totals.',
            'SREP Shortage: Filter invoices flagged with shortage/deduction notes.',
            'Commitments Report: All payment commitments with status.',
            'Payments Report: All payment transactions with sources.',
            'Realisations: Payments within a custom date range.',
            'Customer Summary: Per-customer due / not-due totals.',
            'All reports can be exported or printed.',
        ],
    },
    {
        title: 'Analytics', sidebarKey: 'analytics',
        desc: 'Deep-dive analytics on aging trends and portfolio snapshots.',
        items: [
            'Aging Analysis: See outstanding distribution across aging buckets.',
            'Snapshot Comparison: Compare current data against previous upload snapshots.',
            'Track changes in outstanding amounts, overdue levels, and customer counts over time.',
        ],
    },
    {
        title: 'Settings', sidebarKey: 'settings',
        desc: 'Configure the application to suit your team\'s needs.',
        items: [
            'Company: Set your company name and logo (appears in reports and emails).',
            'Email Setup: Configure email provider (Draft Mode / Microsoft 365 / Gmail).',
            'Templates: Customise email and WhatsApp message templates with dynamic tokens.',
            'Upload History: View, label, and delete past invoice upload snapshots.',
            'My Profile: Update your name, email, username, profile photo, and password.',
            'Appearance: Toggle between Light and Dark mode.',
        ],
    },
];
function ManualContent() {
    const [visibility, setVisibility] = useState({});
    const [loaded, setLoaded] = useState(false);
    useEffect(() => {
        fetchJson('/api/settings', undefined, {}).then(s => {
            try {
                const parsed = JSON.parse(s.sidebar_visibility || '{}');
                setVisibility(parsed);
            }
            catch {
                setVisibility({});
            }
            setLoaded(true);
        });
    }, []);
    const visible = (key) => !loaded || visibility[key] !== false;
    const visibleSections = MANUAL_SECTIONS.filter(s => visible(s.sidebarKey));
    return (<div className="grid gap-3">
      {visibleSections.map((s) => (<details key={s.title} className="group bg-white border border-[#e0ddd4] rounded-xl overflow-hidden open:shadow-sm transition-shadow">
          <summary className="flex items-center gap-3 px-5 py-3.5 cursor-pointer list-none hover:bg-[#fafaf7] transition-colors">
            <span className="w-1.5 h-1.5 rounded-full bg-[#1b4f99] shrink-0"/>
            <div className="flex-1 min-w-0">
              <span className="text-[13px] font-semibold text-gray-900">{s.title}</span>
              <p className="text-[11px] text-gray-500 mt-0.5 truncate">{s.desc}</p>
            </div>
            <svg className="w-4 h-4 text-gray-400 shrink-0 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/>
            </svg>
          </summary>
          <div className="px-5 pb-4 pt-1 border-t border-[#e0ddd4]">
            <ul className="space-y-1.5">
              {s.items.map((item, i) => (<li key={i} className="flex items-start gap-2 text-[12.5px] text-gray-600">
                  <span className="text-[#1b4f99] mt-0.5 shrink-0">▸</span>
                  <span>{item}</span>
                </li>))}
            </ul>
          </div>
        </details>))}
    </div>);
}
function ThemeToggle() {
    const [theme, setTheme] = useState('light');
    useEffect(() => {
        const saved = localStorage.getItem('app_theme') || 'light';
        setTheme(saved);
        // Ensure DOM matches saved state on mount
        if (saved === 'dark')
            document.documentElement.classList.add('dark');
        else
            document.documentElement.classList.remove('dark');
    }, []);
    function apply(t) {
        setTheme(t);
        localStorage.setItem('app_theme', t);
        if (t === 'dark')
            document.documentElement.classList.add('dark');
        else
            document.documentElement.classList.remove('dark');
    }
    return (<div className="space-y-3">
      <div className="flex gap-2">
        {['light', 'dark'].map(t => (<button key={t} onClick={() => apply(t)} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg border text-[12.5px] font-medium transition-colors ${theme === t ? 'bg-[#18181b] text-white border-[#18181b]' : 'bg-white text-gray-600 border-[#c5c2ae] hover:bg-[#f4f3ef]'}`}>
            {t === 'light' ? '☀️ Light' : '🌙 Dark'}
          </button>))}
      </div>
      <p className="text-[11.5px] text-gray-400">Dark mode uses colour inversion — images and charts remain unaffected.</p>
    </div>);
}
function Section({ title, desc, children }) {
    return (<div className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">{children}</div>);
}
function Field({ label, children }) {
    return (<div>
      <label className="block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">{label}</label>
      {children}
    </div>);
}
function SaveBtn({ saving, saved, onClick }) {
    return (<div className="flex items-center gap-3 pt-1">
      <button onClick={onClick} disabled={saving} className="bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white px-5 py-2 rounded-lg text-[13px] font-medium transition-colors">
        {saving ? 'Saving…' : 'Save Settings'}
      </button>
      {saved && <span className="text-green-600 text-[13px] font-medium flex items-center gap-1"><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7"/></svg>Saved!</span>}
    </div>);
}
// ── Sidebar Tab ────────────────────────────────────────────────────────────────
const SIDEBAR_ITEMS = [
    { key: 'dashboard', label: 'Dashboard', group: 'Operations' },
    { key: 'monitoring', label: 'Monitoring', group: 'Operations' },
    { key: 'follow-up', label: 'Follow-ups', group: 'Operations' },
    { key: 'customers', label: 'Customers', group: 'Operations' },
    { key: 'invoices', label: 'Invoices', group: 'Operations' },
    { key: 'payments', label: 'Payments', group: 'Operations' },
    { key: 'reconciliation', label: 'Reconcillation', group: 'Operations' },
    { key: 'credit-limit', label: 'Credit Limits', group: 'Operations' },
    { key: 'upload', label: 'Master Data', group: 'Operations' },
    { key: 'automation', label: 'Automation', group: 'Platform' },
    { key: 'forecast', label: 'Forecast', group: 'Platform' },
    { key: 'reports', label: 'Reports', group: 'Platform' },
    { key: 'analytics', label: 'Analytics', group: 'Platform' },
    { key: 'settings', label: 'Settings', group: 'Platform' },
];
function SidebarTab() {
    const [visibility, setVisibility] = useState({});
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    useEffect(() => {
        fetchJson('/api/settings', undefined, {}).then(s => {
            try {
                const parsed = JSON.parse(s.sidebar_visibility || '{}');
                setVisibility(parsed);
            }
            catch {
                setVisibility({});
            }
        });
    }, []);
    async function toggle(key) {
        const next = { ...visibility, [key]: !visibility[key] };
        setVisibility(next);
        setSaving(true);
        await fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sidebar_visibility: JSON.stringify(next) }),
        });
        setSaving(false);
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
    }
    async function toggleAll(on) {
        const next = {};
        SIDEBAR_ITEMS.forEach(i => { next[i.key] = on; });
        setVisibility(next);
        setSaving(true);
        await fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sidebar_visibility: JSON.stringify(next) }),
        });
        setSaving(false);
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
    }
    const groups = ['Operations', 'Platform'];
    return (<div className="space-y-2">
      <div className="flex items-center gap-2 pb-2">
        <button onClick={() => toggleAll(true)} className="px-3 py-1.5 text-[11px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Enable All</button>
        <button onClick={() => toggleAll(false)} className="px-3 py-1.5 text-[11px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Disable All</button>
        {saved && <span className="text-green-600 text-[12px] font-medium">Saved!</span>}
      </div>
      <div className="space-y-4">
        {groups.map(group => (<div key={group}>
            <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-2">{group}</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {SIDEBAR_ITEMS.filter(i => i.group === group).map(item => {
                const visible = visibility[item.key] !== false;
                return (<button key={item.key} onClick={() => toggle(item.key)} className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-[12.5px] font-medium transition-colors text-left ${visible
                        ? 'bg-white border-[#c5c2ae] text-gray-800 hover:bg-[#f4f3ef]'
                        : 'bg-gray-100 border-gray-200 text-gray-400 line-through hover:bg-gray-200'}`}>
                    <span className={`w-2 h-2 rounded-full shrink-0 ${visible ? 'bg-green-500' : 'bg-gray-300'}`}/>
                    {item.label}
                  </button>);
            })}
            </div>
          </div>))}
      </div>
      <p className="text-[11px] text-gray-400 pt-2">Changes take effect immediately. SUPER_ADMIN always sees all items regardless of these settings.</p>
    </div>);
}
// ── Users Tab ─────────────────────────────────────────────────────────────────
const STAFF_ROLES = new Set(['SALESMAN']);
// The Users table has two groups: SYSTEM USERS (Superadmin, Admin) and STAFF ACCOUNTS (Salesman, Accountant).
const GROUP_OF = (role) => (role === 'SALESMAN' || role === 'ACCOUNTANT' ? 'STAFF ACCOUNTS' : 'SYSTEM USERS');
const ROLE_ORDER = ['SUPER_ADMIN', 'SUPERADMIN', 'ADMIN', 'SALESMAN', 'ACCOUNTANT'];
const roleRank = (role) => { const i = ROLE_ORDER.indexOf(role); return i < 0 ? ROLE_ORDER.length : i; };
const TAB_ACCESS_ITEMS = [
    { key: 'dashboard', label: 'Dashboard' },
    { key: 'follow-up', label: 'Follow-ups' },
    { key: 'forecast', label: 'Forecast' },
    { key: 'reconciliation', label: 'Reconcillation' },
    { key: 'discounting-option', label: 'Discounting Option' },
    { key: 'payments', label: 'Payments' },
    { key: 'invoices', label: 'Invoices' },
    { key: 'credit-limit', label: 'Credit Limit' },
    { key: 'upload', label: 'Master Data' },
    { key: 'sales', label: 'Offers' },
    { key: 'settings', label: 'Settings' },
];
function UsersTab() {
    const [users, setUsers] = useState([]);
    const [showForm, setShowForm] = useState(false);
    const [form, setForm] = useState({ name: '', username: '', email: '', password: '', role: 'COLLECTION_AGENT' });
    const [saving, setSaving] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(null);
    const [editingUser, setEditingUser] = useState(null);
    const [editForm, setEditForm] = useState({ name: '', username: '', alias: '', email: '', role: '' });
    const [accessUser, setAccessUser] = useState(null);
    const [accessTabs, setAccessTabs] = useState({});
    const [accessLoading, setAccessLoading] = useState(false);
    const [accessSaving, setAccessSaving] = useState(false);
    const [accessError, setAccessError] = useState('');
    const [showRoleInfo, setShowRoleInfo] = useState(false);
    const [syncingStaff, setSyncingStaff] = useState(false);
    const [syncResult, setSyncResult] = useState(null);
    const infoRef = useRef(null);
    const [showInactive, setShowInactive] = useState(false);
    const [search, setSearch] = useState('');
    const [group, setGroup] = useState('ALL');
    const listed = users.filter((u) => showInactive || u.isActive !== false);
    const needle = search.trim().toLowerCase();
    const filteredUsers = listed.filter((u) => (group === 'ALL' || GROUP_OF(u.role) === group)
        && (!needle || [u.name, u.username, u.alias, u.email, u.role.replace(/_/g, ' ')].some((v) => String(v || '').toLowerCase().includes(needle)))).sort((a, b) => (GROUP_OF(a.role) === GROUP_OF(b.role) ? 0 : GROUP_OF(a.role) === 'SYSTEM USERS' ? -1 : 1) || roleRank(a.role) - roleRank(b.role) || String(a.name || a.username || '').localeCompare(String(b.name || b.username || '')));
    const loadUsers = useCallback(() => {
        fetchJson('/api/users?tab=all', undefined, []).then(setUsers);
    }, []);
    useEffect(() => { loadUsers(); }, [loadUsers]);
    // Salesman mapping (Staff Accounts only): which salesmen's invoices,
    // forecast and companies each staff login can see. Keyed by login id.
    const [mappingsByUser, setMappingsByUser] = useState({});
    const [savingMappingFor, setSavingMappingFor] = useState('');
    const loadMappings = useCallback(() => {
        fetchJson('/api/users/mappings', { cache: 'no-store' }, []).then((rows) => {
            const next = {};
            (Array.isArray(rows) ? rows : []).forEach((r) => {
                next[r.userId] = {
                    reportingToId: r.reportingToId || null,
                    mappedSalesmenIds: Array.isArray(r.mappedSalesmenIds) ? r.mappedSalesmenIds : [],
                };
            });
            setMappingsByUser(next);
        });
    }, []);
    // Map OS: the OS-sheet Salesman entries, and which entries each login may see (ticked by an administrator).
    const [osLabels, setOsLabels] = useState([]);
    const [osMap, setOsMap] = useState({});
    const [savingOsFor, setSavingOsFor] = useState('');
    const loadOs = useCallback(() => {
        fetchJson('/api/users/os-salesmen', { cache: 'no-store' }, { labels: [], map: {} }).then((d) => {
            setOsLabels(Array.isArray(d.labels) ? d.labels : []);
            setOsMap(d.map && typeof d.map === 'object' ? d.map : {});
        });
    }, []);
    useEffect(() => { loadMappings(); loadOs(); }, [loadMappings, loadOs]);
    async function saveOsMap(target, labels) {
        const previous = osMap[target.id] || [];
        setOsMap((cur) => ({ ...cur, [target.id]: labels }));
        setSavingOsFor(target.id);
        const res = await fetch('/api/users/os-salesmen', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: target.id, labels }) });
        const data = await safeJson(res, {});
        setSavingOsFor('');
        if (!res.ok) {
            setOsMap((cur) => ({ ...cur, [target.id]: previous }));
            alert(data.detail || data.error || 'Failed to save Map OS');
        }
    }
    const osOptions = osLabels.map((x) => ({ value: x.label, label: `${x.label}${x.kind === 'broker' ? ' (broker)' : x.kind === 'in-house' ? ' (in-house)' : ''}` }));
    // Every salesman login except the row itself. Inactive (left/on leave)
    // salesmen stay selectable, because that is the handover case.
    function salesmanOptionsFor(self) {
        return users
            .filter((x) => x.role === 'SALESMAN' && x.id !== self.id)
            .map((x) => ({
                value: x.id,
                label: `${x.alias || x.name || x.username || 'Unnamed'}${x.isActive ? '' : ' (inactive)'}`,
            }));
    }
    async function saveSalesmanMapping(target, nextIds) {
        const previous = mappingsByUser[target.id] || { reportingToId: null, mappedSalesmenIds: [] };
        setMappingsByUser((cur) => ({ ...cur, [target.id]: { ...previous, mappedSalesmenIds: nextIds } }));
        setSavingMappingFor(target.id);
        // reportingToId is sent back unchanged: the server clears it when omitted.
        const res = await fetch('/api/users/mappings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: target.id, reportingToId: previous.reportingToId, mappedSalesmenIds: nextIds }),
        });
        const data = await safeJson(res, {});
        setSavingMappingFor('');
        if (!res.ok) {
            setMappingsByUser((cur) => ({ ...cur, [target.id]: previous }));
            alert(data.detail || data.error || 'Failed to save salesman mapping');
        }
    }
    useEffect(() => {
        function handleClick(e) {
            if (infoRef.current && !infoRef.current.contains(e.target)) {
                setShowRoleInfo(false);
            }
        }
        if (showRoleInfo)
            document.addEventListener('mousedown', handleClick);
        return () => document.removeEventListener('mousedown', handleClick);
    }, [showRoleInfo]);
    async function createUser() {
        setSaving(true);
        const res = await fetch('/api/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
        const data = await safeJson(res, {});
        setSaving(false);
        if (res.ok) {
            setShowForm(false);
            setForm({ name: '', username: '', email: '', password: '', role: 'COLLECTION_AGENT' });
            loadUsers();
            if (data.clipboardMessage) {
                await navigator.clipboard.writeText(data.clipboardMessage);
                alert('User created! Instructions copied to clipboard.');
            }
        }
        else
            alert(data.detail || data.error || 'Failed to create user');
    }
    async function deleteUser(id) {
        // A Super Admin removes the user from the whole system; an Admin deactivates the login.
        const res = await fetch(`/api/users?id=${id}${canManageAll ? '&permanent=true' : ''}`, { method: 'DELETE' });
        const data = await safeJson(res, {});
        if (data.error || data.detail || !res.ok) {
            alert(data.error || data.detail || 'The user could not be removed');
            return;
        }
        setConfirmDelete(null);
        loadUsers();
    }
    async function toggleActive(user) {
        const res = await fetch('/api/users', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: user.id, isActive: !user.isActive }),
        });
        if (res.ok)
            loadUsers();
    }
    function startEdit(user) {
        setEditingUser(user);
        setEditForm({ name: user.name || '', username: user.username || '', alias: user.alias || '', email: user.email, role: user.role });
    }
    async function saveEdit() {
        if (!editingUser)
            return;
        setSaving(true);
        const res = await fetch('/api/users', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: editingUser.id, ...editForm }),
        });
        const data = await safeJson(res, {});
        setSaving(false);
        if (res.ok) {
            setEditingUser(null);
            loadUsers();
            if (data.clipboardMessage) {
                await navigator.clipboard.writeText(data.clipboardMessage);
                alert('User updated! Instructions copied to clipboard.');
            }
        }
        else
            alert(data.detail || data.error || 'Failed to update user');
    }
    async function resetPassword(userId) {
        const newPwd = prompt('Enter new password:');
        if (!newPwd)
            return;
        setSaving(true);
        const res = await fetch('/api/users', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: userId, newPassword: newPwd }),
        });
        const data = await safeJson(res, {});
        setSaving(false);
        if (res.ok && data.clipboardMessage) {
            await navigator.clipboard.writeText(data.clipboardMessage);
            alert('Password reset! Instructions copied to clipboard.');
        }
    }
    const { data: session } = useSession();
    const { effectiveUser, isImpersonating } = useEffectiveSession();
    const userRole = isImpersonating ? effectiveUser?.role : session?.user?.role;
    const canManageAll = userRole === 'SUPER_ADMIN' || userRole === 'SUPERADMIN';
    const actorId = isImpersonating ? effectiveUser?.id : session?.user?.id;
    const canManageAccessFor = (target) => !!target && target.role !== 'SUPER_ADMIN' && target.role !== 'SUPERADMIN' && target.id !== actorId &&
        (canManageAll || (userRole === 'ADMIN' && target.createdById === actorId));
    async function openTabAccess(target) {
        setAccessUser(target);
        setAccessTabs({});
        setAccessLoading(true);
        setAccessError('');
        try {
            const res = await fetch(`/api/users/${encodeURIComponent(target.id)}/tab-access`, { cache: 'no-store' });
            const data = await safeJson(res, {});
            if (!res.ok) throw new Error(data.detail || data.error || 'Unable to load tab access');
            setAccessTabs(data.tabs || {});
        }
        catch (error) {
            setAccessError(error.message || 'Unable to load tab access');
        }
        finally {
            setAccessLoading(false);
        }
    }
    async function saveTabAccess() {
        if (!accessUser) return;
        setAccessSaving(true);
        setAccessError('');
        try {
            const res = await fetch(`/api/users/${encodeURIComponent(accessUser.id)}/tab-access`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tabs: accessTabs }),
            });
            const data = await safeJson(res, {});
            if (!res.ok) throw new Error(data.detail || data.error || 'Unable to save tab access');
            setAccessTabs(data.tabs || accessTabs);
            setAccessUser(null);
            loadUsers();
        }
        catch (error) {
            setAccessError(error.message || 'Unable to save tab access');
        }
        finally {
            setAccessSaving(false);
        }
    }
    const roles = canManageAll
        ? ['SUPER_ADMIN', 'ADMIN', 'SALESMAN', 'ACCOUNTANT', 'USER', 'COLLECTION_HEAD', 'COLLECTION_AGENT', 'SALES_REP', 'OPS_HEAD']
        : ['SALESMAN', 'ACCOUNTANT', 'USER', 'COLLECTION_HEAD', 'COLLECTION_AGENT', 'SALES_REP', 'OPS_HEAD'];
    const inp = 'w-full border border-[#c5c2ae] rounded-lg px-3 py-1.5 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99]';
    const chips = [['ALL', 'All'], ['SYSTEM USERS', 'System'], ['STAFF ACCOUNTS', 'Staff']];
    const th = 'border-b border-[#e0e4ec] bg-[#f6f8fb] px-2.5 py-2.5 text-left text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-500';
    return (<div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* One table: SYSTEM USERS and STAFF ACCOUNTS */}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, username, email or role" aria-label="Search users"
          className="h-9 w-full max-w-[280px] rounded-lg border border-[#d5d9e2] bg-white px-3 text-[12.5px] focus:border-[#1b4f99] focus:outline-none"/>
        <div className="flex rounded-lg bg-[#eef1f6] p-0.5" role="group" aria-label="Show">
          {chips.map(([key, label]) => (<button key={key} type="button" aria-pressed={group === key} onClick={() => setGroup(key)}
            className={`h-8 rounded-md px-3 text-[12px] font-semibold ${group === key ? 'bg-white text-[#00072D] shadow-sm' : 'text-gray-500 hover:text-gray-800'}`}>
            {label} <span className="font-normal text-gray-400">{key === 'ALL' ? listed.length : listed.filter((u) => GROUP_OF(u.role) === key).length}</span>
          </button>))}
        </div>
        <label className="ml-1 flex cursor-pointer items-center gap-1.5 text-[12px] text-gray-600"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} className="h-3.5 w-3.5 accent-[#1b4f99]"/>Show inactive ({users.filter((u) => u.isActive === false).length})</label>
        <div className="flex-1"/>
        <button onClick={() => setShowForm(true)} className="flex h-9 items-center gap-1.5 rounded-lg bg-[#18181b] px-4 text-[12.5px] font-medium text-white hover:bg-[#2d2c28]">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/></svg>
          Add User
        </button>
      </div>


      {syncResult && <div className="text-[12px] text-green-700 bg-green-50 border border-green-200 rounded-lg px-3 py-2">{syncResult}</div>}

      {showForm && (<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setShowForm(false)}>
          <div role="dialog" aria-label="New user" className="max-h-full w-full max-w-md space-y-3 overflow-y-auto rounded-xl border border-[#e0ddd4] bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
          <p className="font-semibold text-gray-900 text-[13px]">New User</p>
          {[{ key: 'name', label: 'Full Name', type: 'text' }, { key: 'username', label: 'Username (for login)', type: 'text' }, { key: 'email', label: 'Email', type: 'text' }, { key: 'password', label: 'Password', type: 'password' }].map((f) => (<div key={f.key}>
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1">{f.label}</label>
              <input type={f.type} value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: f.key === 'email' ? e.target.value.toLowerCase() : e.target.value })} className={inp} autoCapitalize="none" autoCorrect="off" spellCheck="false" style={f.key === 'email' ? { textTransform: 'lowercase' } : undefined}/>
            </div>))}
          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1">Role</label>
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className={inp}>
              {roles.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
            </select>
          </div>
          <div className="flex gap-2">
            <button onClick={() => setShowForm(false)} className="px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-white text-gray-600">Cancel</button>
            <button onClick={createUser} disabled={saving} className="px-4 py-1.5 bg-[#1b4f99] text-white text-[12px] rounded-lg disabled:opacity-60">
              {saving ? 'Creating…' : 'Create User'}
            </button>
          </div>
          </div>
        </div>)}

      {/* Edit User Modal */}
      {editingUser && (<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setEditingUser(null)}>
          <div className="bg-white rounded-xl border border-[#e0ddd4] shadow-xl p-5 w-full max-w-md mx-4 space-y-3" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 border-b border-[#f0efe9] pb-3">
              <div className="min-w-0">
                <p className="font-semibold text-gray-900 text-[13px]">Edit User</p>
                <p className="text-[11.5px] text-gray-500 truncate">{editingUser.email}</p>
              </div>
              <div className="flex gap-2 shrink-0">
                <button onClick={() => setEditingUser(null)} className="px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Cancel</button>
                <button onClick={saveEdit} disabled={saving} className="px-4 py-1.5 bg-[#1b4f99] text-white text-[12px] rounded-lg disabled:opacity-60">
                  {saving ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </div>
            {[{ key: 'name', label: 'Full Name', type: 'text' }, { key: 'username', label: 'Username', type: 'text' }, { key: 'alias', label: 'Alias', type: 'text' }, { key: 'email', label: 'Email', type: 'text' }].map((f) => {
                const isStaff = STAFF_ROLES.has(editingUser.role);
                const isAliasLocked = f.key === 'alias' && isStaff;
                const isOtherFieldLocked = !canManageAll && isStaff && f.key !== 'alias';
                const disabled = isAliasLocked || isOtherFieldLocked;
                const title = disabled && f.key === 'alias' ? 'Locked — staff alias holds the salesman name exactly as it appears in the upload file, used to uniquely map this login to a salesman' : undefined;
                return (<div key={f.key}>
                  <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1">{f.label}</label>
                  <input type={f.type} value={editForm[f.key]} disabled={disabled} title={title} onChange={(e) => setEditForm({ ...editForm, [f.key]: f.key === 'email' ? e.target.value.toLowerCase() : e.target.value })} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white disabled:cursor-not-allowed disabled:opacity-60" autoCapitalize="none" autoCorrect="off" spellCheck="false" style={f.key === 'email' ? { textTransform: 'lowercase' } : undefined}/>
                </div>);
            })}
            {!canManageAll && (<div>
                <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1">Alias</label>
                <input type="text" value={editForm.alias} disabled={STAFF_ROLES.has(editingUser.role)} title={STAFF_ROLES.has(editingUser.role) ? 'Locked — staff alias holds the salesman name exactly as it appears in the upload file, used to uniquely map this login to a salesman' : undefined} onChange={(e) => setEditForm({ ...editForm, alias: e.target.value })} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white disabled:cursor-not-allowed disabled:opacity-60"/>
              </div>)}
            <div>
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1">Role</label>
              <select value={editForm.role} onChange={(e) => setEditForm({ ...editForm, role: e.target.value })} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white">
                {roles.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
              </select>
            </div>
          </div>
        </div>)}

      {accessUser && (<div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => !accessSaving && setAccessUser(null)}>
          <div className="w-full max-w-lg rounded-xl border border-[#e0ddd4] bg-white p-5 shadow-xl space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[14px] font-semibold text-gray-900">Tab Access</p>
                <p className="mt-1 text-[12px] text-gray-500">Choose the sections visible to {accessUser.name || accessUser.username || accessUser.email}.</p>
              </div>
              <button onClick={() => setAccessUser(null)} disabled={accessSaving} className="text-gray-400 hover:text-gray-700 text-xl leading-none" aria-label="Close">×</button>
            </div>
            {accessLoading ? <div className="py-8 text-center text-[12px] text-gray-500">Loading permissions…</div> : <>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] text-gray-500">Enabled sections appear in the user’s sidebar. Disabled sections are blocked by the page and their protected API areas.</p>
                  <div className="flex gap-2 shrink-0">
                    <button onClick={() => setAccessTabs(Object.fromEntries(TAB_ACCESS_ITEMS.map(item => [item.key, true])))} className="text-[10.5px] font-medium text-blue-700 hover:underline">Select all</button>
                    <button onClick={() => setAccessTabs(Object.fromEntries(TAB_ACCESS_ITEMS.map(item => [item.key, false])))} className="text-[10.5px] font-medium text-gray-500 hover:underline">Clear</button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-lg border border-[#e7e4dc] bg-[#fafaf7] p-3">
                  {TAB_ACCESS_ITEMS.map(item => (<label key={item.key} className="flex items-center gap-2.5 rounded-md px-2 py-2 text-[12.5px] text-gray-700 hover:bg-white cursor-pointer">
                      <input type="checkbox" checked={accessTabs[item.key] === true} onChange={e => setAccessTabs(current => ({ ...current, [item.key]: e.target.checked }))} className="h-4 w-4 accent-[#1b4f99]"/>
                      <span>{item.label}</span>
                    </label>))}
                </div>
              </>}
            {accessError && <p className="rounded-lg bg-red-50 px-3 py-2 text-[11.5px] text-red-700">{accessError}</p>}
            <div className="flex justify-end gap-2 border-t border-[#f0efe9] pt-3">
              <button onClick={() => setAccessUser(null)} disabled={accessSaving} className="px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg text-gray-600 disabled:opacity-50">Cancel</button>
              <button onClick={saveTabAccess} disabled={accessLoading || accessSaving || (!!accessError && Object.keys(accessTabs).length === 0)} className="px-4 py-1.5 text-[12px] bg-[#1b4f99] text-white rounded-lg disabled:opacity-50">{accessSaving ? 'Saving…' : 'Save Access'}</button>
            </div>
          </div>
        </div>)}

      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-[#e0e4ec] bg-white">
        <table className="w-full min-w-[900px] text-[12px]">
          <thead className="sticky top-0 z-20">
            <tr>
              {['User', 'Email', 'Role', 'Status', 'Mapped Salesmen', 'Map OS', 'Actions'].map((h) => (<th key={h} className={`${th} ${h === 'Actions' ? '!text-right' : ''}`}>{h}</th>))}
            </tr>
          </thead>
          <tbody>
            {filteredUsers.length === 0 ? (<tr>
                <td colSpan={7} className="px-4 py-10 text-center text-[13px] text-gray-400">
                  {users.length ? 'No users match.' : 'No users found. Use "Add User" to create one.'}
                </td>
              </tr>) : filteredUsers.flatMap((u, i) => [(i === 0 || GROUP_OF(filteredUsers[i - 1].role) !== GROUP_OF(u.role)) ? (<tr key={`g-${u.id}`}><td colSpan={7} className="border-b border-[#e0e4ec] bg-[#eef1f6] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.08em] text-gray-500">{GROUP_OF(u.role)}</td></tr>) : null, (<tr key={u.id} className={confirmDelete === u.id ? 'bg-red-50' : 'hover:bg-[#f8faff]'}>
                <td className="border-b border-[#eef0f4] px-2.5 py-1.5">
                  <div className="flex items-center gap-2.5">
                    <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-[11px] font-bold ${u.isActive ? 'bg-[#e8eefb] text-[#1b4f99]' : 'bg-gray-100 text-gray-400'}`} aria-hidden="true">{initialsOf(u.name || u.username)}</span>
                    <span className="min-w-0">
                      <span className="block whitespace-nowrap font-semibold text-gray-900">{u.name || '–'}</span>
                      <span className="block whitespace-nowrap text-[11px] text-gray-400">{u.username || '–'}{u.alias && u.alias !== u.name ? ` · alias ${u.alias}` : ''}</span>
                    </span>
                  </div>
                </td>
                <td className="max-w-[190px] truncate border-b border-[#eef0f4] px-2.5 py-1.5 text-gray-500" title={u.email}>{u.email || '–'}</td>
                <td className="whitespace-nowrap border-b border-[#eef0f4] px-2.5 py-1.5">
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${roleLook(u.role)}`}>{u.role.replace(/_/g, ' ')}</span>
                </td>
                <td className="whitespace-nowrap border-b border-[#eef0f4] px-2.5 py-1.5">
                  <span className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${u.isActive ? 'text-green-700' : 'text-gray-400'}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${u.isActive ? 'bg-green-500' : 'bg-gray-300'}`}/>{u.isActive ? 'Active' : 'Inactive'}
                  </span>
                </td>
                <td className="w-[156px] border-b border-[#eef0f4] px-2.5 py-1.5">
                  {u.role === 'SALESMAN' ? <SalesmanMultiSelect options={salesmanOptionsFor(u)} selected={mappingsByUser[u.id]?.mappedSalesmenIds || []} onChange={(ids) => saveSalesmanMapping(u, ids)} disabled={savingMappingFor === u.id}/> : <span className="text-gray-300">–</span>}
                </td>
                <td className="w-[156px] border-b border-[#eef0f4] px-2.5 py-1.5">
                  {u.role === 'SALESMAN' ? <SalesmanMultiSelect options={osOptions} selected={osMap[u.id] || []} onChange={(labels) => saveOsMap(u, labels)} disabled={savingOsFor === u.id}/> : <span className="whitespace-nowrap text-[11px] text-gray-400">{GROUP_OF(u.role) === 'SYSTEM USERS' ? 'Sees all' : 'Not needed'}</span>}
                </td>
                <td className="whitespace-nowrap border-b border-[#eef0f4] px-2.5 py-1.5 text-right">
                  {confirmDelete === u.id ? (<div className="flex flex-nowrap items-center justify-end gap-1.5">
                      <span className="mr-1 text-[11px] text-red-700">{canManageAll ? 'Delete from the whole system?' : 'Deactivate this login?'}</span>
                      <button onClick={() => setConfirmDelete(null)} className="rounded-md border border-gray-300 bg-white px-2.5 py-1 text-[11px] text-gray-600">Cancel</button>
                      <button onClick={() => deleteUser(u.id)} className="rounded-md bg-red-600 px-2.5 py-1 text-[11px] text-white">{canManageAll ? 'Delete forever' : 'Deactivate'}</button>
                    </div>) : (<div className="flex flex-nowrap items-center justify-end gap-0.5">
                      <RowAction icon="edit" label="Edit user" onClick={() => startEdit(u)}/>
                      <RowAction icon="key" label="Reset password" onClick={() => resetPassword(u.id)}/>
                      {canManageAccessFor(u) ? <RowAction icon="tabs" label="Choose sidebar tabs" onClick={() => openTabAccess(u)}/> : <span className="w-7"/>}
                      {canManageAll && <RowAction icon="eye" label="View as this user" onClick={async () => {
                        await fetch('/api/auth/impersonate', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ userId: u.id }),
                        });
                        window.location.href = '/dashboard';
                    }}/>}
                      <RowAction icon="trash" danger label={canManageAll ? 'Delete user' : 'Deactivate login'} onClick={() => setConfirmDelete(u.id)}/>
                    </div>)}
                </td>
              </tr>)])}
          </tbody>
        </table>
      </div>
    </div>);
}
const initialsOf = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
const roleLook = (role) => (role === 'SUPER_ADMIN' || role === 'SUPERADMIN' ? 'border-violet-100 bg-violet-50 text-violet-700'
    : role === 'ADMIN' ? 'border-blue-100 bg-blue-50 text-blue-700'
    : role === 'SALESMAN' ? 'border-amber-100 bg-amber-50 text-amber-800' : 'border-slate-200 bg-slate-50 text-slate-600');
const ACTION_PATHS = {
    edit: 'M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4zM13.5 6.5l4 4',
    key: 'M14 10a4 4 0 1 0-3.9-3.1L3 14v4h4v-2h2v-2h2l1.1-1.1A4 4 0 0 0 14 10zM15 6.5h.01',
    tabs: 'M4 5h16v14H4zM9 5v14',
    eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
};
function RowAction({ icon, label, onClick, danger }) {
    return (<button type="button" onClick={onClick} title={label} aria-label={label}
      className={`grid h-7 w-7 place-items-center rounded-md text-gray-500 ${danger ? 'hover:bg-red-50 hover:text-red-600' : 'hover:bg-[#e8eefb] hover:text-[#1b4f99]'}`}>
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ACTION_PATHS[icon]}/></svg>
    </button>);
}
// ── App Access Tab ────────────────────────────────────────────────────────────
const APP_ACCESS_COLUMNS = [
  ['dashboard','Dashboard'],['sales','Offers'],['reconciliation','Reconciliation'],['forecast','Forecast'],
  ['discounting-option','Discounting'],['payments','Payments'],['credit-limit','Credit Limits'],['settings','Settings'],
];
function AppAccessTab({ currentUserId }) {
  const [users, setUsers] = useState([]);
  const [permissions, setPermissions] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  const [department, setDepartment] = useState('');
  const [departmentTabs, setDepartmentTabs] = useState({});
  const [departmentSaving, setDepartmentSaving] = useState(false);
  const FIXED_DEPTS = ['Admin', 'Accounts', 'Sales', 'General'];
  const dynamicDepts = [...new Set(users.map(u => u.department || u.departmentName || 'General'))];
  const departments = [...new Set([...FIXED_DEPTS, ...dynamicDepts])].sort();
  const departmentUsers = users.filter(u => (u.department || u.departmentName || 'General') === department && !['SUPER_ADMIN','SUPERADMIN'].includes(u.role));
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await fetch('/api/users/app-access', { cache: 'no-store' });
      if (!response.ok) throw new Error('Unable to load users');
      const list = await response.json();
      setUsers(Array.isArray(list) ? list : []);
      const values = {};
      await Promise.all((Array.isArray(list) ? list : []).map(async u => {
        if (u.role === 'SUPER_ADMIN' || u.role === 'SUPERADMIN') {
          values[u.id] = Object.fromEntries(APP_ACCESS_COLUMNS.map(([key]) => [key, true]));
          return;
        }
        const res = await fetch(`/api/users/${u.id}/tab-access`, { cache: 'no-store' });
        if (res.ok) values[u.id] = (await res.json()).tabs || {};
      }));
      setPermissions(values);
    } catch (e) { setError(e.message || 'Unable to load access settings'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  async function save(user) {
    setSaving(user.id); setError('');
    try {
      const res = await fetch(`/api/users/${user.id}/tab-access`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabs: permissions[user.id] || {} }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Could not save app access');
    } catch (e) { setError(e.message || 'Could not save app access'); }
    finally { setSaving(''); }
  }
  function setCell(uid, key, value) {
    setPermissions(prev => ({ ...prev, [uid]: { ...(prev[uid] || {}), [key]: value } }));
  }
  const [accessMode, setAccessMode] = useState('user');
  return <div className="space-y-3">
    <div className="flex items-center gap-2 flex-wrap">
      <div className="flex rounded-lg border border-[#c5c2ae] overflow-hidden text-[12px]">
        <button onClick={() => setAccessMode('user')} className={`px-4 py-2 font-semibold transition-colors ${accessMode==='user' ? 'bg-[#1b4f99] text-white' : 'bg-white text-gray-600 hover:bg-[#f4f3ef]'}`}>By User</button>
        <button onClick={() => setAccessMode('dept')} className={`px-4 py-2 font-semibold transition-colors border-l border-[#c5c2ae] ${accessMode==='dept' ? 'bg-[#1b4f99] text-white' : 'bg-white text-gray-600 hover:bg-[#f4f3ef]'}`}>By Department</button>
      </div>
      <div className="flex-1"/>
      <button onClick={load} className="px-3 py-1.5 border rounded-lg text-[11px] border-[#c5c2ae] text-gray-600 hover:bg-[#f4f3ef]">Refresh</button>
    </div>
    {error && <p className="text-[12px] text-red-600 bg-red-50 rounded p-2">{error}</p>}
    {accessMode === 'dept' && <div className="space-y-3 rounded-xl border border-[#e0ddd4] bg-[#fafaf8] p-4">
      <p className="text-[11px] text-gray-500">Choose a department and set which apps everyone in it can access.</p>
      <div className="flex items-center gap-2">
        <select className="rounded-lg border border-[#c5c2ae] bg-white px-3 py-2 text-[12px]" value={department} onChange={e => { setDepartment(e.target.value); setDepartmentTabs({}); }}><option value="">Choose department…</option>{departments.map(d => <option key={d} value={d}>{d}</option>)}</select>
        {department && <span className="text-[11px] text-gray-500">{departmentUsers.length} users</span>}
      </div>
      {department && <>
        <div className="flex flex-wrap gap-x-5 gap-y-3 rounded-lg bg-white border border-[#e0ddd4] p-3">
          {APP_ACCESS_COLUMNS.map(([key,label]) => <label key={key} className="flex items-center gap-2 text-[12px] text-gray-700 cursor-pointer"><input type="checkbox" className="h-3.5 w-3.5 accent-[#1b4f99]" checked={departmentTabs[key] === true} onChange={e => setDepartmentTabs(v => ({...v,[key]:e.target.checked}))}/>{label}</label>)}
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-gray-500">Applies to all {departmentUsers.length} non-superadmin users in <b>{department}</b></span>
          <button disabled={!departmentUsers.length || departmentSaving} onClick={async () => { setDepartmentSaving(true); setError(''); try { const results = await Promise.all(departmentUsers.map(u => fetch(`/api/users/${u.id}/tab-access`, {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({tabs:departmentTabs})}))); const bad = results.find(r => !r.ok); if (bad) throw new Error('Some department permissions could not be saved.'); await load(); } catch(e) { setError(e.message); } finally { setDepartmentSaving(false); } }} className="rounded-lg bg-[#1b4f99] px-4 py-2 text-[12px] font-semibold text-white disabled:opacity-50">{departmentSaving ? 'Applying…' : 'Apply to department'}</button>
        </div>
      </>}
    </div>}
    {accessMode === 'user' && <div className="border border-[#e0ddd4] rounded-xl overflow-auto max-h-[65vh]">
      <table className="min-w-[1000px] w-full text-[11px]">
        <thead className="sticky top-0 bg-[#f0efe9] z-10"><tr><th className="text-left px-3 py-3 min-w-[200px]">User</th>{APP_ACCESS_COLUMNS.map(([key,label]) => <th key={key} className="px-2 py-3 text-center">{label}</th>)}<th className="px-3 py-3">Save</th></tr></thead>
        <tbody className="divide-y divide-gray-100">
          {loading ? <tr><td colSpan={APP_ACCESS_COLUMNS.length+2} className="text-center py-8 text-gray-400">Loading users…</td></tr> :
            users.map(u => {
              const fixed = ['SUPER_ADMIN','SUPERADMIN'].includes(u.role);
              const isSelf = currentUserId && u.id === currentUserId;
              return <tr key={u.id} className="hover:bg-gray-50">
                <td className="px-3 py-2"><div className="font-medium text-gray-800">{u.name || u.username || u.email}</div><div className="text-[10px] text-gray-400">{u.role} · {u.department || u.departmentName || 'General'}</div></td>
                {APP_ACCESS_COLUMNS.map(([key]) => <td key={key} className="px-2 py-2 text-center"><input type="checkbox" checked={fixed || !!permissions[u.id]?.[key]} disabled={fixed || isSelf} onChange={e => setCell(u.id,key,e.target.checked)} /></td>)}
                <td className="px-3 py-2 text-center"><button disabled={fixed || isSelf || saving===u.id} onClick={() => save(u)} className="px-2.5 py-1 rounded bg-[#1b4f99] text-white disabled:opacity-40">{fixed ? 'Full access' : isSelf ? 'Your account' : saving===u.id ? 'Saving…' : 'Save'}</button></td>
              </tr>;
            })}
          {!loading && !users.length && <tr><td colSpan={APP_ACCESS_COLUMNS.length+2} className="text-center py-8 text-gray-400">No users found.</td></tr>}
        </tbody>
      </table>
    </div>}
  </div>;
}
// ── Usage Logs Tab ────────────────────────────────────────────────────────────
const ACTION_TYPE_LABELS = {
    LOGIN: 'Logins',
    EMAIL_GENERATED: 'Email',
    EMAIL_SENT: 'Emails Sent',
    WHATSAPP_SENT: 'WhatsApp',
    WHATSASS_SENT: 'WhatsApp',
    PAYMENT_RECORDED: 'Payment',
    COMMITMENT_RECORDED: 'Commitment',
    NOTE_ADDED: 'Note',
    MARKED_PAID: 'Marked Paid',
    MARKED_UNPAID: 'Marked Unpaid',
    SNOOZED: 'Snoozed',
    UNSNOOZED: 'Unsnoozed',
    CUSTOMER_MERGED: 'Merge',
    AUTO_EMAIL_DUE: 'Auto Email',
    AUTO_EMAIL_FOLLOWUP: 'Auto Email',
    AUTO_EMAIL_SREP15: 'Auto Email',
    AUTO_EMAIL_HEAD20: 'Auto Email',
    AUTO_EMAIL_WATCHLIST: 'Auto Email',
};
const ACTION_TYPE_COLORS = {
    LOGIN: 'bg-slate-100 text-slate-700',
    EMAIL_GENERATED: 'bg-blue-50 text-blue-700',
    EMAIL_SENT: 'bg-indigo-50 text-indigo-700',
    WHATSAPP_SENT: 'bg-green-50 text-green-700',
    WHATSASS_SENT: 'bg-green-50 text-green-700',
    PAYMENT_RECORDED: 'bg-emerald-50 text-emerald-700',
    COMMITMENT_RECORDED: 'bg-purple-50 text-purple-700',
    NOTE_ADDED: 'bg-amber-50 text-amber-700',
};
// Active-time key written by /api/actions/summary (seconds per user per day).
const TIME_USED_KEY = 'TIME_USED_SECONDS';
function formatUsageMinutes(seconds) {
    if (!seconds)
        return '—';
    const mins = Math.round(seconds / 60);
    return mins === 0 ? '<1' : String(mins);
}
function formatUsageTotal(seconds) {
    const mins = Math.round(seconds / 60);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
const MODAL_TEMPLATE_DEFS = [
    { key: 'email_ext', name: 'Format 1', isWhatsapp: false, hint: 'Customer email with separate overdue and upcoming invoice tables' },
    { key: 'email_int', name: 'Format 2', isWhatsapp: false, hint: 'Sent to internal team for escalation' },
    { key: 'email_esc', name: 'Format 3', isWhatsapp: false, hint: 'Senior management escalation email' },
    { key: 'email_f4', name: 'Format 4', isWhatsapp: false, hint: 'Gentle reminder to customer' },
    { key: 'email_f5', name: 'Format 5', isWhatsapp: false, hint: 'Overdue account follow-up to customer' },
    { key: 'wa_ext', name: 'Format 1', isWhatsapp: true, hint: 'WhatsApp message to customer' },
    { key: 'wa_int', name: 'Format 2', isWhatsapp: true, hint: 'WhatsApp to internal team' },
    { key: 'wa_sr', name: 'Notify SR', isWhatsapp: true, hint: 'WhatsApp to sales representative' },
];
function TemplatesTab() {
    const [templates, setTemplates] = useState([]);
    const [editing, setEditing] = useState(null);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [resetting, setResetting] = useState(false);
    const [group, setGroup] = useState('email');
    const reload = useCallback(() => fetchJson('/api/templates', undefined, []).then(setTemplates), []);
    useEffect(() => { reload(); }, [reload]);
    function openTemplate(def) {
        const saved = templates.find(t => t.key === def.key);
        const defaults = DEFAULT_TEMPLATES[def.key] || { subject: '', body: '' };
        setEditing({
            key: def.key,
            name: def.name,
            hint: def.hint,
            isWhatsapp: def.isWhatsapp,
            subject: saved?.subject ?? defaults.subject,
            body: saved?.body ?? defaults.body,
            toTokens: saved?.toTokens ?? '',
            ccTokens: saved?.ccTokens ?? '',
            signature: saved?.signature ?? '',
            savedUserId: saved?.userId ?? '',
            isDirty: false,
        });
    }
    function openAutomation(t) {
        setEditing({ key: t.key, name: t.name, hint: 'Automation email template', isWhatsapp: t.isWhatsapp, subject: t.subject, body: t.body, toTokens: t.toTokens, ccTokens: t.ccTokens, signature: t.signature ?? '', savedUserId: t.userId, isDirty: false });
    }
    async function handleSave() {
        if (!editing)
            return;
        setSaving(true);
        await fetch('/api/templates', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: editing.key, subject: editing.subject, body: editing.body, name: editing.name, toTokens: editing.toTokens, ccTokens: editing.ccTokens, isWhatsapp: editing.isWhatsapp, signature: editing.signature || null }),
        });
        setSaving(false);
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
        reload();
        setEditing(e => e ? { ...e, isDirty: false, savedUserId: 'saved' } : null);
    }
    async function handleReset() {
        if (!editing)
            return;
        setResetting(true);
        await fetch(`/api/templates?key=${editing.key}`, { method: 'DELETE' });
        setResetting(false);
        const defaults = DEFAULT_TEMPLATES[editing.key] || { subject: '', body: '' };
        setEditing(e => e ? { ...e, subject: defaults.subject, body: defaults.body, savedUserId: '', isDirty: false } : null);
        reload();
    }
    const automationTpls = templates.filter(t => ['due', 'followup', 'srep15', 'head20', 'watchlist', 'wa_reminder'].includes(t.key));
    const isPersonalized = editing && editing.savedUserId !== '';
    return (<div className="space-y-4">
      {/* Info */}
      <div className="bg-[#f4f3ef] border border-[#e0ddd4] rounded-lg px-4 py-3">
        <p className="text-[11.5px] text-gray-600 leading-relaxed mb-3">
          Templates load with built-in defaults. Save a custom version to override defaults for your account.
          Click a token to copy it:
        </p>
        <div className="flex flex-wrap gap-1.5">
          {[['{{CUSTOMER_NAME}}', '{{CUSTOMER_TO_EMAILS}}', '{{CUSTOMER_CC_EMAILS}}'], ['{{TOTAL_OUTSTANDING_AMOUNT}}', '{{OVERDUE_AMOUNT}}', '{{OVERDUE_TABLE_TOTAL}}', '{{NOT_DUE_AMOUNT}}', '{{NOT_DUE_TABLE_TOTAL}}', '{{NON_OVERDUE_TABLE_TOTAL}}', '{{MAX_DAYS_OVERDUE}}', '{{OVERDUE_TABLE}}', '{{NOT_DUE_TABLE}}', '{{NON_OVERDUE_TABLE}}', '{{ALL_OUTSTANDING_TABLE}}', '{{TODAY}}'],
            ['{{SREP1_EMAIL}}', '{{SREP2_EMAIL}}', '{{SREP3_EMAIL}}', '{{SALESMEN_EMAILS}}'],
            ['{{COLLECTION_HEAD_EMAIL}}', '{{OPS_HEAD_EMAIL}}'],
            ['{{OUR_COMPANY_NAME}}'],
        ].flat().map(t => (<button key={t} onClick={async (e) => {
                const btn = e.currentTarget;
                try {
                    await navigator.clipboard.writeText(t);
                    btn.textContent = '✓';
                    setTimeout(() => { btn.textContent = t; }, 1000);
                }
                catch { }
            }} className="px-2 py-0.5 bg-white border border-[#c5c2ae] rounded text-[10px] font-mono hover:bg-[#1b4f99] hover:text-white hover:border-[#1b4f99] transition-colors cursor-pointer">
              {t}
            </button>))}
        </div>
      </div>

      {/* Group tabs */}
      <div className="flex gap-1 p-1 bg-[#f0efe9] rounded-lg w-fit border border-[#e0ddd4]">
        {[['email', 'Email Templates'], ['whatsapp', 'WhatsApp Templates'], ['automation', 'Automation']].map(([k, l]) => (<button key={k} onClick={() => { setGroup(k); setEditing(null); }} className={`px-3 py-1.5 rounded-md text-[12px] font-medium transition-all ${group === k ? 'bg-white shadow-sm text-gray-900 border border-[#e0ddd4]' : 'text-gray-500 hover:text-gray-700'}`}>
            {l}
          </button>))}
      </div>

      {/* Template buttons */}
      <div className="flex gap-2 flex-wrap">
        {group === 'email' && MODAL_TEMPLATE_DEFS.filter(d => !d.isWhatsapp).map(def => {
            const hasSaved = templates.some(t => t.key === def.key);
            return (<button key={def.key} onClick={() => openTemplate(def)} className={`relative px-3 py-2 rounded-lg text-[12px] font-medium border transition-colors ${editing?.key === def.key ? 'bg-[#1b4f99] text-white border-[#1b4f99]' : 'bg-white text-gray-700 border-[#c5c2ae] hover:border-[#1b4f99] hover:text-[#1b4f99]'}`}>
              {def.name}
              {hasSaved && <span className="absolute -top-1.5 -right-1.5 w-2.5 h-2.5 bg-amber-400 rounded-full border-2 border-white" title="Custom version saved"/>}
            </button>);
        })}
        {group === 'whatsapp' && MODAL_TEMPLATE_DEFS.filter(d => d.isWhatsapp).map(def => {
            const hasSaved = templates.some(t => t.key === def.key);
            return (<button key={def.key} onClick={() => openTemplate(def)} className={`relative px-3 py-2 rounded-lg text-[12px] font-medium border transition-colors ${editing?.key === def.key ? 'bg-[#25d366] text-white border-[#25d366]' : 'bg-white text-gray-700 border-[#c5c2ae] hover:border-[#25d366] hover:text-[#128C7E]'}`}>
              {def.name}
              {hasSaved && <span className="absolute -top-1.5 -right-1.5 w-2.5 h-2.5 bg-amber-400 rounded-full border-2 border-white" title="Custom version saved"/>}
            </button>);
        })}
        {group === 'automation' && automationTpls.map(t => (<button key={t.key} onClick={() => openAutomation(t)} className={`relative px-3 py-2 rounded-lg text-[12px] font-medium border transition-colors ${editing?.key === t.key ? 'bg-[#1b4f99] text-white border-[#1b4f99]' : 'bg-white text-gray-700 border-[#c5c2ae] hover:border-[#1b4f99]'}`}>
            {t.name}
          </button>))}
        {group === 'automation' && automationTpls.length === 0 && (<p className="text-[12px] text-gray-400">No automation templates configured yet. Set up automations in the Automation section.</p>)}
      </div>

      {editing && (<div className="border border-[#e0ddd4] rounded-xl p-5 space-y-4 bg-white">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[13px] font-semibold text-gray-800">{editing.name}</p>
              <p className="text-[11px] text-gray-400 mt-0.5">{editing.hint}</p>
            </div>
            {isPersonalized && (<span className="text-[10.5px] bg-amber-50 text-amber-700 border border-amber-200 px-2.5 py-1 rounded-full font-medium">Custom version active</span>)}
          </div>

          {!editing.isWhatsapp && (<div>
            <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1.5">Subject Line</label>
            <input value={editing.subject} onChange={e => setEditing({ ...editing, subject: e.target.value, isDirty: true })} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:bg-white" placeholder="Email subject line"/>
          </div>)}
          {!editing.isWhatsapp && (<div>
            <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1.5">To (tokens)</label>
            <input value={editing.toTokens} onChange={e => setEditing({ ...editing, toTokens: e.target.value, isDirty: true })} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[12.5px] font-mono bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:bg-white" placeholder="{{CUSTOMER_TO_EMAILS}}"/>
          </div>)}
          {!editing.isWhatsapp && (<div>
            <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1.5">CC (tokens)</label>
            <input value={editing.ccTokens} onChange={e => setEditing({ ...editing, ccTokens: e.target.value, isDirty: true })} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[12.5px] font-mono bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:bg-white" placeholder="{{SREP1_EMAIL}}, {{SALESMEN_EMAILS}}"/>
          </div>)}
          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1.5">Message Body</label>
            <textarea value={editing.body} onChange={e => setEditing({ ...editing, body: e.target.value, isDirty: true })} rows={10} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[12.5px] font-mono bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:bg-white resize-y"/>
          </div>
          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1.5">Signature (HTML)</label>
            <textarea value={editing.signature || ''} onPaste={e => {
                const html = e.clipboardData.getData('text/html');
                if (!html)
                    return;
                e.preventDefault();
                const el = e.currentTarget;
                const start = el.selectionStart ?? el.value.length;
                const end = el.selectionEnd ?? el.value.length;
                const next = el.value.slice(0, start) + html + el.value.slice(end);
                setEditing({ ...editing, signature: next, isDirty: true });
                requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = start + html.length; });
            }} onChange={e => setEditing({ ...editing, signature: e.target.value, isDirty: true })} rows={2} className="w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[12.5px] font-mono bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:bg-white resize-y"/>
            <p className="text-[11px] text-gray-400 mt-1">Paste a styled signature (email client, logo, formatting) and it will be stored as HTML. Accepted by EmailModal when saving/sending.</p>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <button onClick={handleSave} disabled={saving} className="bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white px-5 py-2 rounded-lg text-[12.5px] font-medium">
              {saving ? 'Saving…' : 'Save as My Template'}
            </button>
            <button onClick={() => setEditing(null)} className="px-4 py-2 text-[12.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">Cancel</button>
            {isPersonalized && (<button onClick={handleReset} disabled={resetting} className="ml-auto px-4 py-2 text-[12.5px] border border-red-200 text-red-600 rounded-lg hover:bg-red-50 disabled:opacity-60">
                {resetting ? 'Resetting…' : 'Reset to Default'}
              </button>)}
            {saved && <span className="text-green-600 text-[12.5px] font-medium flex items-center gap-1"><svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7"/></svg>Saved!</span>}
          </div>
        </div>)}
    </div>);
}
function SnapshotsTab() {
    const [snaps, setSnaps] = useState([]);
    const [loading, setLoading] = useState(true);
    const [editId, setEditId] = useState(null);
    const [editLabel, setEditLabel] = useState('');
    const [deleteModal, setDeleteModal] = useState(null);
    const [deleting, setDeleting] = useState(false);
    const [deleteResult, setDeleteResult] = useState(null);
    const [selectedIds, setSelectedIds] = useState(new Set());
    // Close delete menus on outside click / ESC
    useEffect(() => {
        function handler(e) {
            if (e instanceof KeyboardEvent && e.key === 'Escape') {
                document.querySelectorAll('[data-delete-menu]').forEach(el => el.classList.add('hidden'));
                return;
            }
            const target = e.target;
            if (!target.closest('[data-delete-menu]') && !target.closest('[data-delete-btn]')) {
                document.querySelectorAll('[data-delete-menu]').forEach(el => el.classList.add('hidden'));
            }
        }
        document.addEventListener('click', handler);
        document.addEventListener('keydown', handler);
        return () => { document.removeEventListener('click', handler); document.removeEventListener('keydown', handler); };
    }, []);
    const [snapPage, setSnapPage] = useState(1);
    const [snapTotalPages, setSnapTotalPages] = useState(1);
    const [snapTotal, setSnapTotal] = useState(0);
    const load = useCallback(async (p = snapPage) => {
        setLoading(true);
        const res = await fetch(`/api/snapshots?page=${p}&pageSize=50`);
        if (res.ok) {
            const data = await res.json();
            setSnaps(data.snapshots || []);
            setSnapTotal(data.total || 0);
            setSnapPage(data.page || 1);
            setSnapTotalPages(data.totalPages || 1);
        }
        setLoading(false);
    }, [snapPage]);
    useEffect(() => { load(); }, [load]);
    async function handleDelete() {
        if (!deleteModal)
            return;
        setDeleting(true);
        const ids = deleteModal.snaps.map(s => s.id).join(',');
        const res = await fetch(`/api/snapshots?ids=${ids}&mode=${deleteModal.mode}`, { method: 'DELETE' });
        const data = await safeJson(res, {});
        setDeleting(false);
        setDeleteResult(data.message || 'Done');
        setDeleteModal(null);
        setSelectedIds(new Set());
        load(1);
    }
    async function handleSaveLabel(id) {
        await fetch('/api/snapshots', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, label: editLabel }) });
        setEditId(null);
        load();
    }
    if (loading)
        return <div className="text-center py-8 text-gray-400 text-[13px]">Loading…</div>;
    return (<div className="space-y-4">
      {deleteResult && (<div className="bg-green-50 border border-green-200 text-green-700 px-4 py-3 rounded-lg text-[12.5px] flex items-start gap-2">
          <svg className="w-4 h-4 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7"/></svg>
          {deleteResult}
          <button onClick={() => setDeleteResult(null)} className="ml-auto text-green-500 hover:text-green-700">&times;</button>
        </div>)}

      {snaps.length === 0 ? (<p className="text-[13px] text-gray-400 py-6 text-center">No upload snapshots yet. Upload an invoice file to create the first snapshot.</p>) : (<>
        {selectedIds.size > 0 && (<div className="flex items-center gap-2 pb-2">
            <span className="text-[12px] text-gray-600">{selectedIds.size} selected</span>
            <button onClick={() => setDeleteModal({ snaps: snaps.filter(s => selectedIds.has(s.id)), mode: 'smart' })} className="px-3 py-1.5 text-[11.5px] border border-red-200 text-red-600 rounded-lg hover:bg-red-50">Delete Invoices Dataset</button>
            <button onClick={() => setDeleteModal({ snaps: snaps.filter(s => selectedIds.has(s.id)), mode: 'full' })} className="px-3 py-1.5 text-[11.5px] border border-red-400 text-red-700 rounded-lg hover:bg-red-50 font-semibold">Delete Full Dataset</button>
            <button onClick={() => setSelectedIds(new Set())} className="px-3 py-1.5 text-[11.5px] border border-gray-300 text-gray-500 rounded-lg hover:bg-gray-100">Clear</button>
          </div>)}
        <div className="border border-[#e0ddd4] rounded-xl">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
                <th className="px-2 py-2.5 w-8">
                  <input type="checkbox" checked={selectedIds.size === snaps.length} onChange={e => {
                if (e.target.checked)
                    setSelectedIds(new Set(snaps.map(s => s.id)));
                else
                    setSelectedIds(new Set());
            }} className="cursor-pointer"/>
                </th>
                <th className="text-left px-2 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Filename</th>
                <th className="text-left px-2 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Label</th>
                <th className="text-center px-2 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">As On</th>
                <th className="text-center px-2 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Rows</th>
                <th className="text-center px-2 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Uploaded</th>
                <th className="text-left px-2 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Uploaded By</th>
                <th className="px-2 py-2.5 text-right text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0efe9]">
              {snaps.map(s => (<tr key={s.id} className={`hover:bg-[#fafaf7] ${selectedIds.has(s.id) ? 'bg-blue-50/40' : ''}`}>
                  <td className="px-2 py-2.5">
                    <input type="checkbox" checked={selectedIds.has(s.id)} onChange={() => {
                    const next = new Set(selectedIds);
                    if (next.has(s.id))
                        next.delete(s.id);
                    else
                        next.add(s.id);
                    setSelectedIds(next);
                }} className="cursor-pointer"/>
                  </td>
                  <td className="px-2 py-2.5 font-mono text-[11px] text-gray-700 max-w-[200px] truncate" title={s.filename}>{s.filename}</td>
                  <td className="px-2 py-2.5">
                    {editId === s.id ? (<div className="flex items-center gap-1.5">
                        <input value={editLabel} onChange={e => setEditLabel(e.target.value)} autoFocus className="border border-gray-300 rounded px-2 py-1 text-[12px] w-36 focus:outline-none focus:border-[#1b4f99]"/>
                        <button onClick={() => handleSaveLabel(s.id)} className="px-2 py-1 text-[11px] bg-[#1b4f99] text-white rounded">Save</button>
                        <button onClick={() => setEditId(null)} className="px-2 py-1 text-[11px] border border-gray-300 text-gray-600 rounded">✕</button>
                      </div>) : (<span className="cursor-pointer text-gray-600 hover:text-[#1b4f99] text-[12.5px]" onClick={() => { setEditId(s.id); setEditLabel(s.label || ''); }}>
                        {s.label || <span className="text-gray-300 italic text-[12px]">add label…</span>}
                      </span>)}
                  </td>
                  <td className="px-2 py-2.5 text-center text-gray-600 text-[12.5px]">{new Date(s.asOn).toLocaleDateString('en-IN')}</td>
                  <td className="px-2 py-2.5 text-center tabular-nums text-[12.5px]">{s.rowCount.toLocaleString()}</td>
                  <td className="px-2 py-2.5 text-center text-gray-500 text-[11.5px]">
                    {new Date(s.uploadedAt).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}
                  </td>
                  <td className="px-2 py-2.5 text-gray-600 text-[12px]">
                    {s.uploadedBy ? (s.uploadedBy.name || s.uploadedBy.email) : <span className="text-gray-300">—</span>}
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    <div className="relative inline-block">
                      <button data-delete-btn onClick={(e) => {
                    document.querySelectorAll('[data-delete-menu]').forEach(el => el.classList.add('hidden'));
                    const menu = e.currentTarget.parentElement.querySelector('[data-delete-menu]');
                    menu.classList.toggle('hidden');
                    if (!menu.classList.contains('hidden')) {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const mw = 230, mh = 180;
                        let left = rect.right - mw;
                        let top = rect.bottom + 4;
                        if (left < 8)
                            left = 8;
                        if (top + mh > window.innerHeight - 8)
                            top = rect.top - mh - 4;
                        menu.style.position = 'fixed';
                        menu.style.top = top + 'px';
                        menu.style.left = left + 'px';
                        menu.style.right = 'auto';
                        menu.style.bottom = 'auto';
                    }
                }} className="px-2.5 py-1 text-[11px] border border-red-200 text-red-600 rounded hover:bg-red-50 flex items-center gap-1">
                        Delete ▾
                      </button>
                      <div data-delete-menu className="hidden bg-white border border-[#e0ddd4] rounded-lg shadow-xl py-1.5 z-50 min-w-[230px] text-left max-h-[300px] overflow-y-auto">
                        <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-400 border-b border-[#f0efe9] mb-1">Delete Options</div>
                        <button onClick={() => setDeleteModal({ snaps: [s], mode: 'smart' })} className="flex flex-col items-start w-full px-3 py-2 hover:bg-[#f4f3ef] text-left">
                          <span className="text-[12.5px] font-medium text-gray-700">Delete Invoices Dataset</span>
                          <span className="text-[11px] text-gray-400">Removes only orphaned invoices (no payments). Keeps shared invoices.</span>
                        </button>
                        <button onClick={() => setDeleteModal({ snaps: [s], mode: 'full' })} className="flex flex-col items-start w-full px-3 py-2 hover:bg-red-50 text-left border-t border-[#f0efe9] mt-1">
                          <span className="text-[12.5px] font-bold text-red-700">Delete Full Dataset</span>
                          <span className="text-[11px] text-red-400">Also removes customers created solely by this upload + all their data</span>
                        </button>
                      </div>
                    </div>
                  </td>
                </tr>))}
            </tbody>
          </table>
        </div>
      </>)}
      
      {/* Pagination */}
      {snapTotalPages > 1 && (<div className="flex items-center justify-center gap-2 py-2">
          <button onClick={() => load(1)} disabled={snapPage <= 1} className="px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] disabled:opacity-30 disabled:cursor-not-allowed">
            First
          </button>
          <button onClick={() => load(snapPage - 1)} disabled={snapPage <= 1} className="px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] disabled:opacity-30 disabled:cursor-not-allowed">
            ‹ Prev
          </button>
          <span className="text-[12px] text-gray-600 px-3">
            Page {snapPage} of {snapTotalPages} ({snapTotal} total)
          </span>
          <button onClick={() => load(snapPage + 1)} disabled={snapPage >= snapTotalPages} className="px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] disabled:opacity-30 disabled:cursor-not-allowed">
            Next ›
          </button>
          <button onClick={() => load(snapTotalPages)} disabled={snapPage >= snapTotalPages} className="px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] disabled:opacity-30 disabled:cursor-not-allowed">
            Last
          </button>
        </div>)}
      
      {/* Delete confirmation modal */}
      {deleteModal && (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[60] p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-6">
            <h3 className="font-semibold text-gray-900 text-[15px] mb-2">Confirm Delete</h3>
            <div className="bg-[#f4f3ef] rounded-lg p-3 mb-4">
              <p className="text-[12px] font-mono text-gray-700">{deleteModal.snaps[0].filename}{deleteModal.snaps.length > 1 ? ` +${deleteModal.snaps.length - 1} more` : ''}</p>
              <p className="text-[11px] text-gray-400 mt-0.5">{deleteModal.snaps.reduce((s, snap) => s + snap.rowCount, 0)} rows total</p>
            </div>
            <div className={`p-3 rounded-lg border mb-4 text-[12.5px] ${deleteModal.mode === 'full' ? 'bg-red-50 border-red-200 text-red-700' : 'bg-amber-50 border-amber-200 text-amber-700'}`}>
              {deleteModal.mode === 'smart' && '→ Deletes only orphaned invoices (no payments/commitments). Invoices with payments or shared with other uploads are kept. Customers are retained.'}
              {deleteModal.mode === 'full' && '⚠ Deletes ALL invoices from this upload + removes customers created solely by this upload and all their associated data (emails, phone, staff links, notes). Cannot be undone.'}
            </div>
            <div className="flex gap-2">
              <button onClick={() => setDeleteModal(null)} className="px-4 py-2 border border-[#c5c2ae] rounded-lg text-[12.5px] hover:bg-[#f4f3ef] text-gray-600">Cancel</button>
              <button onClick={handleDelete} disabled={deleting} className={`flex-1 px-4 py-2 text-white text-[12.5px] font-semibold rounded-lg disabled:opacity-60 ${deleteModal.mode === 'full' ? 'bg-red-600 hover:bg-red-700' : 'bg-[#18181b] hover:bg-[#2d2c28]'}`}>
                {deleting ? 'Processing…' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>)}
    </div>);
}
// ── Reset Data ───────────────────────────────────────────────────────────────────
function ResetDataSection() {
    const [showConfirm, setShowConfirm] = useState(false);
    const [confirmText, setConfirmText] = useState('');
    const [resetting, setResetting] = useState(false);
    async function handleReset() {
        if (confirmText !== 'RESET')
            return;
        setResetting(true);
        try {
            const res = await fetch('/api/reset', { method: 'POST' });
            const data = await res.json();
            if (res.ok) {
                alert('All data cleared successfully. The page will now reload.');
                window.location.reload();
            }
            else {
                alert(data.error || 'Reset failed');
            }
        }
        catch {
            alert('Reset failed — check console for details');
        }
        setResetting(false);
        setShowConfirm(false);
        setConfirmText('');
    }
    return (<>
      {!showConfirm ? (<div>
          <p className="text-[12px] text-red-600 mb-3">This will permanently delete all invoices, payments, customers, snapshots, settings, and every other piece of user data in the system. User accounts are preserved.</p>
          <button onClick={() => setShowConfirm(true)} className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-[12.5px] font-semibold rounded-lg transition-colors">
            Reset All Data
          </button>
        </div>) : (<div className="bg-red-50 border border-red-200 rounded-lg p-4 space-y-3">
          <p className="text-[12.5px] font-semibold text-red-800">Are you absolutely sure?</p>
          <p className="text-[12px] text-red-700">Type <strong>RESET</strong> below and click Confirm to permanently wipe all data.</p>
          <input value={confirmText} onChange={e => setConfirmText(e.target.value)} placeholder="Type RESET to confirm" className="w-full border border-red-300 rounded-lg px-3 py-2 text-[13px] focus:outline-none focus:border-red-500 bg-white"/>
          <div className="flex gap-2">
            <button onClick={() => { setShowConfirm(false); setConfirmText(''); }} className="px-4 py-2 border border-[#c5c2ae] rounded-lg text-[12.5px] hover:bg-[#f4f3ef] text-gray-600">
              Cancel
            </button>
            <button onClick={handleReset} disabled={confirmText !== 'RESET' || resetting} className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-red-300 text-white text-[12.5px] font-semibold rounded-lg transition-colors">
              {resetting ? 'Resetting…' : 'Confirm Reset'}
            </button>
          </div>
        </div>)}
    </>);
}
// ── Profile Edit Form ────────────────────────────────────────────────────────────
function ProfileEditForm() {
    const { data: session, update: updateSession } = useSession();
    const [form, setForm] = useState({ name: '', email: '', username: '' });
    const [saving, setSaving] = useState(false);
    const [success, setSuccess] = useState(false);
    const [error, setError] = useState('');
    const userImage = session?.user?.image;
    useEffect(() => {
        if (session?.user) {
            setForm({
                name: session.user.name || '',
                email: session.user.email || '',
                username: session.user.username || '',
            });
        }
    }, [session]);
    async function handleImageUpload(e) {
        const file = e.target.files?.[0];
        if (!file)
            return;
        const reader = new FileReader();
        reader.onload = async () => {
            const base64 = reader.result;
            setSaving(true);
            await fetch('/api/users', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ image: base64 }),
            });
            setSaving(false);
            updateSession();
        };
        reader.readAsDataURL(file);
    }
    async function removeImage() {
        setSaving(true);
        await fetch('/api/users', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image: null }),
        });
        setSaving(false);
        updateSession();
    }
    async function handleSubmit(e) {
        e.preventDefault();
        setError('');
        setSuccess(false);
        setSaving(true);
        const res = await fetch('/api/users', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form),
        });
        const data = await safeJson(res, {});
        setSaving(false);
        if (!res.ok)
            setError(data.error || 'Failed to update profile');
        else {
            setSuccess(true);
            await updateSession();
            if (data.user) {
                setForm({
                    name: data.user.name || '',
                    email: data.user.email || '',
                    username: data.user.username || '',
                });
            }
        }
    }
    const inp = 'w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white';
    return (<div className="space-y-6 max-w-sm">
      {/* Profile Image */}
      <div className="flex items-center gap-4">
        <div className="w-20 h-20 rounded-full bg-[#1b4f99]/70 flex items-center justify-center overflow-hidden">
          {userImage ? (<img src={userImage} alt="Profile" className="w-full h-full object-cover"/>) : (<span className="text-white text-2xl font-bold">{(form.name || 'U').slice(0, 1).toUpperCase()}</span>)}
        </div>
        <label className="cursor-pointer px-4 py-2 border border-[#c5c2ae] rounded-lg text-[12.5px] hover:bg-[#f4f3ef]">
          Upload Photo
          <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload} disabled={saving}/>
        </label>
        {userImage && (<button onClick={removeImage} disabled={saving} className="px-3 py-2 text-[12.5px] border border-red-200 text-red-600 rounded-lg hover:bg-red-50">
            Remove
          </button>)}
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
      {[{ key: 'name', label: 'Full Name' }, { key: 'email', label: 'Email' }, { key: 'username', label: 'Username (for login)' }].map((f) => (<div key={f.key}>
          <label className="block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">{f.label}</label>
          <input type="text" value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: f.key === 'email' ? e.target.value.toLowerCase() : e.target.value })} required className={inp} autoCapitalize="none" autoCorrect="off" spellCheck="false" style={f.key === 'email' ? { textTransform: 'lowercase' } : undefined}/>
        </div>))}
      {error && <div className="bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2 rounded-lg">{error}</div>}
      {success && <div className="bg-green-50 border border-green-200 text-green-700 text-[12.5px] px-3 py-2 rounded-lg">Profile updated successfully!</div>}
      <button type="submit" disabled={saving} className="bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white px-5 py-2 rounded-lg text-[13px] font-medium">
        {saving ? 'Updating…' : 'Update Profile'}
      </button>
    </form>
    </div>);
}
// ── Change Password ────────────────────────────────────────────────────────────
function ChangePasswordForm() {
    const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState(false);
    async function handleSubmit(e) {
        e.preventDefault();
        setError('');
        setSuccess(false);
        if (form.newPassword !== form.confirmPassword) {
            setError('New passwords do not match');
            return;
        }
        if (form.newPassword.length < 6) {
            setError('New password must be at least 6 characters');
            return;
        }
        setSaving(true);
        const res = await fetch('/api/users/change-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPassword: form.currentPassword, newPassword: form.newPassword }),
        });
        const data = await safeJson(res, {});
        setSaving(false);
        if (!res.ok)
            setError(data.error || 'Failed to change password');
        else {
            setSuccess(true);
            setForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
        }
    }
    const inp = 'w-full border border-[#c5c2ae] rounded-lg px-3 py-2 text-[13px] bg-[#f4f3ef] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 focus:bg-white';
    return (<form onSubmit={handleSubmit} className="space-y-4 max-w-sm">
      {[{ key: 'currentPassword', label: 'Current Password' }, { key: 'newPassword', label: 'New Password' }, { key: 'confirmPassword', label: 'Confirm New Password' }].map((f) => (<div key={f.key}>
          <label className="block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-1.5">{f.label}</label>
          <input type="password" value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} required className={inp}/>
        </div>))}
      {error && <div className="bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2 rounded-lg">{error}</div>}
      {success && <div className="bg-green-50 border border-green-200 text-green-700 text-[12.5px] px-3 py-2 rounded-lg">Password changed successfully!</div>}
      <button type="submit" disabled={saving} className="bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white px-5 py-2 rounded-lg text-[13px] font-medium">
        {saving ? 'Updating…' : 'Update Password'}
      </button>
    </form>);
}
// ── Invoice Column Settings ──────────────────────────────────────────────────────
function InvoiceColumnSettings() {
    const [mode, setMode] = useState('external');
    const [cols, setCols] = useState(() => getEnabledColumns(mode));
    const [extraFieldKeys, setExtraFieldKeys] = useState([]);
    useEffect(() => {
        setEnabledColumns(cols, mode);
    }, [cols, mode]);
    useEffect(() => {
        fetch('/api/invoices/extra-fields').then(r => r.json()).then((keys) => {
            const knownIds = new Set(ALL_COLUMNS.map(c => c.id));
            setExtraFieldKeys(keys.filter(k => !knownIds.has(extraFieldColumnId(k))));
        }).catch(() => { });
    }, []);
    function switchMode(m) {
        setMode(m);
        setCols(getEnabledColumns(m));
    }
    function toggle(id, enable) {
        setCols((prev) => enable ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((c) => c !== id));
    }
    function moveUp(id) {
        setCols((prev) => {
            const idx = prev.indexOf(id);
            if (idx <= 0)
                return prev;
            const next = [...prev];
            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
            return next;
        });
    }
    function moveDown(id) {
        setCols((prev) => {
            const idx = prev.indexOf(id);
            if (idx === -1 || idx >= prev.length - 1)
                return prev;
            const next = [...prev];
            [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
            return next;
        });
    }
    function colDefOf(id) {
        return colDefs.find(c => c.id === id) ?? (id.startsWith(EXT_PREFIX) ? getColumnDef(id, mode) : undefined);
    }
    const colDefs = getAllColumnDefs(mode);
    const allDefs = [
        ...colDefs,
        ...extraFieldKeys.map(k => getColumnDef(extraFieldColumnId(k), mode)).filter(Boolean),
    ];
    const enabledCols = cols.map(id => ({ id, def: colDefOf(id) })).filter(x => x.def);
    const disabledDefs = allDefs.filter(d => !cols.includes(d.id));
    return (<div className="space-y-3">
      <div className="flex items-center gap-2 border-b border-[#e0ddd4] pb-2">
        <button onClick={() => switchMode('external')} className={`px-3 py-1.5 rounded-lg text-[12px] font-medium transition-colors ${mode === 'external' ? 'bg-[#1b4f99] text-white' : 'bg-white text-gray-500 border border-[#c5c2ae] hover:border-[#1b4f99]'}`}>
          External (customer-facing)
        </button>
        <button onClick={() => switchMode('internal')} className={`px-3 py-1.5 rounded-lg text-[12px] font-medium transition-colors ${mode === 'internal' ? 'bg-[#1b4f99] text-white' : 'bg-white text-gray-500 border border-[#c5c2ae] hover:border-[#1b4f99]'}`}>
          Internal (full view)
        </button>
      </div>
      <p className="text-[11.5px] text-gray-500">
        {mode === 'external'
            ? 'Columns shown in emails and WhatsApp messages sent to customers. Salesman and Product Manager are hidden.'
            : 'All columns including Salesman and Product Manager. Used for internal views.'}
      </p>

      {/* Enabled columns (ordered) */}
      <div>
        <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-2">Enabled columns (drag order)</p>
        <div className="flex flex-col gap-1">
          {enabledCols.map(({ id, def }, idx) => (<div key={id} className="flex items-center gap-1.5 bg-white border border-[#e0ddd4] rounded-lg px-3 py-1.5">
              <span className="text-[10px] text-gray-400 font-mono w-5 text-right">{idx + 1}</span>
              <button onClick={() => moveUp(id)} disabled={idx === 0} className="text-gray-400 hover:text-gray-700 disabled:opacity-20 disabled:cursor-not-allowed p-0.5">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7"/></svg>
              </button>
              <button onClick={() => moveDown(id)} disabled={idx === enabledCols.length - 1} className="text-gray-400 hover:text-gray-700 disabled:opacity-20 disabled:cursor-not-allowed p-0.5">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/></svg>
              </button>
              <span className="flex-1 text-[12.5px] font-medium text-gray-800">{def.label}</span>
              <button onClick={() => toggle(id, false)} className="text-[10px] text-red-500 hover:text-red-700 hover:underline font-medium">Remove</button>
            </div>))}
          {enabledCols.length === 0 && (<p className="text-[11.5px] text-gray-400 italic px-1">No columns enabled. Click below to add columns.</p>)}
        </div>
      </div>

      {/* Disabled columns */}
      {disabledDefs.length > 0 && (<div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-400 mb-2">Available columns</p>
          <div className="flex flex-wrap gap-2">
            {disabledDefs.map(def => (<button key={def.id} onClick={() => toggle(def.id, true)} className="px-3 py-1.5 rounded-lg text-[12px] font-medium border border-[#c5c2ae] bg-white text-gray-500 hover:border-[#1b4f99] hover:text-[#1b4f99] transition-colors">
                {def.label}
              </button>))}
          </div>
        </div>)}

      {extraFieldKeys.length > 0 && (<p className="text-[11px] text-gray-400 italic">
          Extra fields detected from uploaded data are shown above. Any new columns added in future uploads will appear here automatically.
        </p>)}
      <div className="flex gap-2 pt-1">
        <button onClick={() => setCols(colDefs.filter((c) => c.default).map((c) => c.id))} className="text-[11px] text-[#1b4f99] hover:underline">Reset to defaults</button>
        <button onClick={() => setCols(allDefs.map(d => d.id))} className="text-[11px] text-gray-500 hover:underline">Select all</button>
        <button onClick={() => setCols([])} className="text-[11px] text-gray-500 hover:underline">Clear all</button>
      </div>
    </div>);
}