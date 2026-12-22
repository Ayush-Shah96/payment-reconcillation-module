-- Salesperson priority stars (1-3) on Offers customers. The API adds this itself at start-up;
-- run it once by hand only if the application's database user is not allowed to alter tables.
ALTER TABLE sales_customer ADD COLUMN IF NOT EXISTS priority smallint;
