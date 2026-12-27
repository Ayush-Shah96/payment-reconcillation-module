# Collections — [Demo](https://drive.google.com/file/d/1tfu0s6-NQCVwyFf1oZECudXgW7EA-kSX/view?usp=sharing)

## 1. What the system is

**Collections** is an accounts-receivable (AR) and payment-collection operations system. It gives an organisation one place to understand what customers owe, identify invoices that need attention, coordinate collection activity between sales and accounts teams, record payment promises and receipts, and review collection performance.

The system is designed around the day-to-day lifecycle of an outstanding invoice:

1. Bring the latest customer and outstanding-invoice information into the system.
2. See the organisation's total receivables and identify overdue exposure.
3. Assign responsibility for customer accounts and follow up with the right contacts.
4. Record customer conversations, payment commitments, reminders and collection actions.
5. Record payments and reconcile changes in outstanding balances.
6. Monitor ageing, trends, forecasts and team performance.
7. Escalate overdue accounts and share reports with operational and management teams.

It is intended for teams that need more than a spreadsheet of outstanding invoices: it connects the receivables position with the work being done to collect it.

## 2. Who uses Collections

The application includes role-based access and supports different responsibilities across the collections operation. The exact permissions available to a user depend on their assigned role and the account configuration.

| User group / role | Typical responsibility |
|---|---|
| **Super Administrator / Administrator** | Oversees users, access, application settings, templates, data controls and overall operation. |
| **Operations Head** | Oversees master data, customer records, portfolio organisation and operational readiness. |
| **Collection Head** | Monitors collection performance, overdue accounts, escalations, commitments and team activity. |
| **Collection Agent** | Works assigned accounts, contacts customers, records follow-ups, commitments, notes and collection actions. |
| **Sales Representative / Salesman** | Supports collection of assigned customers, follows up with customer contacts and coordinates payment information with the collections team. |
| **Management / reporting users** | Reviews receivables, ageing, forecasts, trends and downloadable reports. |

The source application describes Salesman access as restricted to assigned customers. Salesman users can work with their assigned portfolio, upload invoice files and send communications, and view relevant dashboard, report and analytics information. They are not intended to manage the customer directory, other users or system-wide settings.

## 3. Main features and use cases

### 3.1 Dashboard — overall collection position

The Dashboard is the operational starting point. It summarises the current receivables position and provides shortcuts into customer- and invoice-level collection work.

**What it provides**
- Total outstanding amount.
- Total overdue amount and the number of overdue customers.
- Amount not yet due and the number of invoices not yet due.
- Overdue ageing buckets: **1–30 days, 31–60 days, 61–90 days and 90+ days**.
- Customer and invoice lists with search, sorting and filters.
- Filters for amounts, overdue days, dates, invoice number, customer email, customer phone and status.
- Collection actions from customer and invoice rows.

**Actions available from the dashboard**
- Open a customer’s detail view.
- Send an email or open a WhatsApp follow-up.
- Record a payment commitment.
- Add a note.
- Snooze a customer temporarily.
- Mark an invoice as paid.
- Filter the worklist to focus on a particular overdue or not-yet-due segment.

**Use cases**
- A collection manager opens the dashboard in the morning to see how much is overdue and which ageing bucket carries the largest exposure.
- An agent filters for invoices overdue by more than a chosen number of days and works through the resulting list.
- A sales representative searches for a customer or invoice, checks the outstanding amount and contacts the customer without first exporting a spreadsheet.
- A manager identifies high-value or severely overdue accounts and prioritises them for escalation.

### 3.2 Monitoring — priority customer watchlist

Monitoring is a focused workspace for customers that the team wants to keep visible and revisit regularly.

**What it provides**
- A list of customers pinned for monitoring.
- Search to find and pin customers.
- Customer-level outstanding and overdue context.
- The same practical collection actions used elsewhere: view details, email, WhatsApp, record a commitment, add a note and snooze.
- Quick access to the customer’s invoices and collection context.

**Use cases**
- A collection head pins a strategically important customer whose overdue balance needs daily attention.
- An agent keeps a customer with a disputed or delayed payment on a watchlist until the matter is resolved.
- A team reviews pinned accounts during a daily collection meeting and records the next action.

