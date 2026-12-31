"""
Regression tests ensuring deleted or demo transactions never resurrect on startup/redeploy.
Runs strictly offline using an isolated temporary SQLite database.
"""
import os
from pathlib import Path
import sys
import tempfile
import types
import unittest

BACKEND_DIR = Path(__file__).resolve().parent.parent


def _load_isolated_app():
    tmp_db = os.path.join(tempfile.gettempdir(), "mm_no_resurrect_test.sqlite")
    if os.path.exists(tmp_db):
        os.remove(tmp_db)
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("POSTGRES_URL", None)
    os.environ.pop("RENDER", None)
    os.environ["ENV"] = "development"
    os.environ["SQLITE_DB_PATH"] = tmp_db
    os.environ["ENABLE_DEMO_SEED"] = "false"

    # Stub google.genai cleanly
    if "google.genai" not in sys.modules:
        google_mod = types.ModuleType("google")
        genai_mod = types.ModuleType("google.genai")
        genai_types = types.ModuleType("google.genai.types")
        genai_errors = types.ModuleType("google.genai.errors")

        class _FakeAPIError(Exception):
            def __init__(self, msg="err", status_code=500):
                super().__init__(msg)
                self.status_code = status_code

        class _FakeClient:
            def __init__(self, *args, **kwargs):
                pass

        genai_errors.APIError = _FakeAPIError
        genai_mod.Client = _FakeClient
        genai_mod.types = genai_types
        genai_mod.errors = genai_errors
        google_mod.genai = genai_mod
        sys.modules["google"] = google_mod
        sys.modules["google.genai"] = genai_mod
        sys.modules["google.genai.types"] = genai_types
        sys.modules["google.genai.errors"] = genai_errors

    if str(BACKEND_DIR) not in sys.path:
        sys.path.insert(0, str(BACKEND_DIR))

    import bcrypt as _bcrypt
    import auth
    import routers.auth_routes as auth_routes

    def _hp(p):
        return _bcrypt.hashpw(p.encode("utf-8")[:72], _bcrypt.gensalt()).decode("utf-8")

    def _vp(p, h):
        try:
            return _bcrypt.checkpw(p.encode("utf-8")[:72], h.encode("utf-8"))
        except Exception:
            return False

    auth.get_password_hash = _hp
    auth.verify_password = _vp
    auth_routes.get_password_hash = _hp
    auth_routes.verify_password = _vp

    import main
    return main, auth, tmp_db


class TestNoResurrectedDemoTransactions(unittest.TestCase):
    def test_startup_twice_without_demo_seed_creates_zero_demo_rows(self):
        main, auth, tmp_db = _load_isolated_app()
        from database import SessionLocal
        from models import Transaction
        from fastapi.testclient import TestClient

        try:
            # Simulate a second restart/redeploy
            main.ensure_database_schema()
            main.ensure_database_schema()

            db = SessionLocal()
            try:
                all_txs = db.query(Transaction).all()
                self.assertEqual(len(all_txs), 0)
                notes = [(t.note or "").lower() for t in all_txs]
                for banned in ("foodpanda", "paid bill: wifi", "paid bill: spotify"):
                    self.assertFalse(any(banned in n for n in notes))
            finally:
                db.close()

            # Create a user transaction, delete it via DELETE API, re-run startup hooks -> must stay deleted
            from models import User
            db = SessionLocal()
            u = db.query(User).first()
            uid = u.id
            u_email = u.email
            db.close()

            tok = auth.create_access_token(data={"sub": u_email, "uid": uid})
            hdr = {"Authorization": f"Bearer {tok}"}
            client = TestClient(main.app)

            r_create = client.post("/api/transactions/", json={
                "amount": 450.0,
                "type": "expense",
                "category": "Food/Dining",
                "date": "2026-12-31T12:00:00",
                "note": "bKash: Foodpanda test",
            }, headers=hdr)
            self.assertEqual(r_create.status_code, 200, r_create.text)
            tx_id = r_create.json()["id"]

            r_del = client.delete(f"/api/transactions/{tx_id}", headers=hdr)
            self.assertEqual(r_del.status_code, 200, r_del.text)

            # Re-run startup schema/seed hook
            main.ensure_database_schema()

            r_list = client.get("/api/transactions/", headers=hdr)
            self.assertEqual(r_list.status_code, 200)
            self.assertEqual(len(r_list.json()), 0)
        finally:
            try:
                os.remove(tmp_db)
            except Exception:
                pass


if __name__ == "__main__":
    unittest.main()
