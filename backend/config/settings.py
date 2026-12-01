from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from pydantic_settings import BaseSettings, SettingsConfigDict
class Settings(BaseSettings):
    app_name: str = "C9 Corporate"
    environment: str = "development"
    secret_key: str = "development-only-change-me"
    database_url: str = "postgresql+psycopg://DB_USER:DB_PASSWORD@127.0.0.1:5432/collection"
    access_token_minutes: int = 480
    business_timezone: str = "Asia/Kolkata"
    cors_origins: str = "http://localhost:5173"
    upload_dir: str = "./var/uploads"
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = None
    smtp_from: str | None = None
    smtp_use_tls: bool = True
    vertex_enabled: bool = False
    google_cloud_project: str | None = None
    google_cloud_location: str = "us-central1"
    vertex_model: str = "gemini-2.0-flash-001"
    whatsapp_phone_number_id: str | None = None
    whatsapp_access_token: str | None = None
    whatsapp_api_version: str = "v21.0"
    whatsapp_webhook_verify_token: str | None = None
    whatsapp_app_secret: str | None = None
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", case_sensitive=False)
    @property
    def origins(self): return [x.strip() for x in self.cors_origins.split(",") if x.strip()]
settings = Settings()


def validate_production_settings():
    try:
        ZoneInfo(settings.business_timezone)
    except ZoneInfoNotFoundError as exc:
        raise RuntimeError('BUSINESS_TIMEZONE must be a valid IANA timezone') from exc
    if settings.environment.lower() == 'production':
        if settings.secret_key == 'development-only-change-me' or len(settings.secret_key) < 32:
            raise RuntimeError('SECRET_KEY must be a unique random value of at least 32 characters in production')
        if not settings.database_url.startswith(('postgresql://','postgresql+psycopg://')):
            raise RuntimeError('Production DATABASE_URL must use PostgreSQL')
        if '*' in settings.cors_origins:
            raise RuntimeError('Wildcard CORS origins are not permitted in production')
        if settings.whatsapp_phone_number_id and settings.whatsapp_access_token:
            if not settings.whatsapp_webhook_verify_token or not settings.whatsapp_app_secret:
                raise RuntimeError('WhatsApp delivery tracking requires WHATSAPP_WEBHOOK_VERIFY_TOKEN and WHATSAPP_APP_SECRET')
