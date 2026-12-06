# Collections Forecast Engine — Complete Technical README

> **Document scope:** This README describes the forecast implementation in the supplied `backend.zip`, distinguishes existing behaviour from recommended corrections, and records the database-quality findings described during the project investigation. It is written for backend developers, database administrators, finance/collections teams, and anyone validating forecast numbers.
>
> **Important status distinction:** Sections marked **Implemented in supplied backend** describe code that exists in the inspected backend package. Sections marked **Known issue** describe behaviour that can distort results. Sections marked **Recommended V2 behaviour** are design requirements and must not be mistaken for already-deployed functionality.

---

## 1. Executive summary

The supplied backend contains two forecast paths:

1. **Deterministic upload-ledger forecast** — the legacy/default engine. It uses the outstanding amount in each outstanding upload and a customer-specific average payment delay from the `Customer Average Payment Days` Excel setting. If a customer cannot be matched unambiguously, it applies a 15-calendar-day fallback. It does not learn payment delays from the `Payment` table.
2. **Hybrid supervised ML overlay** — an optional model in `apps/analytics/ml_forecast.py`. When a compatible trained model artifact exists, it replaces the deterministic forecast for today and future dates up to 182 days. It predicts a seven-day payment-event probability and a payment fraction, then distributes expected collections across days.

The ML model is **not trained automatically** at API startup. A model must be trained explicitly from the configured PostgreSQL database. The archive contains the training code, but not a model artifact trained on the company's `backup.sql`.

### The most important formulae

**Deterministic engine**

```text
Predicted date = Invoice due date + rounded customer average payment delay
```

When that calculated date is already overdue at the time of an upload, the engine assigns the remaining balance to the day after the first upload that observes the invoice as overdue. The current rule does not keep rescheduling that same overdue invoice on every later upload.

**ML engine**

```text
Expected collection in a 7-day window
    = expected open balance
    × probability of any payment in that window
    × expected fraction of balance paid, conditional on payment
```

The expected collection is removed from the model's expected balance before the next seven-day window. That is intended to prevent forecasting the same full balance repeatedly.

---

## 2. Architecture and data flow

```mermaid
flowchart TD
    A[Outstanding Excel upload] --> B[Upload parser and invoice matching]
    B --> C[Update Invoice current state]
    C --> D[Infer payment rows from balance reductions]
    C --> E[Infer closure when invoice disappears]
    B --> F[OutstandingLedger record for upload date]
    F --> G[Deterministic forecast]
    H[Customer Average Payment Days workbook in AppSetting] --> G
    I[Invoice + Customer + Payment] --> J[ML feature and label builder]
    J --> K[Seven-day payment-event classifier]
    J --> L[Partial-payment fraction regressor]
    K --> M[ML daily forecast]
    L --> M
    G --> N[Daily forecast series]
    M --> N
    O[Approved bank receipts] --> P[Collected calculation]
    F --> P
    D --> P
    N --> Q[Daily calendar and monthly totals]
    P --> Q
```

### Main backend files

| File | Responsibility |
|---|---|
| `apps/uploads/routes.py` | Parses outstanding uploads, updates invoice balances, creates inferred payment events, closes disappeared invoices and records the ledger day. |
| `apps/analytics/payment_days.py` | Normalizes customer names and resolves Excel average-payment-day values to unique `Customer.id` values. |
| `apps/analytics/outstanding_ledger.py` | Writes `OutstandingLedger`; calculates Due, Collected and deterministic Forecast; merges saved/rebuilt values and optional ML forecast into a daily series. |
| `apps/analytics/ml_forecast.py` | Builds ML training observations, trains models, loads model artifacts, and predicts invoice-attributed daily collections. |
| `apps/analytics/routes.py` | Exposes forecast, daily calendar, forecast detail, ML status, training and accuracy endpoints. |
| `apps/reconciliation/store.py` | Stores/reads approved receipt totals from `PaymentReceipt`. |
| `apps/payments/routes.py` | Records manual/imported payments and updates the invoice's current outstanding balance. |
| `scripts/train_forecast_ml.py` | Trains an ML model from the PostgreSQL database selected by `DATABASE_URL`. |
| `tests/test_forecast_engine.py` | Database-backed tests for deterministic upload, due, collected, forecast and access-scope behaviour. |
| `tests/test_ml_forecast.py` | Unit and synthetic end-to-end tests for ML features, training and prediction. |

---

## 3. Core data sources

The operational collections system and forecasting system use overlapping but different sources.

