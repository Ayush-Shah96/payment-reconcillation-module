"""Collections FastAPI application; uses the existing PostgreSQL schema plus immutable forecast snapshot tables."""
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from core.settings import settings, validate_production_settings
from core.database import engine
from core import response_cache
from core.security import decode_token
from core.tab_access import FULL_ACCESS_ROLES, TAB_ACCESS_SETTING_PREFIX, normalize_tab_access
from sqlalchemy import text
from urllib.parse import parse_qs

from apps.users.auth_routes import router as authentication_router
from apps.users.admin_routes import router as administration_router
from apps.customers.routes import router as customers_router
from apps.customers.master import router as customer_master_router
from apps.customers.invoice_routes import router as invoices_router
from apps.reconciliation.payment_routes import router as payments_router
from apps.reconciliation.collection_view import router as payment_collection_router
from apps.followups.commitment_routes import router as commitments_router
from apps.followups.reminder_routes import router as reminders_router
from apps.reports.snapshot_routes import router as snapshots_router
from apps.reports.routes import router as reports_router
from apps.followups.template_routes import router as templates_router
from apps.followups.automation_routes import router as automation_router
from apps.followups.action_routes import router as actions_router
from apps.users.staff_routes import router as staff_router
from apps.users.routes import router as users_router
from apps.reports.analytics_routes import router as analytics_router
from apps.reports.discount_run_routes import router as discount_run_router
from apps.uploads.routes import router as uploads_router
from apps.reconciliation.routes import router as reconciliation_router
from apps.reconciliation.day_analysis import router as reconciliation_day_router
from apps.reconciliation.cheques import router as reconciliation_cheque_router
from apps.reconciliation.bookledger import router as reconciliation_ledger_router
from apps.sales.routes import router as sales_router
from apps.reconciliation.store import ensure_table as ensure_reconciliation_schema
from apps.users.settings_routes import router as settings_router
from apps.users.mapping import router as mapping_router
from apps.followups.workflow_routes import router as workflow_router
from apps.followups.workspace_routes import router as workspace_router
from core.health import router as health_router
from core.common import EXPECTED_TABLES, OPTIONAL_TABLES

validate_production_settings()

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Reconciliation schema changes happen once at startup, not per request.
    # ensure_reconciliation_schema takes a PostgreSQL advisory transaction lock,
    # so multiple Uvicorn workers cannot race through ALTER TABLE statements.
    with engine.begin() as connection:
        ensure_reconciliation_schema(connection)
    # Forecast engine schema + one-time backfill of frozen Collected (idempotent, advisory-locked).
    from sqlalchemy import text as _text
    from core.database import SessionLocal
    from apps.reports.outstanding_ledger import ensure_ledger, backfill_collected
    try:
        with SessionLocal() as _db:
            _db.execute(_text("SELECT pg_advisory_xact_lock(724001)"))
            ensure_ledger(_db)
            backfill_collected(_db)
            from apps.reconciliation.collected import sync_register
            sync_register(_db)   # fixes the go-live date of the Collected register
            _db.commit()
        with SessionLocal() as _db:
            try:
                from core.tab_access import open_all_tabs_once
                _db.execute(_text("SELECT pg_advisory_xact_lock(724003)"))
                open_all_tabs_once(_db)
                _db.commit()
            except Exception:
                _db.rollback()
                import logging
                logging.getLogger(__name__).exception("App access default check failed")
        with SessionLocal() as _db:
            try:
                from apps.users.osmap import ensure_schema as _ensure_os_map
                _ensure_os_map(_db)
                _db.commit()
                from apps.users.osmap import ensure_role_value as _ensure_role, role_value_present as _role_there
                _why = None if _role_there(_db) else _ensure_role(_db.get_bind())      # only tries when the role is missing
                if _why:
                    import logging
                    logging.getLogger(__name__).warning("Could not add the ACCOUNTANT role value: %s. Run once as the database owner: ALTER TYPE public.\"UserRole\" ADD VALUE IF NOT EXISTS 'ACCOUNTANT';", _why)
            except Exception:
                _db.rollback()
                import logging
                logging.getLogger(__name__).exception("Map OS table check failed")
        with SessionLocal() as _db:
            try:
                from apps.sales.sync import ensure_sales_schema
                ensure_sales_schema(_db)
                _db.commit()
                from apps.sales.sync import provision_profiles
                provision_profiles(_db)
                _db.commit()
            except Exception:           # Sales Tracker tables not installed on this database
                _db.rollback()
    except Exception:  # never block API start-up on the forecast backfill
        import logging
        logging.getLogger(__name__).exception("Forecast engine start-up check failed")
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


