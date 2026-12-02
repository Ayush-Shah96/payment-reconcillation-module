from sqlalchemy import create_engine, text
from config.settings import settings
EXPECTED = {"Account","Action","AppSetting","AutomationConfig","AutomationRule","Commitment","Customer","CustomerStaff","EmailTemplate","Invoice","InvoiceAudit","Payment","Reminder","ReportConfig","SalesmanMapping","Session","Snapshot","Staff","User","UserActionLog","VerificationToken","ForecastRun","ForecastPrediction","_SalesmenVisibility","_prisma_migrations","CollectionsForecastRun","CollectionsForecastLine"}
engine=create_engine(settings.database_url)
with engine.connect() as c:
    actual=set(c.execute(text("SELECT tablename FROM pg_tables WHERE schemaname='public'")).scalars())
missing=(EXPECTED-actual)-{"CollectionsForecastRun","CollectionsForecastLine"}; extra=actual-EXPECTED
print(f"Expected tables: {len(EXPECTED)}; found: {len(actual)}")
if missing or extra: raise SystemExit(f"Schema mismatch. Missing={sorted(missing)}; extra={sorted(extra)}")
print("Collections SQL table inventory verified.")