| Table / setting | How the forecast uses it | Main limitation |
|---|---|---|
| `Customer` | Stable customer IDs and customer names used to map payment-delay workbook rows. ML also uses customer identity to group prior settlement behaviour. | Name ambiguity is deliberately not resolved with fuzzy matching. |
| `Invoice` | Operational invoice amount, due date, invoice date, current outstanding amount, paid flag, customer ID and salesman. ML uses this as its live invoice state. | The row is mutable. Updating it does not preserve a complete historical version of every invoice state. |
| `Payment` | Deterministic path uses inferred payments for some historical collection reconstruction. ML uses eligible payments as training outcomes and prior-payment features. | Sources have different confidence. Inferred payment dates may be upload-observation dates rather than actual bank dates. |
| `Snapshot` | Identifies outstanding upload batches and their business dates. | A snapshot record does not by itself prove that the upload is a complete, valid master outstanding file. |
| `OutstandingLedger` | One invoice-level outstanding record per customer/invoice key/business upload date, with the customer delay value frozen for that upload. | It only contains dates for which ledger recording ran and rows that entered the ledger. It is not automatically a complete daily history. |
| `AppSetting` | Stores the Customer Average Payment Days workbook payload and forecast display settings. | The delay workbook is an external assumption, not a model trained from payment history. |
| `PaymentReceipt` | Approved receipts are added to Collected on receipt date. Reconciliation can also create/update a `Payment` when the receipt is allocated to an invoice. | The current Collected logic adds approved receipts on top of other collection sources; deduplication against upload reductions is not guaranteed by the inspected code. |
| `Commitment` | Used elsewhere in the collections application. | The supplied ML model does not use commitment dates/statuses as prediction features. |
| `CollectionsForecastRun`, `CollectionsForecastLine`, `CollectionsForecastMonth`, `CollectionsCollectedSnapshot` | Existing/legacy forecast-history storage. The inspected daily engine reads saved runs if present. | The inspected current forecast route does not create a complete immutable daily forecast-vintage history, and the accuracy endpoint says live forecast-vs-actual snapshots are unavailable. |

### `OutstandingLedger` row structure

The backend creates/extends the table with these fields:

- `id`
- `asOn` — business date of the outstanding upload
- `customerId`
- `customerName`
- `invoiceKey` — normalized invoice number used for matching within a customer
- `invoiceNumber`
- `dueDate`
- `outstanding`
- `avgDays`
- `avgDaysSource` — for example `excel`, `default`, `legacy_unmapped`, or `legacy_unverified`
- `salesman`
- `snapshotId`

The unique constraint is `(asOn, customerId, invoiceKey)`. A re-upload for the same `asOn` date replaces that date's ledger rows.

---

## 4. Outstanding upload processing

**Implemented in supplied backend:** `apps/uploads/routes.py` updates the operational invoice state and writes a ledger record in the same upload transaction.

### 4.1 Processing an invoice row

For each valid parsed upload row, the current backend:

1. Resolves/creates the customer and finds an existing invoice by customer and normalized invoice number.
2. Reads the previous invoice outstanding balance when the invoice already exists.
3. Updates or inserts the invoice number, invoice date, due date, credit period, invoice amount, outstanding amount, paid flag, snapshot ID, extra fields, location and salesman details.
4. Sets `isPaid` when the uploaded outstanding amount is effectively zero (the code uses a small tolerance around `0.004`).
5. If the outstanding balance has reduced, calculates the part of the reduction not already represented by existing Payment rows and inserts a `SNAPSHOT_INFERRED` Payment for that difference, dated on the upload's `asOn` date.
6. If the upload's outstanding is zero, marks the invoice fully paid.

The inferred partial-payment row note identifies the previous and new outstanding values and the snapshot ID.

### 4.2 When an invoice disappears from an upload

The upload route also has a missing-invoice closure pass. It attempts to limit this to likely full-master uploads or the previous snapshot's customer scope, but once a customer is selected for the check:

1. An invoice previously marked open but absent from the upload is identified as missing.
2. Its current remaining outstanding amount is written as a `SNAPSHOT_INFERRED` Payment.
3. The invoice outstanding is set to zero and `isPaid` is set to true.
4. The customer's paid/open state is recalculated.

**Known issue:** this is not proof of cash collection. An invoice can disappear because it was cancelled, corrected, omitted from a partial file, reissued, or because an upstream export changed. The current upload logic can turn those cases into inferred payments and apparent collections.

### 4.3 Ledger recording

At the end of the upload, the route calls `record_day(db, as_on, ledger_lines, snapshot_id)`. The ledger only stores positive outstanding invoice lines. If the same customer/invoice appears more than once in the upload, its amounts are merged by customer ID and normalized invoice key.

A subsequent upload on the same `asOn` date deletes and replaces the earlier ledger rows for that date. It does not retain a separate immutable ledger version for every file uploaded on that date.

---

## 5. Customer average payment delay mapping

**Implemented in supplied backend:** `apps/analytics/payment_days.py`.

The Excel workbook is keyed by customer name, but the rest of the system uses stable `Customer.id` values. The mapping is deliberately conservative.

### 5.1 Name normalization

The normalizer:

- Converts non-breaking spaces to ordinary spaces.
- Trims and case-folds the name.
- Keeps alphanumeric tokens.
- Removes punctuation/separators between tokens.
- Normalizes common legal suffix tokens such as `ltd` → `limited`, `pvt` → `private`, `corp` → `corporation`, `inc` → `incorporated`, and `co` → `company`.

It does **not** do fuzzy/partial-name matching.

### 5.2 Match rules

A customer receives an Excel delay only if:

- The workbook row contains a valid non-negative numeric day value.
- All duplicate workbook rows for the normalized name agree on the same value.
- The normalized database name resolves to exactly one database customer.

Otherwise that customer receives the explicit 15-calendar-day default.