# Requests made by more than one page are granted when at least one of those
# enabled pages needs the shared endpoint. Page routes themselves are guarded
# in the frontend; exclusive backend modules are guarded here as well.
def _api_tab_requirements(path: str, method: str, query: str = ""):
    for prefix in ("/api/v1", "/api"):
        if path == prefix or path.startswith(prefix + "/"):
            path = path[len(prefix):] or "/"
            break

    if path == "/users/me/tab-access":
        return None
    if path.startswith("/sales"):
        return ("sales",)
    if path == "/users/me/tab-access":
        return None
    if path == "/users/change-password" or path.startswith("/auth/change-password"):
        return ("settings",)
    if path.startswith("/analytics/discounting-option"):
        return ("discounting-option",)
    if path.startswith(("/master-data/customer-average-payment-days", "/master-data/customer-master")):
        return ("upload",)
    if path.startswith("/reconciliation/upload"):
        return ("upload",)
    if path.startswith("/reconciliation/sales") or (path.startswith("/reconciliation/") and path.endswith(("/allocations", "/salesperson"))):
        return ("payments", "reconciliation")       # salesmen work their receipts from the Payments page
    if path.startswith("/reconciliation/consolidated"):
        return ("upload", "reconciliation")         # offered right after an upload, and on the Reconcillation page
    if path.startswith("/reconciliation"):
        return ("reconciliation",)
    if path.startswith("/analytics/forecast") or path.startswith("/forecast"):
        return ("forecast",)
    if path.startswith("/customers/credit-limits"):
        return ("credit-limit",)
    if path.startswith(("/customers/directory", "/customers/groups", "/customers/staff")):
        return ("upload",)
    if path.startswith("/invoices/extra-fields"):
        return ("settings",)
    if path.startswith("/invoices/salesmen"):
        return ("dashboard", "invoices")
    if path.startswith(("/payments", "/payment-collection")):
        return ("payments",)
    if path.startswith("/upload"):
        # The legacy upload endpoint handles both master-data files and
        # payment imports. Keep their permissions distinct by upload type.
        query_values = parse_qs(query)
        upload_type = (query_values.get("type") or query_values.get("kind") or ["outstanding"])[0].lower()
        return ("payments",) if upload_type in ("payment", "payments") else ("upload",)
    if path.startswith("/reminders/unresolved-count"):
        return ("follow-up",)
    if path.startswith("/reminders"):
        return ("follow-up",)
    if path.startswith("/commitments"):
        return ("dashboard", "follow-up")
    if path.startswith("/users"):
        return ("settings",)
    if path.startswith(("/auth/impersonate", "/reset", "/seed", "/admin/reset", "/cron/automations")):
        return ("settings",)
    if path.startswith("/workflow/notifications"):
        return ("follow-up",)
    if path.startswith("/settings"):
        return ("settings",) if method not in ("GET", "HEAD") else None
    if path.startswith("/automation"):
        return ("settings",)
    if path.startswith(("/reports", "/report-configs", "/analytics/aging", "/analytics/snapshots", "/snapshots")):
        return ("forecast", "settings")
    if path.startswith("/stats"):
        return ("dashboard",)
    if path.startswith("/customers"):
        return ("dashboard", "follow-up", "forecast", "invoices", "credit-limit", "settings")
    if path.startswith("/invoices"):
        return ("dashboard", "forecast", "invoices", "payments", "settings")
    if path.startswith("/staff"):
        return ("dashboard", "upload", "payments", "settings")
    if path.startswith("/actions") or path.startswith("/email"):
        return ("dashboard", "follow-up", "invoices", "payments", "settings")
    if path.startswith("/templates"):
        return ("dashboard", "follow-up", "invoices", "payments", "settings")
    return None


# Server side of the per-view switches, for the data that only one view shows. A request passes if any listed view is on.
_API_VIEW_REQUIREMENTS = (
    ("/payment-collection", ("payments.collection",)),
    ("/payments/discounts", ("payments.discounts",)),
    ("/reconciliation/sales/collections", ("payments.collected",)),
    ("/reconciliation/sales/receipts", ("payments.invoices",)),
    ("/reconciliation/day-analysis", ("reconciliation.analysis",)),
    ("/reconciliation/statement-lines", ("reconciliation.statement",)),
    ("/reconciliation/approved-invoices", ("reconciliation.approved",)),
    ("/master-data/reports", ("upload.reports",)),
    ("/master-data/customer-master/download", ("upload.directory.data", "upload.reports")),
    ("/master-data/customer-master", ("upload.directory.data",)),
    ("/reconciliation/upload/statements", ("upload.statements.statements",)),
    ("/reconciliation/upload/cheques", ("upload.statements.cheques",)),
    ("/reconciliation/upload/ledger", ("upload.statements.ledgers",)),
)


def _api_view_requirements(path: str):
    for prefix in ("/api/v1", "/api"):
        if path.startswith(prefix + "/"):
            path = path[len(prefix):]
            break
    return next((views for start, views in _API_VIEW_REQUIREMENTS if path == start or path.startswith(start + "/")), None)


