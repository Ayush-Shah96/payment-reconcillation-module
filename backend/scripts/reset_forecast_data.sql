-- One-time reset of forecast cache/version data only.
-- This deliberately preserves Customer, Invoice, Payment, Snapshot,
-- Commitment, AppSetting, User and all other business data.
BEGIN;

DO $$
BEGIN
    IF to_regclass('public."CollectionsForecastMonth"') IS NOT NULL
       AND to_regclass('public."CollectionsForecastLine"') IS NOT NULL
       AND to_regclass('public."CollectionsForecastRun"') IS NOT NULL THEN
        TRUNCATE TABLE public."CollectionsForecastMonth",
                       public."CollectionsForecastLine",
                       public."CollectionsForecastRun";
    ELSIF to_regclass('public."CollectionsForecastLine"') IS NOT NULL
       AND to_regclass('public."CollectionsForecastRun"') IS NOT NULL THEN
        TRUNCATE TABLE public."CollectionsForecastLine",
                       public."CollectionsForecastRun";
    ELSIF to_regclass('public."CollectionsForecastRun"') IS NOT NULL THEN
        TRUNCATE TABLE public."CollectionsForecastRun";
    END IF;
END $$;

COMMIT;