Monitoring is a prioritisation aid; pinning a customer does not itself record a payment or change the invoice balance.

### 3.3 Customers — customer portfolio and account context

The Customers area provides a customer-oriented view of the receivables portfolio.

**What it provides**
- Customer search and customer-level summary information.
- Total customer count and active-customer context.
- Outstanding and overdue totals.
- Snoozed-customer visibility and filtering.
- Customer contact information, including multiple email addresses and phone numbers.
- Internal notes.
- Customer grouping and duplicate-merge tools.
- Access to customer details and related invoices, commitments and collection activity.

**Customer groups and locations**
- Related customer records can be organised under a parent/customer group.
- Customer records can be split into location-based groups.
- Location groups help distinguish branches, sites or locations associated with a customer while retaining a relationship to the main customer record.
- The application includes a fuzzy duplicate-merge workflow and a manual selection workflow for choosing which customer record to keep and which records to merge.

**Use cases**
- An agent opens a customer account to check contact details and the current receivables position before calling.
- Operations corrects a customer's email addresses or phone number so future communication reaches the right people.
- A business with multiple branches is organised by location so the collection team can distinguish where invoices relate.
- Operations identifies duplicate customer entries and consolidates them to reduce fragmented account history.
- A team records an internal note that should remain visible to colleagues working on the account.

### 3.4 Invoices — invoice-level receivables work

The Invoices area gives users a dedicated view of the outstanding-invoice register.

**What it provides**
- Invoice records associated with customers.
- Invoice number, invoice date and due date.
- Invoice amount and outstanding amount.
- Days overdue and paid/outstanding status.
- Search, sorting and status-based filtering.
- Customer context for each invoice.
- Access to invoice-level collection actions.

**Invoice actions**
- Open the related customer context.
- Send an email or WhatsApp message about an invoice.
- Add an invoice-related note.
- Mark an invoice as paid.

**Use cases**
- Accounts searches for a specific invoice number to answer a customer query.
- A collection agent filters overdue invoices and contacts customers about individual dues.
- A user checks whether an invoice is not yet due, overdue or paid.
- A team marks an invoice as paid after confirming receipt and updates the operational collection position.

### 3.5 Payments — recording and reviewing receipts

Payments records receipts against invoices and provides a history of payment activity.

**Payment types shown in the application**
- **Manual** — entered by a user.
- **Inferred from upload** — detected when a later outstanding-data upload shows that an invoice's outstanding balance has decreased.
- **Imported** — brought in through a payment-file import.

**What it provides**
- Total amount received.
- Number of payment records.
- Breakdown of manual, inferred and imported payments.
- Payment history with customer and invoice details.
- A form to record a payment against a selected customer and invoice.
- Transaction notes or references, such as a cheque number or bank reference.
- Duplicate-payment warning where a possible duplicate is detected.
- Payment deletion controls, with invoice outstanding amounts recalculated after deletion.

**Use cases**
- Accounts records a receipt against the correct customer invoice and adds the bank or transaction reference.
- A team reviews how much has been collected in a period and distinguishes manually entered payments from payments inferred from updated outstanding files.
- Operations uploads a new outstanding snapshot; a reduction in an invoice's outstanding amount can be interpreted as a payment.
- Accounts checks a possible duplicate before saving a payment.
- An authorised user removes an incorrectly recorded payment and allows the invoice balance to be recalculated.

**Important distinction:** a payment inferred from a change between uploads is identified separately from a payment explicitly entered by a user. Users should review the source and supporting transaction information when reconciling receipts.

### 3.6 Master Data — outstanding uploads and reference data

Master Data is the area used to maintain the information that the collection process relies on.

It has three main sections:

#### A. Outstanding Invoices

Users can upload outstanding/invoice data files in spreadsheet or CSV format.

**What happens during an upload**
- The system accepts `.xlsx`, `.xls` and `.csv` files.
- It attempts to detect common column-name variations and map the file's columns to the expected invoice/customer fields.
- A successful upload creates a dated snapshot of the outstanding-invoice position.
- Customer records are created or updated from the uploaded data.
- Changes in outstanding amounts between snapshots can be used to infer payments.
- Upload history is available for review and rollback.

The source interface documents common fields such as customer, invoice number, invoice date, due date, invoice amount and outstanding amount. The exact accepted mapping depends on the upload parser and the columns present in the file.

