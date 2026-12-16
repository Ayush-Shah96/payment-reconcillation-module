-- Offers screen: a salesperson can keep formats of their own. owner_id empty = shared format (admin managed).
BEGIN;
ALTER TABLE public.sales_offer_format ADD COLUMN IF NOT EXISTS owner_id text;
CREATE INDEX IF NOT EXISTS sales_offer_format_owner_idx ON public.sales_offer_format (owner_id);
COMMIT;
