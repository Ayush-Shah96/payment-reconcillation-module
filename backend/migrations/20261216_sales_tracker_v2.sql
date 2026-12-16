-- Sales Tracker v2: C9 rules that the first version did not store.
-- Run after 20261216_sales_tracker.sql (and the seed). Idempotent.
BEGIN;

-- "Confirm and save" for a day. Any later change clears confirmed_at.
CREATE TABLE IF NOT EXISTS public.sales_day (
  salesperson_id text NOT NULL REFERENCES public."User"(id) ON DELETE CASCADE,
  entry_date     date NOT NULL,
  confirmed_at   timestamptz,
  PRIMARY KEY (salesperson_id, entry_date)
);

-- Reports read offers by customer and by day.
CREATE INDEX IF NOT EXISTS ix_sales_offer_customer_date ON public.sales_offer (customer_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS ix_sales_offer_date          ON public.sales_offer (entry_date);
CREATE INDEX IF NOT EXISTS ix_sales_offer_line_offer    ON public.sales_offer_line (offer_id);
CREATE INDEX IF NOT EXISTS ix_sales_meeting_customer    ON public.sales_meeting (customer_id, meeting_date DESC);

COMMIT;