The ledger stores both the delay and its source:

- `excel` — unambiguous workbook match.
- `default` — missing workbook match, conflicting workbook duplicate, or ambiguous database name.

### 5.3 Freeze/restamp behaviour

- When a new upload is recorded, its customer delays are frozen into that upload's ledger rows.
- Replacing the Excel workbook does not rewrite all old ledger dates.
- `/api/forecast/recalculate` calls `restamp_latest_avg_days()` and changes the latest upload only.
- Existing legacy ledger rows with `avgDays IS NULL` are labelled `legacy_unmapped`; the deterministic forecast SQL filters out `avgDays IS NULL`, so those rows do **not** automatically receive the 15-day fallback.

---

## 6. Deterministic forecast engine

The deterministic engine is implemented in `apps/analytics/outstanding_ledger.py`.

It generates a daily series with three main measures:

- **Due** — outstanding money contractually due on a date.
- **Collected** — reductions or recorded collection events attributed to a date.
- **Forecast** — money the engine expects to be collected on a future date.

### 6.1 Due calculation

For a calendar day `d`:

1. If an outstanding upload exists on `d`, the Due amount is taken from that upload.
2. If `d` is in the future, the latest upload on or before business-today is used as the current outstanding population.
3. Invoice outstanding amounts are grouped by their contractual `dueDate`.
4. The total is the sum of positive ledger outstanding for invoices whose `dueDate = d`.
5. If a historical date has no upload, the engine estimates Due from current Invoice rows and recorded Payment rows, using the paid-by-due amount and paid/closed state available in those mutable tables.

A historical Due value reconstructed from current invoice/payment state is marked as estimated. It is not equivalent to an immutable historical outstanding snapshot.

### 6.2 Customer delay and expected date

For each positive outstanding ledger row:

```text
average_delay_days = ROUND(OutstandingLedger.avgDays)
nominal_expected_date = dueDate + average_delay_days
```

The SQL uses PostgreSQL `ROUND(avgDays)::int`.

### 6.3 Forecast calculation from uploads

For each calendar date `d`, the engine chooses the latest upload strictly before `d`.

For each invoice in that upload:

- If `nominal_expected_date > upload_date`, predicted date is `nominal_expected_date`.
- If `nominal_expected_date <= upload_date`, predicted date is `upload_date + 1 day`, but only if the previous upload did not already show the same invoice as overdue under the same delay assumption (or the invoice is new/absent from the previous ledger comparison).
- Forecast amount is the invoice's remaining outstanding amount in the selected upload.

In simplified form:

```text
if dueDate + roundedDelay > uploadDate:
    predictedDate = dueDate + roundedDelay
else:
    predictedDate = uploadDate + 1 day   # first upload that observes it overdue
```

The SQL's previous-upload test is what makes this a one-time late rescheduling rule rather than a daily rolling forecast.

**Known issue:** once an invoice was already marked overdue in the previous upload, the current deterministic SQL does not continually reschedule it. An invoice can therefore remain open but receive no later deterministic collection date.

### 6.4 Collected calculation on an upload date

For two consecutive upload dates `previousUpload` and `currentUpload`, each invoice is matched by `(customerId, invoiceKey)`.

```text
invoice_reduction = MAX(0, previous_outstanding - current_outstanding)
```

If an invoice existed in the previous upload but is absent in the current upload, `current_outstanding` is treated as zero for this comparison. Therefore its full previous outstanding is counted as a reduction.

The daily upload-derived Collected total is the sum of these positive invoice-level reductions.

Important characteristics of this calculation:

- Increases in outstanding are not subtracted from reductions on other invoices.
- New invoices do not offset reductions.
- A disappearance counts as a full reduction.
- It records a movement in outstanding, not necessarily a confirmed bank receipt.

### 6.5 Collected on dates without uploads

The daily series applies these fallback sources:

1. On upload dates, use the outstanding-ledger reduction calculation when a previous upload is available.
2. If no upload-derived Collected value exists for a past date and that date is on/after the first recorded `SNAPSHOT_INFERRED` payment date, use the `Payment` rows where `source='SNAPSHOT_INFERRED'` for that date.
3. Add approved `PaymentReceipt` amounts by `receiptDate` when the reconciliation table exists.
4. If no qualifying source is available before the first observed payment date, the value remains `null` rather than being represented as a verified zero.

Manual and file-upload Payment rows are not the fallback used by `payments_collected_by_day()`; that query selects `SNAPSHOT_INFERRED` only.

**Known issue — receipts can be counted twice:** the reconciliation flow can create/update a Payment when a receipt is allocated to an invoice, and the Collected series adds approved receipt totals on top of the base upload/payment figure. The inspected code does not deduplicate an approved receipt against an outstanding-ledger reduction. A receipt represented in both layers can therefore overstate Collected.

### 6.6 Historical forecast reconstruction

Where a historical date has neither an upload-based forecast nor a saved forecast run, the engine rebuilds an estimate from current Invoice rows and `SNAPSHOT_INFERRED` Payment rows.

It uses the current Excel delay profile (or 15-day default), not necessarily the customer delay assumption that existed historically. It subtracts snapshot-inferred payments up to the day before the forecast date. It applies the same nominal due date plus delay / one-time first-overdue rule.

