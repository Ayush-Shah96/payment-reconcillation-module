from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


# Resolve .env relative to this backend package, not the shell's current directory.
BACKEND_DIR = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    app_name: str = "C9 Corporate"
    port: int = 8080
    environment: str = "development"
    secret_key: str = "development-only-change-me"
    database_url: str = "postgresql+psycopg://DB_USER:DB_PASSWORD@127.0.0.1:5432/collection"
    access_token_minutes: int = 480
    business_timezone: str = "Asia/Kolkata"
    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"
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

    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    @field_validator("database_url", mode="before")
    @classmethod
    def use_sync_postgresql_driver(cls, value):
        """This backend uses synchronous SQLAlchemy create_engine/SessionLocal."""
        if not isinstance(value, str):
            return value

        value = value.strip().strip('"').strip("'")
        if value.startswith("postgresql+asyncpg://"):
            # Avoid MissingGreenlet: asyncpg must not be used with create_engine().
            return value.replace("postgresql+asyncpg://", "postgresql+psycopg://", 1)
        if value.startswith("postgresql://"):
            # Select psycopg 3 explicitly rather than relying on an implicit driver.
            return value.replace("postgresql://", "postgresql+psycopg://", 1)
        if value.startswith("postgres://"):
            return value.replace("postgres://", "postgresql+psycopg://", 1)
        return value

    @property
    def origins(self):
        return [x.strip() for x in self.cors_origins.split(",") if x.strip()]


settings = Settings()


def validate_production_settings():
    try:
        ZoneInfo(settings.business_timezone)
    except ZoneInfoNotFoundError as exc:
        raise RuntimeError("BUSINESS_TIMEZONE must be a valid IANA timezone") from exc

    if settings.environment.lower() == "production":
        if settings.secret_key == "development-only-change-me" or len(settings.secret_key) < 32:
            raise RuntimeError("SECRET_KEY must be a unique random value of at least 32 characters in production")
        if not settings.database_url.startswith("postgresql+psycopg://"):
            raise RuntimeError("This backend requires a synchronous PostgreSQL URL using psycopg")
        if "*" in settings.cors_origins:
            raise RuntimeError("Wildcard CORS origins are not permitted in production")
        if settings.whatsapp_phone_number_id and settings.whatsapp_access_token:
            if not settings.whatsapp_webhook_verify_token or not settings.whatsapp_app_secret:
                raise RuntimeError(
                    "WhatsApp delivery tracking requires WHATSAPP_WEBHOOK_VERIFY_TOKEN and WHATSAPP_APP_SECRET"
                )
