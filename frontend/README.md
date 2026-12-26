# Collections frontend — React + Vite

This is the React + Vite conversion of the supplied Collections frontend. The existing screen components, page layouts, visual styling, navigation labels, and user-facing route paths have been retained.

## Install and run (Windows PowerShell)

```powershell
cd D:\corporate\frontend
npm ci
Copy-Item .env.example .env
npm run dev
```

Open `http://localhost:3000`.

The Vite development server proxies `/api` to `http://127.0.0.1:8080` by default. Start the Python backend first. The browser calls remain on their original `/api/...` paths.

## Authentication compatibility

The old NextAuth client calls are routed through `src/lib/shared/auth.jsx`. After login, the access token is stored locally and automatically attached to existing same-origin `/api` fetch calls. This lets the original pages keep their existing fetch URLs and request bodies without redesigning the UI.

## Build

```powershell
npm run build
```

The package files and lockfile are included. The build could not be run in the packaging environment because package installation could not reach the npm registry; run `npm ci` and `npm run build` locally to verify against your network and Node installation.

## Frontend runtime fixes (December 2026)

- Dashboard now loads invoice pages from `/api/invoices` and groups invoices by `customerId`, because `/api/customers` returns customer summary records and does not guarantee a nested `invoices` array.
- Dashboard customer invoice, staff-link and commitment collections are normalized to arrays before filtering/rendering, preventing `.some()`, `.filter()` and `.reduce()` crashes when API data is partial.
- Browser Excel exports use the browser-compatible `xlsx` package rather than `xlsx-js-style`, which caused Vite to externalize Node's `stream` module in client bundles. Styling metadata is retained in worksheet construction where supported; the standard `xlsx` browser build may not preserve all advanced cell styles.
- React Router's `v7_startTransition` and `v7_relativeSplatPath` future flags are enabled to opt into the upcoming behavior and suppress v6 migration warnings.

After replacing the frontend, run `npm ci` and `npm run dev` (or `npm run build`).


## Reliability/parity patch (2026-12-01)
- Customer summary now includes the original `activeCount` and `snoozedCount` fields, with portfolio totals calculated independently of pagination.
- Customer frontend normalizes missing summary fields and pagination metadata before rendering.
- Invoice and payment views guard missing nested customer/invoice relations and fall back to flat API fields.
- These changes prevent crashes; they do not by themselves certify all workflows or database behaviour.


## Role-focused workspaces (December 2026)
- Added `/work` as a role-aware work queue with task counts, queue value, actionable previews and shortcuts.
- Added `/work/bank-receipts` as a dedicated Sales payment inbox using the existing receipt and invoice-allocation APIs.
- Added the Work entry to the main navigation; the Sales receipt route remains protected by the existing Payments tab-access check.
- Registered the existing read-only workspace API router (`/api/work/queue` and customer overview) with the combined backend API router.
- The Accounts queue links into the existing Reconciliation workspace; no accounting write-back integration or automatic invoice-ledger mutation has been introduced.