**Known issue:** this reconstruction uses today's mutable Invoice data and the currently available delay workbook. It is not a true as-of historical forecast and may differ from what the application would have forecast on that historic date. Manual/imported Payment history is not used as the payment-drop series in this reconstruction.

### 6.7 Saved forecast runs

If `CollectionsForecastRun` and `CollectionsForecastLine` exist, the daily series can read saved forecast lines. For each target date it selects the latest saved run whose `runDate` is on or before that date and reads its `FORECAST` lines for the target predicted date.

The inspected daily forecast route is read-oriented. The existence of old forecast tables/rows should not be interpreted as proof that the current path is continuously creating immutable forecast vintages.

### 6.8 Monthly totals

The monthly API does not run a separate monthly forecasting algorithm. It:

1. Builds the daily series for the requested month range.
2. Sums each non-null daily Due, Collected and Forecast value.
3. Counts how many days supplied each metric.
4. Uses the rounded whole-rupee daily cell values so the monthly total equals the sum of the daily calendar cells.

The monthly endpoint is `/api/analytics/forecast`; the daily calendar endpoint is `/api/forecast/daily?month=YYYY-MM`.

---

## 7. Hybrid ML forecast model

**Implemented in supplied backend:** `apps/analytics/ml_forecast.py`.

The model is a supervised-learning overlay, not an LLM and not a deep neural network. It uses scikit-learn histogram gradient boosting.

### 7.1 What the trainer reads

The training query reads:

- `Invoice`: invoice ID, customer ID, invoice number, invoice date, due date, invoice amount, current outstanding, paid flag and salesman.
- `Customer`: customer name.
- `Payment`: invoice ID, amount, payment date, source and note.

It does not directly read:

- `OutstandingLedger`
- `Snapshot`
- `PaymentReceipt`
- `Commitment`
- Customer Average Payment Days Excel rows

The trainer reads PostgreSQL tables. It does **not** parse the `.sql` dump file itself. The dump must first be restored into a PostgreSQL database, and `DATABASE_URL` must point to that database.

### 7.2 Payment-source weights and exclusions in the supplied code

| Payment source / note | Current ML treatment |
|---|---|
| `MANUAL` | Weight `1.0` |
| `FILE_UPLOAD` | Weight `1.0` |
| `SNAPSHOT_INFERRED` | Weight `0.25` |
| Other sources | Excluded from training event history |
| Note exactly `Marked as paid manually` (case-insensitive after trim) | Excluded |

**Critical data-quality warning:** the 0.25 inferred-payment weight is a compromise in the current implementation; it does not make an inferred event a verified bank receipt. Given the investigation finding that disappearance events can represent cancellations, partial files or reissues, the recommended V2 policy is to exclude unverified disappearances from exact payment-date labels. Snapshot reductions should be treated as interval evidence unless independently confirmed.

### 7.3 Settlement and training-observation construction

The trainer builds payment events per invoice, ordered by payment date.

- It accumulates eligible Payment amounts until cumulative payments reach the original invoice amount (within a small tolerance). The date of the event that crosses that threshold is treated as the settlement date.
- An invoice with no settlement date can still contribute observations when `isPaid=false` and current `outstandingAmount > 0` (an open / right-censored invoice).
- A paid invoice without enough matching Payment evidence is not assigned a fabricated payment date and is not used as a clean settled target.
- The training observation begins at the later of invoice date and 14 days before due date.
- The observation period ends at settlement date, or at the training `as_of` date for open invoices, capped at 365 days after due date.
- Observations are grouped into seven-day windows.
- For open invoices, only complete seven-day windows are used so a partial final week is not incorrectly labelled as a zero-payment week.
- A window is positive if one or more eligible payment events occur in that window.
- The fraction target is `payment amount in that window / open balance at start of window`, capped at 1.0.
- Open invoices supply no-event/right-censored windows when no payment is recorded during a complete window.

Minimum data checks in the current trainer:

- At least 200 invoice-week rows.
- At least 20 positive payment-event weeks.
- At least 15 distinct invoices with payment-event weeks.
- Both positive and negative payment-event classes must be present.

### 7.4 Feature set

The model version `collections-hybrid-ml-1` uses the following invoice-week features:

| Feature | Meaning |
|---|---|
| `log_invoice_amount` | Log-transformed original invoice amount. |
| `log_open_balance` | Log-transformed balance at the start of the observation week. |
| `balance_ratio` | Open balance divided by original invoice amount. |
| `paid_ratio` | Portion of original invoice amount already paid. |
| `days_after_due` | Days relative to due date, capped to the training range. Negative values represent time before due date. |
| `days_since_invoice` | Invoice age in days. |
| `period_index` | Seven-day period index relative to due date. |
| `invoice_payment_count` | Number of eligible payments already observed for the invoice. |
| `invoice_last_payment_gap` | Days since its last eligible payment, or a default when none exists. |
| `customer_prior_settled_count` | Number of customer invoices settled before the observation date. |
| `customer_delay_mean` | Weighted mean days from due date to settlement. |
| `customer_delay_median` | Weighted median settlement delay. |
| `customer_paid_on_or_before_due_rate` | Share of prior settled invoices paid by due date. |
| `customer_paid_within_7_days_rate` | Share paid within seven days after due date. |
| `customer_paid_within_30_days_rate` | Share paid within 30 days after due date. |
| `customer_partial_payment_rate` | Share of prior settled invoices with more than one eligible payment event. |
| `customer_average_installments` | Average number of payment events on prior settled invoices. |
| `customer_last_settlement_gap` | Days since the customer's last completed invoice settlement. |
| `customer_average_invoice_amount_log` | Log of weighted average original invoice amount for prior settled invoices. |
| `due_month` | The implementation currently supplies `period_start.month` (the observation-window start month), despite the feature's `due_month` name. |
| `period_weekday` | Weekday of the seven-day observation period start. |

