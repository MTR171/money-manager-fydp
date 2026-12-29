import os
from sqlalchemy import create_engine
from sqlalchemy.orm import declarative_base, sessionmaker

# ── Environment & Database URL Configuration ──────────────────────────────────
# Priority:
# 1. DATABASE_URL from environment (PostgreSQL / Supabase / Neon / Render / Heroku)
# 2. POSTGRES_URL from environment
# 3. Local SQLite strictly for explicit local development or test fixtures (SQLITE_DB_PATH)

def is_production_runtime() -> bool:
    """Detect whether the backend is running in a production host environment."""
    is_render = (os.getenv("RENDER") or "").strip().lower() in ("true", "1", "yes")
    env_name = (os.getenv("ENVIRONMENT") or os.getenv("ENV") or "").strip().lower()
    return is_render or env_name in ("production", "prod")


def _normalize_database_url(raw_url: str) -> str:
    """Normalize Postgres connection URLs to use SQLAlchemy's psycopg (v3) driver explicitly."""
    cleaned = raw_url.strip()
    if cleaned.startswith("postgres://"):
        return cleaned.replace("postgres://", "postgresql+psycopg://", 1)
    if cleaned.startswith("postgresql://"):
        return cleaned.replace("postgresql://", "postgresql+psycopg://", 1)
    return cleaned


raw_db_url = (os.getenv("DATABASE_URL") or os.getenv("POSTGRES_URL") or "").strip()
explicit_sqlite = (os.getenv("SQLITE_DB_PATH") or "").strip()

if raw_db_url:
    DATABASE_URL = _normalize_database_url(raw_db_url)
    PERSISTENCE_MODE = "postgresql"
elif is_production_runtime() and not explicit_sqlite:
    raise RuntimeError(
        "DATABASE_URL must be configured in production (RENDER or ENV/ENVIRONMENT=production). "
        "Refusing to fall back to ephemeral local SQLite storage."
    )
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
    if explicit_sqlite:
        sqlite_path = explicit_sqlite
        PERSISTENCE_MODE = "custom-sqlite"
    else:
        sqlite_path = os.path.join(BASE_DIR, "moneymanager.db")
        PERSISTENCE_MODE = "local-sqlite"
    DATABASE_URL = f"sqlite:///{sqlite_path}"


def get_persistence_mode() -> str:
    return PERSISTENCE_MODE

# ── Engine Configuration ─────────────────────────────────────────────────────
engine_kwargs = {
    "pool_pre_ping": True,  # Automatically detect and reconnect dropped/stale connections
}

if DATABASE_URL.startswith("sqlite"):
    engine_kwargs["connect_args"] = {"check_same_thread": False, "timeout": 30}
else:
    # PostgreSQL connection pool settings for cloud deployments
    engine_kwargs["pool_size"] = int(os.getenv("DB_POOL_SIZE", "10"))
    engine_kwargs["max_overflow"] = int(os.getenv("DB_MAX_OVERFLOW", "20"))
    engine_kwargs["pool_recycle"] = int(os.getenv("DB_POOL_RECYCLE", "1800"))

engine = create_engine(DATABASE_URL, **engine_kwargs)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