There is also a setting to hide negative-amount invoices from the Dashboard, Invoices and Reports views. When enabled, negative balances remain stored but are hidden from those views.

**Use cases**
- At the end of a day or reporting cycle, operations uploads the latest accounts-receivable export.
- The collection team refreshes its worklist after the accounts team publishes a new outstanding report.
- A manager reviews upload history to understand which data snapshot is active.
- Operations investigates a bad upload and uses the available rollback control where appropriate.

#### B. People Directory

The People Directory manages internal staff records used in customer assignments and team responsibilities.

**What it provides**
- Staff/person records.
- Name, email and phone details.
- Internal role information.
- A place to maintain the people who participate in sales and collection ownership.

**Use cases**
- Operations adds a new sales representative to the directory.
- An administrator updates a staff member's contact information.
- The organisation keeps the internal team list current before assigning customer portfolios.

#### C. Customer Directory

The Customer Directory manages customer contact and assignment information separately from the live invoice worklist.

**What it provides**
- Add and edit customer records.
- Phone details.
- Multiple **To** email recipients and **CC** recipients.
- Sales representative assignment fields (SRep 1, SRep 2 and SRep 3).
- Export of the customer directory.
- Import/update of contact information from a contacts file.
- Location-based customer grouping.

**Use cases**
- Operations adds a newly onboarded customer before the next invoice upload.
- The team updates To/CC recipients so statements and reminders go to the correct finance contacts.
- A customer portfolio is assigned to the relevant sales representatives.
- The customer directory is exported for review or maintenance.

### 3.7 Credit Limits — customer exposure control

The Credit Limits area compares a customer's outstanding exposure with the credit limit maintained for that customer.

**What it provides**
- Customer credit-limit values.
- Original credit-limit values.
- Search across customers.
- A summary of customers whose limit is exceeded.
- A summary of customers nearing their limit (**80% or more** utilisation).
- A summary of customers with no limit configured.
- Spreadsheet upload for customer credit-limit information.

**Use cases**
- A credit-control user identifies customers whose outstanding balance has exceeded the approved limit.
- A sales or finance manager reviews customers approaching 80% utilisation before accepting further exposure.
- Operations updates credit limits in bulk after receiving an approved limit file.
- A user identifies customer accounts for which no credit limit has been entered.

The feature highlights exposure against configured limits; it does not, by itself, establish that an order or shipment is automatically blocked.

### 3.8 Follow-ups — commitments, reminders and collection history

Follow-ups brings together the team's promises, tasks and next actions so customer conversations lead to trackable work.

#### A. Payment commitments

A commitment records what a customer has promised to pay and when.

**Commitment information**
- Customer.
- Optional invoice association.
- Promised amount.
- Promised date.
- Contact/person who made the commitment.
- Notes or additional context.
- Commitment status.

**Statuses**
- **Pending** — the promise is awaiting fulfilment.
- **Partial** — some of the promised amount has been fulfilled.
- **Fulfilled** — the commitment has been met.
- **Broken** — the promised payment was not made as agreed.

The commitments view provides summary information such as active commitments, total committed amount, broken commitments and past-due commitments. Users can search and filter the register.

**Use cases**
- A customer promises to pay ₹2,00,000 next Friday; the agent records the amount and date.
- Accounts receives part of the promised amount; the commitment is tracked as partial.
- The customer pays the full promised amount; the commitment can be treated as fulfilled.
- The promised date passes without payment; the commitment is identified as broken or requiring follow-up.
- A collection head reviews overdue promises to decide which accounts need escalation.

#### B. Follow-up reminders

Reminders create a task for a customer and a future date/time.

**What they provide**
- Customer association.
- Reminder title.
- Due date/time.
- Additional context or notes.
- Completion status.
- Recurrence options (daily, weekly, monthly or yearly).
- Fixed-date or invoice-triggered reminder behaviour.
- Separate views for active, completed and ongoing reminders.

The source interface describes ongoing reminders as reminders that can reactivate when new invoices match their due-date criteria. Marking the current instance as done acknowledges that instance; it does not necessarily end the ongoing reminder.