Customer history is cut off at the observation period start. Only settlements before that cutoff can contribute to that observation's customer-history features. This is the main look-ahead/leakage safeguard in the feature construction.

In the current code, customer behaviour history is built from invoices that reached full settlement; an invoice still partially open does not yet become a settled-history observation.
The source query converts `paymentDate` to a SQL `date` with `::date`; the ML pipeline therefore inherits the same legacy timestamp/session-timezone risk described in Section 10.3.

### 7.5 Model algorithms

**Model 1 — seven-day collection-event classifier**

- Algorithm: `HistGradientBoostingClassifier`.
- Predicts probability of at least one eligible payment event in the next seven-day window, conditional on the invoice remaining open at the start of the window.
- Uses a histogram gradient-boosted decision-tree ensemble.

**Model 2 — conditional partial-payment fraction regressor**

- Algorithm: `HistGradientBoostingRegressor` with absolute-error loss.
- Trained only on positive payment windows.
- Predicts the fraction of the then-open balance that is paid in a window, conditional on a payment event.
- If fewer than 30 positive windows are available for the amount model, the current code uses the median historical payment fraction as a fallback.

The current backend does not use CatBoost or LightGBM. The implementation in this archive uses scikit-learn `HistGradientBoostingClassifier` and `HistGradientBoostingRegressor`.

### 7.6 Model validation and artifact creation

The trainer splits by invoice due-date cohort, holding out newer invoice cohorts so an invoice's earlier windows do not leak into training while its later windows are used for validation.

Reported validation diagnostics:

- **Brier score** for payment-event probabilities (lower is better).
- **ROC-AUC** as a secondary discrimination diagnostic (higher is better; not the primary cash-forecast quality metric).
- **MAE** for the conditional payment fraction (lower is better).

If there are not enough two-class holdout rows, the code reports that a meaningful holdout score is unavailable. If the training partition is too small or contains only one class, it falls back to fitting without a holdout. The README/report must therefore check whether validation metrics are actually populated before treating a training run as evaluated.

The model artifact is written atomically to:

```text
backend/var/models/collections_forecast_ml.joblib
```

The path can be overridden with `FORECAST_ML_MODEL_PATH`. The artifact stores model version, training metadata, validation metrics, the classifier, optional amount model, default amount fraction, and weekday weights. The API caches the loaded artifact and reloads it when its file modification time changes.

### 7.7 ML prediction logic

For each current invoice, prediction skips records that are:

- Marked `isPaid=true`.
- Missing invoice ID, customer ID, due date or invoice date.
- Have non-positive original invoice amount or outstanding balance.
- Have invoice date after the model `as_of` date.

The starting balance comes from the current `Invoice.outstandingAmount`, not from `OutstandingLedger`.

For every seven-day prediction window, the engine:

1. Builds the invoice/customer features as of the window start.
2. Gets event probability `p` from the classifier and clamps it to `[0, 0.98]`.
3. Gets the expected payment fraction `f` from the amount regressor, or the median fallback, and clamps it to `[0.02, 1.0]`.
4. Calculates expected cash:

   ```text
   expected_collection = min(open_balance, open_balance × p × f)
   ```

5. Distributes that expected amount across the days in the seven-day window using the weekday mix learned from historical payment amounts. If no usable weekday mix exists, the fallback is equal weighting across weekdays.
6. Subtracts the expected amount from the model's expected balance before the next seven-day window.
7. Advances the period and recalculates the features for the reduced expected balance.

The prediction horizon is `7 days × 26 weeks = 182 days`. The classifier/amount model only replaces calendar forecast values up to the returned `horizonEnd`.

### 7.8 How ML joins the existing calendar

The daily-series builder first calculates the deterministic ledger forecast. Then it attempts to load and run ML:

- If no valid model artifact exists, `predict_forecast()` returns no ML result and the deterministic forecast remains in use.
- If an artifact exists, today's and future daily values through the ML horizon are overridden with ML values.
- Historical dates are not rewritten by ML.
- Dates after the 182-day ML horizon continue using the deterministic forecast.
- If an ML runtime exception occurs, it is logged and the deterministic forecast remains available.
- Invoice-level `/api/forecast/day?date=YYYY-MM-DD` detail uses ML for today/future when the model is active; otherwise it uses the deterministic upload/saved/rebuilt logic.

The ML output is marked as estimated. It is an expected value, not a guaranteed receipt or commitment.

