"""Combined legacy API router, assembled from the domain modules."""
from fastapi import APIRouter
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
from apps.workspace.routes import router as workspace_router
from apps.health.routes import router as health_router
router = APIRouter()
router.include_router(authentication_router)
router.include_router(administration_router)
router.include_router(customers_router)
router.include_router(invoices_router)
router.include_router(payments_router)
router.include_router(commitments_router)
router.include_router(reminders_router)
router.include_router(snapshots_router)
router.include_router(reports_router)
router.include_router(templates_router)
router.include_router(automation_router)
router.include_router(actions_router)
router.include_router(staff_router)
router.include_router(users_router)
router.include_router(analytics_router)
router.include_router(uploads_router)
router.include_router(settings_router)
router.include_router(workflow_router)
router.include_router(workspace_router)
router.include_router(health_router)