**Use cases**
- An agent schedules a call for the date on which a customer said payment would be made.
- A collection head creates a recurring review reminder for a strategic customer.
- A reminder is linked to invoice due-date criteria so it can become relevant again when new matching invoices appear.
- A user checks overdue reminders at the start of the day and completes each task after taking action.

### 3.9 Automation — rule-based collection actions

Automation helps the team apply repeatable collection procedures consistently rather than relying only on manual worklists.

**What it provides**
- Configurable built-in automation categories.
- Enable/disable controls.
- Manual run controls.
- Dry-run/preview to see which customers qualify before executing.
- Customer selection for a run.
- Draft generation for email or WhatsApp actions.
- Run history and information about customers affected by the last run.
- Custom automation rules with conditions and actions.
- Ability to enable, disable, run or delete custom rules.

The application describes automation as capable of being triggered manually or operating on its configured schedule. The exact behaviour of each automation depends on its configuration and the corresponding rule.

**Examples of collection scenarios represented in the application**
- Due-today follow-up.
- Overdue follow-up.
- Sales representative escalation for accounts around 15 days overdue.
- Collection-head escalation for accounts around 20 days overdue.
- Weekly watchlist follow-up.

**Use cases**
- A collection head previews which customers qualify for an overdue reminder before generating drafts.
- The team generates a batch of communication drafts for selected eligible customers.
- An administrator disables an automation temporarily while a process is being reviewed.
- Operations creates a custom rule for a specific overdue or customer condition and a configured action.
- A manager reviews the previous run to understand which customers were affected.

A preview/dry-run is intended to show eligibility without treating the preview as a completed collection action. Automated communications should be reviewed according to the organisation's operating policy before being sent.

### 3.10 Email and WhatsApp communication

The application supports customer communication from customer and invoice worklists and provides configurable message templates.

**What it provides**
- Email actions from customer and invoice records.
- WhatsApp actions from customer and invoice records.
- Customer To and CC recipient information.
- Email and WhatsApp templates.
- Template subject and body content.
- Template-specific recipient tokens and signatures.
- Configurable invoice-table columns used in communications.
- Draft-generation workflows associated with automation.

The settings area includes email configuration options and a choice for how email drafts are opened. The source interface also documents provider configuration fields for supported email integrations.

**Use cases**
- A collection agent sends a reminder about a specific overdue invoice.
- A user opens WhatsApp with the customer's contact details to follow up on a payment.
- An administrator updates the standard reminder wording so the team uses consistent language.
- The business changes which invoice columns appear in outgoing invoice tables.
- A batch of communication drafts is generated for review during an automated collection run.

### 3.11 Forecast — expected collections and projections

Forecast is intended to help the business look ahead at expected receivables and collections rather than only reviewing the current overdue position.

The forecast area contains daily and monthly views.

**What it provides**
- Daily forecast view.
- Monthly forecast view.
- Forecast formula configuration.
- Selectable data components in the formula.
- Editable component weights.
- Formula preview.
- Monthly data table.
- Manual projection entry.
- Excel upload for projections.
- Comparison of actual collections with forecast and user-entered projections.

The monthly view distinguishes past and future months. The interface describes past-month outstanding values as cumulative, including overdues, while future-month values represent invoices due in that month.

**Use cases**
- A finance manager reviews the expected collection position for the coming days.
- Management compares actual receipts with the forecast.
- A user enters a business projection for a future month.
- A team uploads monthly projections from a spreadsheet.
- An administrator adjusts the forecast formula components and weights to reflect the organisation's forecasting approach.

### 3.12 Analytics — trends in receivables performance

Analytics focuses on changes over time using upload snapshots and payment history.

**What it provides**
- Trends based on historical outstanding snapshots.
- Payment-history context.
- DSO (Days Sales Outstanding) trend.
- Daily, weekly and monthly trend views where available.
- Ageing trend over time.
- Monthly overview of outstanding exposure, actual collections, forecast and projections.
- Comparison of selected months, with up to six months selectable in the monthly analysis view.

**Use cases**
- Management checks whether DSO is improving, worsening or remaining stable.
- A finance team compares ageing across reporting periods to see whether overdue exposure is increasing.
- A manager reviews whether collections are keeping pace with the forecast.
- The team compares several months to understand the effect of collection initiatives.

Analytics depends on historical snapshots and payment information being available. If the system has insufficient history, a trend may not yet be displayed.