---

## 8. API endpoints

| Method and path | Function |
|---|---|
| `GET /api/forecast/daily?month=YYYY-MM` | Daily calendar values and metadata for one month. Includes ML status. |
| `GET /api/forecast/day?date=YYYY-MM-DD` | Invoice-level explanation for the selected date. |
| `POST /api/forecast/daily` | Updates display settings such as display unit, week start and prepayment treatment. These settings do not retrain the ML model. |
| `POST /api/forecast/recalculate` | Reapplies the current Customer Average Payment Days mapping to the latest ledger upload only. |
| `GET /api/analytics/forecast` | Monthly view calculated from the same daily-series values. |
| `GET /api/forecast/accuracy` | Returns model holdout information but currently states that immutable live forecast-vs-actual accuracy is unavailable. |
| `GET /api/forecast/ml/status` | Shows whether a compatible ML artifact is available and exposes its training/validation metadata. |
| `POST /api/forecast/ml/train` | Administrator-only training against the backend's configured `DATABASE_URL`. |

Authentication is required by the route handlers. ML training is administrator-only.

---

## 9. Training the ML model from `backup.sql`

The SQL dump is not read directly by the trainer. Restore it into a separate PostgreSQL database, point the backend at that database, and run the training script.

### 9.1 Create and restore a scratch database (Windows PowerShell)

```powershell
createdb -U postgres corporate_ml_training
psql -U postgres -d corporate_ml_training -v ON_ERROR_STOP=1 -f "D:\corporate\backup.sql"
```

Do not restore a test dump over the live application database.

### 9.2 Configure backend database access

From the backend directory:

```powershell
Copy-Item .env.example .env
```

Set `DATABASE_URL` in `.env` to the restored scratch database, for example:

```env
DATABASE_URL=postgresql+psycopg://postgres:YOUR_PASSWORD@localhost:5432/corporate_ml_training
BUSINESS_TIMEZONE=Asia/Kolkata
```

The backend uses the synchronous `psycopg` SQLAlchemy driver.

