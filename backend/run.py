"""Run the Collections API using the configured default port (8080)."""
import uvicorn
from config.settings import settings

if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=settings.port, reload=settings.environment.lower() == "development")
