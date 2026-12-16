-- Sales Tracker: record of offers withdrawn by the salesperson (the withdrawal email is sent from the screen).
BEGIN;
CREATE TABLE IF NOT EXISTS public.sales_offer_withdrawal (
    id             bigserial PRIMARY KEY,
    entry_date     date NOT NULL,
    customer_id    text NOT NULL,
    salesperson_id text NOT NULL REFERENCES public."User"(id) ON DELETE CASCADE,
    quote          jsonb,
    subject        text,
    to_addr        text,
    reason         text,
    withdrawn_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sales_offer_withdrawal_day ON public.sales_offer_withdrawal(entry_date, salesperson_id);
COMMIT;
