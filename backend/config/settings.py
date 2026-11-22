from pydantic_settings import BaseSettings, SettingsConfigDict
class Settings(BaseSettings):
    app_name: str = "C9 Corporate"
    environment: str = "development"
    secret_key: str = "development-only-change-me"
    database_url: str = "postgresql+psycopg://collection_user:change_me@localhost:5432/collection_db"
    access_token_minutes: int = 480
    cors_origins: str = "http://localhost:5173"
    upload_dir: str = "./var/uploads"
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = None
    smtp_from: str | None = None
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", case_sensitive=False)
    @property
    def origins(self): return [x.strip() for x in self.cors_origins.split(",") if x.strip()]
settings = Settings()


def validate_production_settings():
    if settings.environment.lower() == 'production':
        if settings.secret_key == 'development-only-change-me' or len(settings.secret_key) < 32:
            raise RuntimeError('SECRET_KEY must be a unique random value of at least 32 characters in production')
        if not settings.database_url.startswith(('postgresql://','postgresql+psycopg://')):
            raise RuntimeError('Production DATABASE_URL must use PostgreSQL')
        if '*' in settings.cors_origins:
            raise RuntimeError('Wildcard CORS origins are not permitted in production')
