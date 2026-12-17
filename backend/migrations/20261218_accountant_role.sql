-- Adds the ACCOUNTANT role to the user role type. Run once as the owner of the type (for example postgres):
--   psql -U postgres -d YOUR_DATABASE -f 20261218_accountant_role.sql
ALTER TYPE public."UserRole" ADD VALUE IF NOT EXISTS 'ACCOUNTANT';
-- Optional, so the application login can manage the type itself in future:
-- ALTER TYPE public."UserRole" OWNER TO your_application_login;