### 3.13 Reports & Exports — operational and management reporting

Reports provides ready-made reports for collection operations, finance review and management escalation.

**Reports represented in the application**
- **Overdue Invoices** — overdue invoices grouped by customer with ageing buckets.
- **Upcoming (Not Due)** — invoices that are not yet due and the upcoming payment schedule.
- **Weekly Watchlist** — overdue and upcoming invoices for weekly management review.
- **Commitments Register** — commitments with pending, broken and fulfilled status.
- **Sales Rep Alert (15d+)** — customers at least 15 days overdue for sales-representative escalation.
- **Head Escalation (20d+)** — customers at least 20 days overdue for senior-management action.
- **Payments History** — recorded payments with invoice and customer details.
- **Full Collections Report** — a multi-sheet report with summary, invoice detail and overdue breakdown.
- **SRep Report** — sales-representative-wise overdue summary, with a sheet per sales representative.
- **SRep (Shortage) Report** — sales-representative-wise report for shortage-tagged invoices.
- **Customer Summary** — customer-level overdue, not-due and total outstanding summary.

The Reports area also includes:
- **Realisations Report**.
- **Customer Account Statement**.
- Saved report presets, so a user can retain a report configuration for later use.

**Use cases**
- Accounts downloads a payment history for reconciliation.
- A collection head prepares a weekly watchlist for a review meeting.
- Management reviews a full collections report with summary and invoice-level detail.
- A sales manager checks overdue exposure by sales representative.
- A user prepares a customer account statement for a customer query.
- A team saves a frequently used report preset to avoid rebuilding the same selection.

### 3.14 Settings and administration

Settings controls the shared information and user-level configuration needed to operate the application.

**Company information**
- Company name.
- Company logo.
- Company details used in the application, reports and communication signatures.

**Email setup**
- Email provider configuration.
- From email address.
- Provider credentials/settings where applicable.
- How email drafts are opened.

**Templates**
- Email templates.
- WhatsApp templates.
- Custom subject and message body.
- Template signatures.
- Configurable invoice-table columns in communications.

**Users and access**
- Add users.
- Edit user details.
- Assign roles.
- Activate or deactivate users.
- Reset passwords.
- View the role restrictions described by the application.
- View the application as another user where the administrator's access permits.

**Usage logs**
- Per-user activity summaries.
- Actions such as emails, WhatsApp messages and payments.
- Time spent in the application.
- Activity history for operational oversight.

**Upload history**
- Review outstanding-data upload snapshots.
- Review upload details.
- Delete or roll back uploads using the available controls.

**Sidebar navigation**
- Control which navigation items are visible to users.

**My Profile**
- Update personal profile information.
- Change password.
- Adjust appearance preferences.

**User Manual**
- In-application guidance for users, including the Salesman workflow.

**Use cases**
- An administrator onboards a new collection agent and assigns the appropriate role.
- A user updates their password or contact information.
- The company updates its logo and name for use in reports and communications.
- An administrator revises a reminder template.
- A super administrator reviews usage logs to understand team activity.
- An authorised administrator changes which sections appear in the navigation.

## 4. End-to-end business workflows

### Workflow A — Refresh the receivables position

1. Operations receives the latest outstanding-invoice export.
2. Operations opens **Master Data → Outstanding Invoices**.
3. The file is uploaded and the system detects/maps the available columns.
4. The upload creates a new snapshot and updates customer/invoice information.
5. The Dashboard and Invoices views reflect the updated receivables position.
6. The team reviews the upload history if it needs to investigate a previous upload.

### Workflow B — Collect an overdue invoice

1. A collection agent opens the Dashboard or Invoices.
2. The agent filters for overdue invoices or searches for a customer/invoice number.
3. The agent checks the outstanding amount, due date and days overdue.
4. The agent contacts the customer by email or WhatsApp.
5. The agent records the customer's response as a note and, if a payment date/amount is promised, creates a commitment.
6. The agent creates a reminder for the next follow-up.
7. The team monitors whether the commitment is fulfilled.

### Workflow C — Record and reconcile a payment

