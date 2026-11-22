from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from config.settings import settings, validate_production_settings
from infrastructure.database.session import Base, engine
import models
from apps.authentication.routes import router as auth_router
from apps.dashboard.routes import router as dashboard_router
from apps.customers.routes import router as customers_router
from apps.invoices.routes import router as invoices_router
from apps.payments.routes import router as payments_router
from apps.reconciliation.routes import router as reconciliation_router
from apps.followups.routes import router as followups_router
from apps.data_upload.routes import router as uploads_router
from apps.reports.routes import router as reports_router
from apps.administration.routes import router as admin_router
from apps.crm.routes import router as crm_router
from apps.crm.communications import router as communications_router
from apps.workflow.routes import router as workflow_router
validate_production_settings()
@asynccontextmanager
async def lifespan(app):
    # Local development bootstrap only; production schema changes use Alembic.
    if settings.environment == 'development': Base.metadata.create_all(bind=engine)
    yield
app=FastAPI(title=settings.app_name,version='1.1.0',lifespan=lifespan)
app.add_middleware(CORSMiddleware,allow_origins=settings.origins,allow_credentials=True,allow_methods=['*'],allow_headers=['*'])
@app.get('/api/health')
def health(): return {'status':'ok','application':settings.app_name}
routers=[auth_router,dashboard_router,customers_router,invoices_router,payments_router,reconciliation_router,followups_router,uploads_router,reports_router,admin_router,crm_router,communications_router,workflow_router]
for router in routers:
    app.include_router(router,prefix='/api')
    app.include_router(router,prefix='/api/v1',include_in_schema=True)
