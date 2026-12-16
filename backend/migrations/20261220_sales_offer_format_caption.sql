-- Offer formats: a caption row above a table, and a default for Payment Terms.
BEGIN;
ALTER TABLE IF EXISTS public.sales_offer_format ADD COLUMN IF NOT EXISTS caption text;
ALTER TABLE IF EXISTS public.sales_offer_format ADD COLUMN IF NOT EXISTS payment text;
COMMIT;
