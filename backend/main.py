import os
import re
from datetime import datetime
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from database import engine, Base, DATABASE_URL, SessionLocal, get_persistence_mode, is_production_runtime
from models import User, Transaction, SystemMeta
from routers import auth_routes, transaction_routes, analytics_routes, goals_routes, budgets_routes, bills_routes, wallets_routes, loans_routes, categories_routes, sync_routes, ai_routes, insights_routes, admin_routes

# ── Create tables if they don't exist (non-destructive) ───────────────────────
Base.metadata.create_all(bind=engine)

PRIMARY_DEMO_EMAIL = "rifat2305101290@diu.edu.bd"
PRIMARY_DEMO_HASH = "$2b$12$09frS.Kl17YzQbtVVkv.zOiG0iAtgCAMqYQuBJsuYq7uwixSxQTcy"

# Up-to-date transaction history (Sep 3, 2026 – Sep 25, 2026, 68 records)
UP_TO_DATE_TRANSACTIONS = [
    {"amount": 340.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 25, 12, 0), "note": None},
    {"amount": 70.0,    "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 23, 12, 0), "note": None},
    {"amount": 1000.0,  "type": "income",  "category": "Food/Dining",   "date": datetime(2026, 9, 23, 12, 0), "note": None},
    {"amount": 200.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 23, 12, 0), "note": None},
    {"amount": 100.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 23, 12, 0), "note": None},
    {"amount": 100.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 23, 12, 0), "note": None},
    {"amount": 200.0,   "type": "expense", "category": "Entertainment", "date": datetime(2026, 9, 22, 12, 0), "note": None},
    {"amount": 200.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 21, 12, 0), "note": None},
    {"amount": 13.0,    "type": "expense", "category": "Other",         "date": datetime(2026, 9, 21, 12, 0), "note": None},
    {"amount": 200.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 20, 12, 0), "note": None},
    {"amount": 62.0,    "type": "expense", "category": "Other",         "date": datetime(2026, 9, 20, 12, 0), "note": None},
    {"amount": 500.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 19, 12, 0), "note": "Bijoy"},
    {"amount": 400.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 19, 12, 0), "note": None},
    {"amount": 200.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 19, 12, 0), "note": None},
    {"amount": 97.0,    "type": "expense", "category": "Other",         "date": datetime(2026, 9, 19, 12, 0), "note": None},
    {"amount": 500.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 19, 12, 0), "note": None},
    {"amount": 100.0,   "type": "expense", "category": "Entertainment", "date": datetime(2026, 9, 17, 12, 0), "note": None},
    {"amount": 2365.0,  "type": "expense", "category": "Other",         "date": datetime(2026, 9, 16, 12, 0), "note": None},
    {"amount": 500.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 16, 12, 0), "note": None},
    {"amount": 630.0,   "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 15, 12, 0), "note": "Paid Bill: WiFi"},
    {"amount": 500.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 15, 12, 0), "note": "badsha"},
    {"amount": 500.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 15, 12, 0), "note": "Rafi bhai"},
    {"amount": 200.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 15, 12, 0), "note": None},
    {"amount": 150.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 15, 12, 0), "note": None},
    {"amount": 303.0,   "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 15, 12, 0), "note": None},
    {"amount": 25.0,    "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 15, 12, 0), "note": None},
    {"amount": 200.0,   "type": "expense", "category": "Entertainment", "date": datetime(2026, 9, 15, 12, 0), "note": "Zuba"},
    {"amount": 150.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 15, 12, 0), "note": None},
    {"amount": 1500.0,  "type": "income",  "category": "Other",         "date": datetime(2026, 9, 13, 12, 0), "note": "House owner owed me"},
    {"amount": 5000.0,  "type": "income",  "category": "Other",         "date": datetime(2026, 9, 13, 12, 0), "note": "Borrowed from Meem"},
    {"amount": 500.0,   "type": "income",  "category": "Transport",     "date": datetime(2026, 9, 13, 12, 0), "note": None},
    {"amount": 222.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 9, 12, 0),  "note": "Sagor owe me"},
    {"amount": 250.0,   "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 9, 12, 0),  "note": "electricity bill"},
    {"amount": 630.0,   "type": "expense", "category": "Entertainment", "date": datetime(2026, 9, 9, 12, 0),  "note": "MLBB Weekly pass"},
    {"amount": 120.0,   "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 9, 12, 0),  "note": "mobile recharge"},
    {"amount": 210.0,   "type": "expense", "category": "Entertainment", "date": datetime(2026, 9, 8, 12, 0),  "note": None},
    {"amount": 100.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 7, 12, 0),  "note": None},
    {"amount": 500.0,   "type": "income",  "category": "Other",         "date": datetime(2026, 9, 7, 12, 0),  "note": "Zobaer Owed"},
    {"amount": 35500.0, "type": "income",  "category": "Utilities",     "date": datetime(2026, 9, 6, 12, 0),  "note": None},
    {"amount": 29525.0, "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 6, 12, 0),  "note": "Registration fees"},
    {"amount": 22000.0, "type": "income",  "category": "Utilities",     "date": datetime(2026, 9, 6, 12, 0),  "note": "From Meem"},
    {"amount": 23264.0, "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 6, 12, 0),  "note": "From bKash(Meem)"},
    {"amount": 5525.0,  "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 6, 12, 0),  "note": "From Rocket(Meem)"},
    {"amount": 2000.0,  "type": "income",  "category": "Shopping",      "date": datetime(2026, 9, 6, 12, 0),  "note": "From Authoy"},
    {"amount": 2024.0,  "type": "expense", "category": "Shopping",      "date": datetime(2026, 9, 6, 12, 0),  "note": "Paid"},
    {"amount": 254.0,   "type": "expense", "category": "Entertainment", "date": datetime(2026, 9, 6, 12, 0),  "note": None},
    {"amount": 7.0,     "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 6, 12, 0),  "note": None},
    {"amount": 100.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 4, 12, 0),  "note": None},
    {"amount": 600.0,   "type": "income",  "category": "Other",         "date": datetime(2026, 9, 4, 12, 0),  "note": "Mom gave me"},
    {"amount": 550.0,   "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 4, 12, 0),  "note": None},
    {"amount": 1500.0,  "type": "expense", "category": "Transport",     "date": datetime(2026, 9, 3, 12, 0),  "note": "Paid Bill: Travel"},
    {"amount": 5200.0,  "type": "expense", "category": "Housing/Rent",  "date": datetime(2026, 9, 3, 12, 0),  "note": "Paid Bill: rent"},
    {"amount": 15000.0, "type": "income",  "category": "Other",         "date": datetime(2026, 9, 3, 12, 0),  "note": "allowance"},
    {"amount": 300.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 3, 12, 0),  "note": "lend money to Imran"},
    {"amount": 2000.0,  "type": "expense", "category": "Entertainment", "date": datetime(2026, 9, 3, 12, 0),  "note": "party"},
    {"amount": 1500.0,  "type": "expense", "category": "Other",         "date": datetime(2026, 9, 3, 12, 0),  "note": "Owed to Badsha"},
    {"amount": 500.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 3, 12, 0),  "note": "owed to Aurko"},
    {"amount": 600.0,   "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 3, 12, 0),  "note": "owed to sakib bhai"},
    {"amount": 1000.0,  "type": "expense", "category": "Other",         "date": datetime(2026, 9, 3, 12, 0),  "note": "owed to Authoy"},
    {"amount": 2000.0,  "type": "income",  "category": "Food/Dining",   "date": datetime(2026, 9, 3, 12, 0),  "note": "borrowed from Authoy"},
    {"amount": 1550.0,  "type": "expense", "category": "Food/Dining",   "date": datetime(2026, 9, 3, 12, 0),  "note": "last month food bill"},
    {"amount": 2250.0,  "type": "income",  "category": "Other",         "date": datetime(2026, 9, 3, 12, 0),  "note": "from fd"},
    {"amount": 700.0,   "type": "expense", "category": "Entertainment", "date": datetime(2026, 9, 3, 12, 0),  "note": "Guitar strings"},
    {"amount": 250.0,   "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 3, 12, 0),  "note": None},
    {"amount": 100.0,   "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 3, 12, 0),  "note": "recharge"},
    {"amount": 500.0,   "type": "expense", "category": "Utilities",     "date": datetime(2026, 9, 3, 12, 0),  "note": None},
    {"amount": 250.0,   "type": "expense", "category": "Other",         "date": datetime(2026, 9, 3, 12, 0),  "note": None},
    {"amount": 14.0,    "type": "expense", "category": "Other",         "date": datetime(2026, 9, 3, 12, 0),  "note": None},
]


def ensure_database_schema():
    """
    1. Safely creates missing tables and adds any missing columns (SQLite + PostgreSQL safe).
    2. Initializes a persistent DB instance UUID inside system_meta so clients can detect
       ephemeral container resets vs persistent database runs.
    3. Ensures the primary account exists and is unlocked without overwriting custom user data.
    """
    from sqlalchemy import inspect, text, func

    # Ensure new tables exist first (non-destructive)
    try:
        Base.metadata.create_all(bind=engine)
    except Exception as e:
        print(f"[Database] create_all notice: {e}")

    def _safe_add_col(table_name: str, col_name: str, col_ddl: str):
        try:
            inspector = inspect(engine)
            if table_name not in inspector.get_table_names():
                return
            cols = [c["name"] for c in inspector.get_columns(table_name)]
            if col_name not in cols:
                with engine.begin() as conn:
                    conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN {col_name} {col_ddl}"))
        except Exception as exc:
            print(f"[Database] Column migration notice ({table_name}.{col_name}): {exc}")

    # Cross-dialect migrations (each isolated so one never aborts others on Postgres)
    _safe_add_col("users", "phone", "VARCHAR(20)")
    try:
        with engine.begin() as conn:
            conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_phone ON users (phone)"))
    except Exception as exc:
        print(f"[Database] Index migration notice (users.phone): {exc}")
    _safe_add_col("users", "is_verified", "BOOLEAN DEFAULT TRUE")
    _safe_add_col("users", "is_admin", "BOOLEAN DEFAULT FALSE")
    _safe_add_col("users", "is_suspended", "BOOLEAN DEFAULT FALSE")
    _safe_add_col("users", "role", "VARCHAR(32) DEFAULT 'user'")
    _safe_add_col("users", "verification_token", "VARCHAR")
    _safe_add_col("users", "otp_code", "VARCHAR")
    _safe_add_col("users", "otp_expiry", "TIMESTAMP")
    _safe_add_col("users", "sms_webhook_token", "VARCHAR")
    _safe_add_col("users", "monthly_base_income_hint", "FLOAT")
    _safe_add_col("transactions", "wallet_id", "INTEGER")
    _safe_add_col("transactions", "flow_class", "VARCHAR")
    _safe_add_col("transactions", "budget_bucket", "VARCHAR")
    _safe_add_col("transactions", "review_status", "VARCHAR")
    _safe_add_col("category_budgets", "rollover_enabled", "BOOLEAN DEFAULT FALSE")
    _safe_add_col("category_budgets", "rollover_amount", "FLOAT DEFAULT 0.0")

    db = SessionLocal()
    try:
        # Ensure persistent db_instance_id inside database
        sync_routes.get_or_create_db_instance_id(db)

        # Unlock only legacy NULL rows (never override explicit False on new OTP signups)
        db.query(User).filter(User.is_verified.is_(None)).update(
            {User.is_verified: True}, synchronize_session=False
        )
        db.query(User).filter(func.lower(User.email) == PRIMARY_DEMO_EMAIL).update(
            {User.is_verified: True, User.otp_code: None, User.otp_expiry: None},
            synchronize_session=False,
        )
        db.commit()

        demo_user = db.query(User).filter(func.lower(User.email) == PRIMARY_DEMO_EMAIL).first()
        is_brand_new_user = False
        if not demo_user:
            is_brand_new_user = True
            demo_user = User(
                email=PRIMARY_DEMO_EMAIL,
                hashed_password=PRIMARY_DEMO_HASH,
                full_name="Touhid Rifat",
                monthly_income=15000.0,
                target_savings_goal=5000.0,
                currency="BDT",
                is_active=True,
                is_verified=True,
                verification_token=None,
                otp_code=None,
                otp_expiry=None,
            )
            db.add(demo_user)
            db.commit()
            db.refresh(demo_user)
            print(f"[Database] Provisioned primary user account: {PRIMARY_DEMO_EMAIL}")
        else:
            if not demo_user.is_verified or not demo_user.is_active or demo_user.otp_code:
                demo_user.is_verified = True
                demo_user.is_active = True
                demo_user.verification_token = None
                demo_user.otp_code = None
                demo_user.otp_expiry = None
                db.commit()

        existing_txs = db.query(Transaction).filter(Transaction.user_id == demo_user.id).all()
        has_obsolete_15_seed = (
            len(existing_txs) == 15
            and any(t.note == "Monthly salary / allowance" for t in existing_txs)
        )

        if is_brand_new_user or has_obsolete_15_seed:
            enable_demo_seed = os.getenv("ENABLE_DEMO_SEED", "false").strip().lower() in ("true", "1", "yes")
            if not enable_demo_seed:
                print(
                    "[Database] Skipping automatic demo/seed transactions on startup "
                    "(set ENABLE_DEMO_SEED=true explicitly to opt in)."
                )
            else:
                if has_obsolete_15_seed:
                    db.query(Transaction).filter(Transaction.user_id == demo_user.id).delete()
                    db.commit()
                for item in UP_TO_DATE_TRANSACTIONS:
                    db.add(Transaction(
                        user_id=demo_user.id,
                        amount=item["amount"],
                        type=item["type"],
                        category=item["category"],
                        date=item["date"],
                        note=item["note"],
                    ))
                db.commit()
                print(f"[Database] Loaded {len(UP_TO_DATE_TRANSACTIONS)} up-to-date transactions for {PRIMARY_DEMO_EMAIL}")

        if get_persistence_mode() == "ephemeral-sqlite":
            print(
                "[Database] WARNING: Running ephemeral SQLite without DATABASE_URL or persistent disk. "
                "Attach PostgreSQL (DATABASE_URL) or enable persistent disk so cloud updates never reset server data."
            )
    except Exception as e:
        db.rollback()
        print(f"[Database] Initialization notice: {e}")
    finally:
        db.close()


ensure_database_schema()

app = FastAPI(
    title="Money Manager API",
    description="AI-powered personal finance management API",
    version="1.2.9",
)

# ── CORS Configuration (Strict in Production, Localhost/LAN in Dev) ────────────
_default_origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    "https://money-manager-fydp.vercel.app",
]
_env_frontend = (os.getenv("FRONTEND_URL") or "").strip().rstrip("/")
_env_allowed = [
    o.strip().rstrip("/")
    for o in (os.getenv("ALLOWED_ORIGINS") or "").split(",")
    if o.strip()
]
ALLOWED_ORIGINS = list(dict.fromkeys(
    ([_env_frontend] if _env_frontend else []) + _env_allowed + _default_origins
))
IS_PRODUCTION = is_production_runtime()
# Allow Vercel preview URLs for this project in production; allow localhost/LAN/ngrok in dev
VERCEL_PREVIEW_REGEX = r"^https://money-manager-fydp(?:-[a-zA-Z0-9-]+)?\.vercel\.app$"
DEV_ORIGIN_REGEX = (
    VERCEL_PREVIEW_REGEX
    if IS_PRODUCTION
    else r"^(?:https://money-manager-fydp(?:-[a-zA-Z0-9-]+)?\.vercel\.app|https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|[a-zA-Z0-9-]+\.local|.*\.ngrok-free\.app|.*\.ngrok\.io)(?::\d+)?)$"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=DEV_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "Origin", "X-Requested-With", "X-Webhook-Token", "ngrok-skip-browser-warning"],
    expose_headers=["*"],
)


def _is_origin_allowed(origin: str) -> bool:
    if not origin:
        return False
    if origin in ALLOWED_ORIGINS:
        return True
    if DEV_ORIGIN_REGEX and re.match(DEV_ORIGIN_REGEX, origin):
        return True
    return False


# ── Verified Origin & Private Network Headers ─────────────────────────────────
@app.middleware("http")
async def cors_headers(request: Request, call_next):
    try:
        response = await call_next(request)
    except Exception as exc:
        from fastapi.responses import JSONResponse
        print(f"[API] Unhandled exception on {request.url.path}: {exc}")
        response = JSONResponse(status_code=500, content={"detail": "Internal server error"})
    origin = request.headers.get("origin")
    response.headers["ngrok-skip-browser-warning"] = "1"
    if origin and _is_origin_allowed(origin):
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Access-Control-Allow-Credentials"] = "true"
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
        response.headers["Access-Control-Allow-Headers"] = (
            "Authorization, Content-Type, Accept, Origin, X-Requested-With, X-Webhook-Token, ngrok-skip-browser-warning"
        )
    if not IS_PRODUCTION:
        response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


# ── Routers ───────────────────────────────────────────────────────────────────
app.include_router(auth_routes.router)
app.include_router(transaction_routes.router)
app.include_router(analytics_routes.router)
app.include_router(goals_routes.router)
app.include_router(budgets_routes.router)
app.include_router(bills_routes.router)
app.include_router(wallets_routes.router)
app.include_router(loans_routes.router)
app.include_router(categories_routes.router)
app.include_router(sync_routes.router)
app.include_router(ai_routes.router)
app.include_router(insights_routes.router)
app.include_router(admin_routes.router)
app.include_router(admin_routes.announcement_router)


# ── Root & Health ─────────────────────────────────────────────────────────────
@app.get("/")
def root():
    db_type = "postgresql" if "postgresql" in DATABASE_URL else "sqlite"
    return {
        "message": "Money Manager API v1.2.9",
        "status": "running",
        "database": db_type,
        "persistence_mode": get_persistence_mode(),
    }


@app.get("/health")
def health_check():
    db_type = "postgresql" if "postgresql" in DATABASE_URL else "sqlite"
    db = SessionLocal()
    try:
        db_instance_id = sync_routes.get_or_create_db_instance_id(db)
    except Exception:
        db_instance_id = None
    finally:
        db.close()
    return {
        "status": "healthy",
        "database": db_type,
        "persistence_mode": get_persistence_mode(),
        "db_instance_id": db_instance_id,
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=int(os.getenv("PORT", "8000")),
        reload=True,
    )
