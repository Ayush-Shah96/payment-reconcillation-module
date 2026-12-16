-- Offers screen: admin-editable offer email formats (built-ins live in code; rows here are overrides and new formats).
BEGIN;
CREATE TABLE IF NOT EXISTS public.sales_offer_format (
    key        text PRIMARY KEY,
    name       text NOT NULL,
    kind       text NOT NULL DEFAULT 'offer' CHECK (kind IN ('offer','withdraw')),
    hint       text,
    subject    text,
    body       text NOT NULL,
    columns    jsonb NOT NULL DEFAULT '[]'::jsonb,
    delivery   text,
    payment    text,
    caption    text,
    sort       integer,
    active     boolean NOT NULL DEFAULT true,
    updated_by text,
    updated_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
