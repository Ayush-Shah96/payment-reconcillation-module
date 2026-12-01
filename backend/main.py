"""Collections FastAPI application; uses the original 23-table PostgreSQL DB."""
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from config.settings import settings, validate_production_settings
from infrastructure.database.session import engine
from sqlalchemy import text

from apps.authentication.routes import router as authentication_router
from apps.administration.routes import router as administration_router
from apps.customers.routes import router as customers_router
from apps.invoices.routes import router as invoices_router
from apps.payments.routes import router as payments_router
from apps.commitments.routes import router as commitments_router
from apps.reminders.routes import router as reminders_router
from apps.snapshots.routes import router as snapshots_router
from apps.reports.routes import router as reports_router
from apps.templates.routes import router as templates_router
from apps.automation.routes import router as automation_router
from apps.actions.routes import router as actions_router
from apps.staff.routes import router as staff_router
from apps.users.routes import router as users_router
from apps.analytics.routes import router as analytics_router
from apps.uploads.routes import router as uploads_router
from apps.settings.routes import router as settings_router
from apps.workflow.routes import router as workflow_router
from apps.health.routes import router as health_router

validate_production_settings()

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Deliberately no create_all(), migration, seed, or schema mutation here.
    yield

app = FastAPI(
    title=settings.app_name,
    version="2.1.0-legacy23",
    description="Collections API using the existing Prisma 23-table PostgreSQL schema.",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Requested-With"],
)

@app.get("/api/health", tags=["Health"])
def health():
    return {"status": "ok", "application": settings.app_name, "schema": "legacy-23-table"}

@app.get("/api/health/ready", tags=["Health"])
def readiness():
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
            actual = set(connection.execute(text(
                "SELECT tablename FROM pg_tables WHERE schemaname='public'"
            )).scalars())
        expected = {
            "Account", "Action", "AppSetting", "AutomationConfig", "AutomationRule",
            "Commitment", "Customer", "CustomerStaff", "EmailTemplate", "Invoice",
            "InvoiceAudit", "Payment", "Reminder", "ReportConfig", "SalesmanMapping",
            "Session", "Snapshot", "Staff", "User", "UserActionLog",
            "VerificationToken", "_SalesmenVisibility", "_prisma_migrations",
        }
        missing, extra = sorted(expected - actual), sorted(actual - expected)
        if missing or extra:
            raise HTTPException(503, {"database": "connected", "schema": "mismatch", "expectedTableCount": 23,
                                      "actualTableCount": len(actual), "missingTables": missing, "extraTables": extra})
        return {"status": "ready", "database": "connected", "expectedTableCount": 23,
                "actualTableCount": len(actual), "missingTables": [], "extraTables": []}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, detail={"status": "not_ready", "error": str(exc)}) from exc

# Keep original paths under both /api and /api/v1.
routers = [
    authentication_router, administration_router, customers_router, invoices_router, payments_router,
    commitments_router, reminders_router, snapshots_router, reports_router,
    templates_router, automation_router, actions_router, staff_router, users_router,
    analytics_router, uploads_router, settings_router, workflow_router, health_router,
]
for api_router in routers:
    app.include_router(api_router, prefix="/api")
    app.include_router(api_router, prefix="/api/v1", include_in_schema=True)
