-- Sales Tracker: a target per salesperson, chosen by the super admin.
-- metric: 'qty' = tonnes sold (MT), 'value' = value sold in Rs crore. period: the window the amount is for.
-- A salesperson without a row keeps the automatic daily offers / sold targets (company average + boost).
BEGIN;
CREATE TABLE IF NOT EXISTS public.sales_target (
    salesperson_id text PRIMARY KEY REFERENCES public."User"(id) ON DELETE CASCADE,
    metric         text NOT NULL CHECK (metric IN ('qty','value')),
    period         text NOT NULL DEFAULT 'month' CHECK (period IN ('day','week','month')),
    amount         numeric(14,2) NOT NULL CHECK (amount > 0),
    set_by         text REFERENCES public."User"(id) ON DELETE SET NULL,
    updated_at     timestamptz NOT NULL DEFAULT now()
);
COMMIT;