@app.middleware("http")
async def request_timing(request: Request, call_next):
    """Expose server processing time without logging request bodies or sensitive query values."""
    import logging
    from time import perf_counter
    started = perf_counter()
    try:
        response = await call_next(request)
        elapsed_ms = (perf_counter() - started) * 1000
        response.headers["X-Process-Time-Ms"] = f"{elapsed_ms:.1f}"
        if request.url.path.startswith("/api/") and elapsed_ms >= 500:
            logging.getLogger("collections.performance").warning(
                "Slow API request method=%s path=%s status=%s duration_ms=%.1f",
                request.method, request.url.path, response.status_code, elapsed_ms
            )
        return response
    except Exception:
        elapsed_ms = (perf_counter() - started) * 1000
        logging.getLogger("collections.performance").exception(
            "API request failed method=%s path=%s duration_ms=%.1f",
            request.method, request.url.path, elapsed_ms
        )
        raise


@app.middleware("http")
async def cache_reads_and_invalidate_on_writes(request: Request, call_next):
    """API payload caching is intentionally browser-local (IndexedDB), not server-side."""
    return await call_next(request)


@app.middleware("http")
async def enforce_user_tab_access(request: Request, call_next):
    if request.method == "OPTIONS":
        return await call_next(request)
    required_tabs = _api_tab_requirements(request.url.path, request.method, request.url.query)
    views = _api_view_requirements(request.url.path)
    if not required_tabs and not views:
        return await call_next(request)

    token = request.cookies.get("impersonate_token")
    # Prefer a valid impersonation session, but ignore an expired/corrupt cookie
    # and fall back to the normal bearer token. Otherwise a stale cookie can
    # force every authenticated API request to return 401.
    if token:
        try:
            decode_token(token)
        except HTTPException:
            token = None
    if not token:
        authorization = request.headers.get("authorization", "")
        if authorization.lower().startswith("bearer "):
            token = authorization.split(" ", 1)[1].strip()
    # Let the route's normal authentication dependency produce its 401 response
    # when no session token is supplied.
    if not token:
        return await call_next(request)

    try:
        payload = decode_token(token)
        user_id = str(payload.get("sub") or "")
        verdict = response_cache.get_access(user_id)
        if verdict is None:
            with engine.connect() as connection:
                account = connection.execute(
                    text('SELECT id,role::text AS role,"isActive" AS active FROM public."User" WHERE id=:id'),
                    {"id": user_id},
                ).mappings().first()
                if not account or not account["active"]:
                    return JSONResponse(status_code=401, content={"detail": "Account is inactive or session has expired"})
                tabs = None
                if account["role"] not in FULL_ACCESS_ROLES:
                    setting = connection.execute(
                        text('SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1'),
                        {"key": TAB_ACCESS_SETTING_PREFIX + user_id},
                    ).scalar_one_or_none()
                    tabs = normalize_tab_access(setting)
            verdict = {"tabs": tabs}
            response_cache.put_access(user_id, verdict)
        tabs = verdict["tabs"]
        if tabs is not None and required_tabs and not any(tabs.get(key, False) for key in required_tabs):
            return JSONResponse(status_code=403, content={"detail": "You do not have access to this section"})
        if tabs is not None and views and not any(tabs.get(key, True) for key in views):
            return JSONResponse(status_code=403, content={"detail": "You do not have access to this view"})
    except HTTPException as exc:
        return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
    except Exception:
        # Fail closed for a mapped API when permission state cannot be checked.
        return JSONResponse(status_code=503, content={"detail": "Unable to verify section access"})
    return await call_next(request)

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
        missing, extra = sorted(EXPECTED_TABLES - actual), sorted(actual - EXPECTED_TABLES - OPTIONAL_TABLES)
        if missing or extra:
            raise HTTPException(503, {"database": "connected", "schema": "mismatch", "expectedTableCount": len(EXPECTED_TABLES),
                                      "actualTableCount": len(actual), "missingTables": missing, "extraTables": extra})
        return {"status": "ready", "database": "connected", "expectedTableCount": len(EXPECTED_TABLES),
                "actualTableCount": len(actual), "missingTables": [], "extraTables": [],
                "optionalTablesDetected": sorted(actual & OPTIONAL_TABLES),
                "optionalTablesMissing": sorted(OPTIONAL_TABLES - actual)}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, detail={"status": "not_ready", "error": str(exc)}) from exc

# Compress every large answer that was not already compressed by the cache (outermost middleware).
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=3)

# Keep original paths under both /api and /api/v1.
routers = [
    authentication_router, administration_router, customers_router, customer_master_router, invoices_router, payments_router,
    commitments_router, reminders_router, snapshots_router, reports_router,
    templates_router, automation_router, actions_router, staff_router, users_router,
    analytics_router, discount_run_router, uploads_router, settings_router, workflow_router, workspace_router, health_router, reconciliation_router, reconciliation_cheque_router, reconciliation_ledger_router, sales_router, mapping_router, payment_collection_router, reconciliation_day_router,
]
for api_router in routers:
    app.include_router(api_router, prefix="/api")
    app.include_router(api_router, prefix="/api/v1", include_in_schema=True)
