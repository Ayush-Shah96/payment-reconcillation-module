-- Sales Tracker: "Offered yesterday, not accepted" list. A salesperson can cross a customer out of it.
BEGIN;
CREATE TABLE IF NOT EXISTS public.sales_offer_dismissal (
    salesperson_id text NOT NULL REFERENCES public."User"(id) ON DELETE CASCADE,
    customer_id    text NOT NULL,
    entry_date     date NOT NULL,
    dismissed_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (salesperson_id, customer_id, entry_date)
);
COMMIT;
