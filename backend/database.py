import os
from sqlalchemy import create_engine
from sqlalchemy.orm import declarative_base, sessionmaker

# ── Database URL Configuration ───────────────────────────────────────────────
# Priority:
# 1. DATABASE_URL from environment (PostgreSQL / Supabase / Neon / Render / Heroku)
# 2. POSTGRES_URL from environment
# 3. Persistent SQLite file with absolute path (prevents working-directory mismatch)

raw_db_url = os.getenv("DATABASE_URL") or os.getenv("POSTGRES_URL")

if raw_db_url:
    # SQLAlchemy 1.4+ requires 'postgresql://' instead of legacy 'postgres://'
    if raw_db_url.startswith("postgres://"):
        DATABASE_URL = raw_db_url.replace("postgres://", "postgresql://", 1)
    else:
        DATABASE_URL = raw_db_url
    PERSISTENCE_MODE = "postgresql"
else:
    # Check optional persistent disk mount paths before falling back to local backend dir
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
    explicit_sqlite = os.getenv("SQLITE_DB_PATH")
    persistent_dir = (
        os.getenv("PERSISTENT_DATA_DIR")
        or os.getenv("RENDER_DISK_PATH")
        or ("/var/data" if os.name != "nt" and os.path.isdir("/var/data") and os.access("/var/data", os.W_OK) else None)
    )
    if explicit_sqlite:
        sqlite_path = explicit_sqlite
        PERSISTENCE_MODE = "custom-sqlite"
    elif persistent_dir and os.path.isdir(persistent_dir) and os.access(persistent_dir, os.W_OK):
        sqlite_path = os.path.join(persistent_dir, "moneymanager.db")
        PERSISTENCE_MODE = "persistent-disk-sqlite"
    else:
        sqlite_path = os.path.join(BASE_DIR, "moneymanager.db")
        PERSISTENCE_MODE = "local-sqlite" if os.name == "nt" else "ephemeral-sqlite"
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