### 9.3 Install requirements and train

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python scripts/train_forecast_ml.py
```

Training does not change the operational invoice/payment business rows. It reads them and writes the model artifact. The API administrator endpoint can also train against the database configured for the running backend:

```http
POST /api/forecast/ml/train
```

### 9.4 Verify model status

```http
GET /api/forecast/ml/status
```

Check at least:

- `available` and `active` are true.
- `training.invoiceCount`, `training.customerCount`, `training.invoiceWeekRows`, `training.paymentEventWeeks` and `training.invoicesWithPaymentEvents` are plausible.
- `validation.eventBrierScore`, `validation.eventRocAuc` and `validation.amountFractionMae` are populated where sample size permits.
- The reported `trainedAt` is the intended training time.

A successful training run is not proof that the ML model beats the deterministic engine. Compare it on chronological, out-of-time periods and then run it in shadow mode before making it the only source of a finance forecast.

---

## 10. Known limitations and data-quality risks

These are important when interpreting the current numbers. Some are confirmed directly by the supplied backend code; sample-specific values below are from the database investigation described during this project.

### 10.1 Invoice disappearance is treated as payment

**Confirmed in upload code.** The upload process can create a full-balance `SNAPSHOT_INFERRED` payment and mark an invoice paid when the invoice disappears from the selected upload scope.

**Why it is risky:** cancellation, correction, reissue, partial export or omission can look like a collection. This can distort Collected and teach the ML model a false payment event.

### 10.2 Abnormal invoice amount contamination

The backend does not contain a robust quarantine workflow for invoice amounts that are orders of magnitude outside a customer's/item's normal range.

The project investigation reported invoice `H08861` for SHREEJI DYE CHEM at approximately ₹460.75 crore, around 1,000 times the related ₹46 lakh invoice. The disappearance logic then represented the remaining amount as an inferred collection. This finding came from the dump investigation shared for the project; this README task did not independently query the dump.

### 10.3 Payment timestamp/date conversion

The SQL in the current forecast and ML modules frequently uses `paymentDate::date`. `BUSINESS_TIMEZONE` defaults to `Asia/Kolkata`, and business-today is calculated in that timezone, but the raw SQL date casts do not themselves implement a source-aware normalization of legacy payment timestamps.

The project investigation reported legacy rows stored at `18:30:00` UTC to represent IST midnight. A direct `::date` cast can place those rows on the previous calendar date when the database/session timezone is UTC. The exact outcome of `::date` on a `timestamptz` also depends on the PostgreSQL session timezone.

**Do not blindly shift every payment date.** Normalize known legacy timestamp conventions once, based on provenance/write path, and use a canonical IST business date for all newly written collections.

### 10.4 Collected is not the same as bank-verified cash

Upload reductions and snapshot-inferred payments are movement evidence, not necessarily proof of bank receipt. Approved receipts may be added on top of the upload-based reduction. There is no universal event ID/deduplication layer in the inspected Collected aggregation that proves the same cash movement is only counted once across every source.

### 10.5 Gaps between uploads

A missing upload date is not an observed zero-collection date. The current code may use inferred payment rows and approved receipts to fill a past date, but if those feeds are incomplete, it can still show a zero or incomplete figure. The UI/API currently exposes source metadata, but a fully reconciled `observed / partially observed / unknown` completeness state is not implemented as a finance-grade measurement contract.

### 10.6 Current invoice balance versus ledger balance

- Deterministic upload forecast uses `OutstandingLedger` balances from the chosen upload.
- The ML forecast uses current `Invoice.outstandingAmount`.
- Manual Payment workflows update the Invoice balance, but do not retroactively rewrite prior OutstandingLedger snapshots.

Thus the two engines may start from different current balances until a new outstanding upload is recorded. This is one reason their outputs must be compared carefully.

### 10.7 Legacy ledger rows without delay

The new-ledger path records the explicit 15-day fallback. But the SQL forecast filters out rows where `avgDays IS NULL`. Old ledger rows labelled `legacy_unmapped` do not get the default applied at read time.

### 10.8 The ML labels still contain low-confidence inferred payments

The supplied model currently uses `SNAPSHOT_INFERRED` at 0.25 sample weight. That weight reduces their influence but does not turn them into verified payments. Given the reported disappearance anomalies, the recommended production training policy is stricter than the current code.

### 10.9 ML is not yet a live accuracy feedback loop

The current `/api/forecast/accuracy` route explicitly says historical forecast snapshots are not persisted as immutable forecast-vs-actual results. The Brier/ROC-AUC/MAE metrics are training holdout metrics, not realized cash-forecast accuracy.

### 10.10 No live commitments feature in the supplied ML model

The `Commitment` table exists in the operational system, but the current ML feature builder does not use customer-promised dates, amounts, broken commitments or promise-keeping history.

---

## 11. Recommended Forecast Engine V2 behaviour

This section is a target design, not a description of already-implemented code.

### 11.1 Establish a trusted current receivable state

For each invoice, construct one reconciled as-of state with:

- Invoice/customer identifiers.
- Original invoice amount and due date.
- Current outstanding balance.
- Confirmed payment allocations.
- Credit notes, cancellations, write-offs and reversals where supported.
- Last source upload and source freshness.
- Data-quality flags and reason codes.

Do not silently select one source if `Invoice.outstandingAmount`, the latest upload and payment allocation disagree. Mark the invoice for reconciliation and expose the difference.

### 11.2 Use explicit collection-event classes

Every movement should be represented as one of:

| Event type | Meaning | Forecast/ML treatment |
|---|---|---|
| `CONFIRMED_CASH` | Bank receipt/payment with validated amount/date and allocation. | Primary actual collection and ML label. |
| `MANUAL_CONFIRMED` | User-entered payment with source/user/audit trail. | Usable with provenance and quality controls. |
| `BALANCE_REDUCTION_INTERVAL` | Snapshot outstanding fell between two upload dates, but exact cash date is unknown. | Interval-censored evidence; do not invent an exact payment date. |
| `INVOICE_DISAPPEARED_UNVERIFIED` | Invoice missing from an upload without closure proof. | Quarantine; do not call it collected. |
| `CANCELLED_OR_REISSUED` | Invoice formally cancelled/reissued. | Exclude from cash collection labels; retain audit. |
| `CREDIT_NOTE_OR_WRITEOFF` | Non-cash reduction. | Reduce receivable; do not count as cash collected. |

Receipt and Payment links must have a deduplication key so one receipt cannot be counted both as an allocated Payment and as an extra receipt total.

### 11.3 Validate invoice data before it reaches the forecast

Flag at least:

- Extremely large invoice amount compared with customer/item history.
- Quantity × unit-price discrepancy when source columns exist.
- Duplicate invoice number for the same customer.
- Material amount change across uploads.
- Invoice date after payment date.
- Payment before invoice date (unless explicitly justified).
- Outstanding below zero or above invoice amount without a documented reason.
- Invoice disappearance from an upload without verified cancellation/settlement evidence.
- Snapshot total drops that may indicate partial files or incomplete extracts.

A flagged invoice should be quarantined from training/forecasting until resolved; the system must preserve the raw source and audit record.

### 11.4 Canonicalize business dates

Use `Asia/Kolkata` as the business timezone unless the company changes its operating timezone. Define a single conversion policy for:

- date-only values,
- naive timestamps from legacy code,
- UTC timestamps,
- timestamp-with-time-zone values,
- receipt dates and payment dates.

Store or derive a canonical business date explicitly. Apply a one-time, provenance-aware migration for known legacy `18:30 UTC` values. Keep original timestamps and migration audit records.

### 11.5 Correct deterministic fallback

For the deterministic/statistical baseline:

- Current outstanding invoices remain eligible until settled, cancelled, written off or otherwise closed with evidence.
- Overdue invoices are reforecast using their current overdue age and customer behaviour; they must not disappear after one failed forecast date.
- An absent upload produces `unknown/unobserved`, not confirmed `₹0` collected.
- Snapshot reduction date is an interval between two upload dates unless a bank/payment source establishes the actual date.
- Legacy rows without delay receive an explicit mapped fallback or are quarantined; they must not be silently omitted.

### 11.6 Use ML for payment timing and partial amount

Keep the existing two-model design as the first ML baseline, but train only on trusted labels:

1. **Payment hazard model:** probability of receiving any confirmed payment in the next time interval, conditional on the invoice remaining open.
2. **Payment fraction model:** expected portion of the open balance collected, conditional on a payment event.
3. **Customer features:** recent/long-run delay distribution, on-time rate, partial-payment rate, installment count, recency, outstanding exposure and promise-keeping history when reliable.
4. **Invoice features:** amount, remaining balance, due age, invoice age, prior payment amounts/counts, credit period, item/region/salesman where sample sizes support them, and seasonality.
5. **Commitment features:** promised payment date and amount, status, and the customer's historical commitment reliability. Treat a promise as a signal, not guaranteed cash.

For a time bucket `t`:

```text
ExpectedCash(i, t)
  = ExpectedOpenBalance(i, t)
  × P(confirmed payment in t | still open at start of t)
  × E(payment fraction | a payment event occurs in t)