1. Accounts receives confirmation of a customer payment.
2. Accounts opens Payments and selects the customer and invoice.
3. The payment amount, date and transaction reference are entered.
4. The payment is saved against the invoice.
5. The invoice's outstanding position is recalculated/updated.
6. The payment appears in the payment history and relevant reports.

Alternatively, when a new outstanding snapshot is uploaded, a reduction in an invoice's outstanding balance can be represented as an inferred payment.

### Workflow D — Escalate an overdue account

1. The team identifies an account in the overdue ageing buckets.
2. The customer can be pinned in Monitoring for continued visibility.
3. Follow-up reminders and commitments are reviewed.
4. Automation previews or identifies customers meeting escalation conditions.
5. Sales representative or collection-head escalation reports are generated.
6. Management reviews the account and agrees the next collection action.

### Workflow E — Review performance

1. The team maintains regular outstanding snapshots and payment records.
2. Management reviews Dashboard totals and overdue ageing.
3. Analytics is used to review DSO and ageing trends.
4. Forecast is used to compare expected collections with actual receipts and projections.
5. Reports are exported for weekly, monthly or customer-specific review.

## 5. Important business concepts

| Term | Meaning in Collections |
|---|---|
| **Outstanding** | Amount still due on an invoice/customer account. |
| **Overdue** | Outstanding amount on an invoice whose due date has passed. |
| **Not yet due** | Outstanding amount on an invoice whose due date has not yet arrived. |
| **Ageing** | Grouping overdue exposure by how long it has been overdue. |
| **Snapshot** | A dated record of the outstanding-invoice position received through an upload. |
| **Inferred payment** | A payment indication derived from a decrease in outstanding amount between snapshots. |
| **Commitment** | A customer's stated promise to pay a specified amount by a specified date. |
| **Reminder** | A scheduled task for a future collection action. |
| **Snooze** | Temporarily defer a customer's appearance in normal collection work. |
| **Pinned customer** | A customer deliberately kept visible in Monitoring. |
| **Credit utilisation** | Outstanding exposure compared with the customer's configured credit limit. |
| **DSO** | Days Sales Outstanding, a measure used to understand how long receivables take to be collected. |

## 6. How the modules work together

Collections is designed so that each area contributes to a shared collection process:

- **Master Data** supplies current invoice data, customer contacts and staff assignments.
- **Dashboard** identifies where collection attention is required.
- **Customers** provides the customer-level relationship and contact context.
- **Invoices** provides the invoice-level detail behind the balance.
- **Follow-ups** records what the customer said and what the team must do next.
- **Payments** records receipts and supports reconciliation.
- **Monitoring** keeps priority accounts visible.
- **Credit Limits** highlights customer exposure against approved limits.
- **Automation** standardises repeatable follow-up and escalation procedures.
- **Forecast and Analytics** help management understand future collections and historical performance.
- **Reports** turns the operational data into reviewable and shareable outputs.
- **Settings** maintains users, templates, company information and operational controls.

## 7. Operational notes and boundaries

- The system's collection position is only as current as the invoice data and payments entered or uploaded.
- Historical trend analysis requires multiple snapshots and payment history; a newly installed or newly populated system may not have enough history for every trend.
- A decrease in outstanding balance between uploads can be identified as an inferred payment. It is distinct from a manually confirmed receipt.
- Customer pinning, snoozing, reminders and commitments are workflow aids; they do not themselves constitute receipt of funds.
- Credit-limit indicators highlight exposure; the presence of a limit warning should not be interpreted as an automatic order-blocking control.
- Automation eligibility and actions depend on the configured rules and schedule. A preview is a review step, not proof that a message was delivered.
- Actual email/WhatsApp delivery depends on the configured communication method and the user's action or enabled integration.
- Role-based visibility and permissions depend on the user's configured role and the system's access rules.

## 8. Intended outcome

The purpose of Collections is to make receivables management more visible, consistent and accountable. It helps the organisation answer five everyday questions:

1. **What is outstanding, and how much is overdue?**
2. **Which customers and invoices need attention first?**
3. **Who owns the customer relationship and the next action?**
4. **What has the customer promised, and what payments have actually been received?**
5. **Are collections improving, and what should management expect next?**

By bringing invoice data, customer ownership, follow-up activity, payment records, automation, forecasting and reporting into one workflow, Collections helps teams move from simply tracking overdue balances to actively managing the process of collecting them.