```

Then:

```text
ExpectedOpenBalance(i, t+1)
  = ExpectedOpenBalance(i, t) - ExpectedCash(i, t)
```

Constrain expected cash to `[0, expected open balance]`. Daily allocation should use learned date-level behaviour (ideally customer-specific where data supports it), not assume a promise or upload date is a bank date.

### 11.7 Preserve forecast vintages and measure actual accuracy

For every model run, store an immutable record of:

- `as_of` timestamp/business date.
- Model version and artifact hash.
- Input data watermark / latest snapshot ID.
- Invoice-level open balance and features used.
- Daily predicted amounts/probabilities.
- Data-quality flags and confidence/source.

Later compare the vintage with de-duplicated actual receipts. Evaluate weekly and monthly WAPE, forecast bias, timing error, probability calibration and customer-level performance. Use walk-forward chronological backtests. Do not train/test randomly across invoice-week rows because windows from one invoice can leak across splits.

---

## 12. Recommended rollout and acceptance criteria

### Phase 1 — Data correctness

- Confirm the source of every Payment row.
- Normalize legacy payment dates safely.
- Stop treating unverified disappeared invoices as cash.
- Add invoice amount validation and anomaly quarantine.
- Deduplicate approved receipt totals against allocated Payment and upload reductions.
- Represent dates without reliable actuals as unobserved/unknown.

**Acceptance:** the same receipt is counted once; a disappeared/cancelled invoice does not inflate cash; IST business date is consistent across payment, receipt and upload logic.

### Phase 2 — Deterministic engine repair

- Reconcile invoice state against latest upload and Payments.
- Reforecast still-open overdue balances every run.
- Fix legacy missing-delay handling.
- Preserve source labels and explainability at invoice/day level.

**Acceptance:** no open invoice disappears from future forecast solely because its first predicted date passed; totals never exceed current outstanding; daily and monthly sums reconcile.

### Phase 3 — ML model training and backtest

- Build training labels from confirmed payments.
- Treat snapshot-only reductions as interval evidence or exclude them from exact-date labels.
- Add features only when available as-of the prediction date.
- Train classifier and fraction regressor.
- Compare against deterministic and customer-statistical baselines.

**Acceptance:** enough training events, meaningful out-of-time metrics, calibrated probabilities, no invoice leakage, and lower cash error than baseline over multiple chronological periods.

### Phase 4 — Shadow mode and production

- Run ML beside deterministic forecast without replacing the live result.
- Persist model vintages and actual outcomes.
- Review differences by customer and invoice.
- Promote ML only after finance/collections validation.

**Acceptance:** model remains stable under retraining, produces explainable invoice contributions, never forecasts more than the available balance, and demonstrably improves forecast accuracy.

---

## 13. Operational interpretation rules

When reading the calendar or report:

- **Due** means contractual amount due on that date, based on the selected upload or an estimated historical reconstruction.
- **Collected** currently means outstanding reduction / recorded inferred payment / approved receipt according to source precedence. It is not guaranteed to be a bank-verified cash number until event reconciliation is completed.
- **Forecast** means the expected amount generated by the deterministic delay rule or, when an artifact is active, the ML expected-value model.
- **Estimated** means the system reconstructed or modelled the value rather than reading a complete same-day historical observation.
- **ML status active** means a compatible artifact file is available. It does not mean the model has been proven better than the baseline.
- **Validation metrics** are holdout model metrics. They are not live forecast accuracy.

For financial reporting, always retain the metric's source and observation coverage alongside its amount.

---

## 14. What this README does not claim

- It does not claim that the sample database cleanup has been applied to production.
- It does not claim the backend automatically detects and quarantines every abnormal invoice.
- It does not claim the current upload process has stopped closing disappeared invoices.
- It does not claim all legacy payment timestamps have been normalized to IST.
- It does not claim `SNAPSHOT_INFERRED` payments are verified cash receipts.
- It does not claim the ML artifact has been trained on the company's `backup.sql`.
- It does not claim live forecast-vs-actual accuracy is available.
- It does not claim the V2 target design in Section 11 is implemented.

The README is a technical description and target design for the supplied backend package. Before a production financial forecast is relied upon, the known data-quality and collection-recognition issues must be corrected and validated against a restored copy of the database.
