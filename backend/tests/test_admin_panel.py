"""
Isolated tests for the hidden Admin Panel & Email Admin Invite System.
Uses an in-memory SQLite database (StaticPool) and mocked SMTP — ZERO Neon DB writes, ZERO network calls.
"""
from __future__ import annotations

from datetime import datetime, timedelta
import hashlib
import os
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlparse

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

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

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from auth import get_current_user
from database import Base, get_db
from email_service import send_admin_invite_email
from models import AdminInvite, Transaction, User
from routers import admin_routes, auth_routes


class AdminPanelTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(bind=self.engine)
        self.SessionLocal = sessionmaker(bind=self.engine, autoflush=False, autocommit=False)
        self.db = self.SessionLocal()

        self.super_admin = User(
            email="owner@example.com",
            hashed_password="hashed-owner-password",
            full_name="Owner Admin",
            is_active=True,
            is_verified=True,
            is_admin=False,  # Derived via SUPER_ADMIN_EMAIL
        )
        self.regular_user = User(
            email="student@example.com",
            hashed_password="hashed-student-password",
            full_name="Student User",
            is_active=True,
            is_verified=True,
            is_admin=False,
        )
        self.other_user = User(
            email="other@example.com",
            hashed_password="hashed-other-password",
            full_name="Other User",
            is_active=True,
            is_verified=True,
            is_admin=False,
        )
        self.db.add_all([self.super_admin, self.regular_user, self.other_user])
        self.db.commit()
        self.db.refresh(self.super_admin)
        self.db.refresh(self.regular_user)
        self.db.refresh(self.other_user)

        self.db.add(
            Transaction(
                user_id=self.regular_user.id,
                amount=125.0,
                type="expense",
                category="Food/Dining",
                date=datetime(2026, 12, 30),
                note="Private lunch note should never leak",
            )
        )
        self.db.commit()

        self.active_user = self.super_admin

        self.app = FastAPI()
        self.app.include_router(admin_routes.router)
        self.app.include_router(admin_routes.announcement_router)
        self.app.include_router(auth_routes.router)

        def _override_get_db():
            s = self.SessionLocal()
            try:
                yield s
            finally:
                s.close()

        def _override_current_user():
            s = self.SessionLocal()
            try:
                return s.query(User).filter(User.id == self.active_user.id).first()
            finally:
                s.close()

        self.app.dependency_overrides[get_db] = _override_get_db
        self.app.dependency_overrides[get_current_user] = _override_current_user
        self.client = TestClient(self.app)

        self.env_patch = patch.dict(
            os.environ,
            {
                "SUPER_ADMIN_EMAIL": "OWNER@example.com",
                "FRONTEND_URL": "https://money-manager-test.vercel.app",
                "AI_PROVIDER": "gemini",
                "GROQ_API_KEY": "",
                "GROQ_MODEL": "",
            },
            clear=False,
        )
        self.env_patch.start()

    def tearDown(self):
        self.env_patch.stop()
        self.db.close()
        self.engine.dispose()

    def _extract_token(self, invite_url: str) -> str:
        parsed = urlparse(invite_url)
        return parse_qs(parsed.query)["admin_invite"][0]

    def test_non_admin_gets_403_on_all_admin_routes(self):
        self.active_user = self.regular_user
        self.assertEqual(self.client.get("/api/admin/overview").status_code, 403)
        self.assertEqual(self.client.get("/api/admin/users").status_code, 403)
        self.assertEqual(self.client.get("/api/admin/invites").status_code, 403)
        self.assertEqual(
            self.client.post("/api/admin/invites", json={"email": "other@example.com"}).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(f"/api/admin/users/{self.other_user.id}/revoke").status_code,
            403,
        )

    def test_auth_me_and_login_expose_derived_admin_flags(self):
        self.active_user = self.super_admin
        me = self.client.get("/api/auth/me")
        self.assertEqual(me.status_code, 200)
        self.assertTrue(me.json()["is_admin"])
        self.assertTrue(me.json()["is_super_admin"])

        self.active_user = self.regular_user
        me_reg = self.client.get("/api/auth/me")
        self.assertEqual(me_reg.status_code, 200)
        self.assertFalse(me_reg.json()["is_admin"])
        self.assertFalse(me_reg.json()["is_super_admin"])

        with patch("routers.auth_routes.verify_password", return_value=True):
            login_res = self.client.post(
                "/api/auth/login",
                json={"email": "owner@example.com", "password": "StrongP@ss1"},
            )
        self.assertEqual(login_res.status_code, 200)
        self.assertTrue(login_res.json()["user"]["is_admin"])
        self.assertTrue(login_res.json()["user"]["is_super_admin"])

    def test_super_admin_overview_and_users_metadata_only(self):
        self.active_user = self.super_admin
        ov = self.client.get("/api/admin/overview")
        self.assertEqual(ov.status_code, 200)
        data = ov.json()
        self.assertEqual(data["total_users"], 3)
        self.assertEqual(data["total_transactions"], 1)
        self.assertEqual(data["active_ai_provider"], "Gemini")
        self.assertEqual(data["db_status"], "healthy")

        users = self.client.get("/api/admin/users")
        self.assertEqual(users.status_code, 200)
        rows = users.json()
        self.assertEqual(len(rows), 3)
        serialized = str(rows)
        self.assertNotIn("hashed_password", serialized)
        self.assertNotIn("Private lunch note", serialized)
        self.assertNotIn("sms_webhook_token", serialized)
        by_email = {u["email"]: u for u in rows}
        self.assertTrue(by_email["owner@example.com"]["is_super_admin"])
        self.assertTrue(by_email["owner@example.com"]["is_admin"])
        self.assertEqual(by_email["student@example.com"]["transaction_count"], 1)
        self.assertFalse(by_email["student@example.com"]["is_admin"])

    def test_invite_flow_email_sent_mismatch_403_accept_reuse_and_revoke(self):
        self.active_user = self.super_admin
        with patch("routers.admin_routes.send_admin_invite_email", return_value=(True, None)) as mock_send:
            res = self.client.post("/api/admin/invites", json={"email": "Student@Example.com"})
        self.assertEqual(res.status_code, 201)
        body = res.json()
        self.assertTrue(body["email_sent"])
        self.assertIsNone(body["email_error"])
        self.assertTrue(body["invite_url"].startswith("https://money-manager-test.vercel.app/?admin_invite="))
        mock_send.assert_called_once()

        raw_token = self._extract_token(body["invite_url"])
        expected_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        stored = self.db.query(AdminInvite).filter(AdminInvite.email == "student@example.com").first()
        self.assertIsNotNone(stored)
        self.assertEqual(stored.token_hash, expected_hash)
        self.assertNotEqual(stored.token_hash, raw_token)

        # Mismatched email MUST fail with 403
        self.active_user = self.other_user
        mismatch = self.client.post("/api/admin/invites/accept", json={"token": raw_token})
        self.assertEqual(mismatch.status_code, 403)

        # Matching email accepts cleanly and becomes admin (not super admin)
        self.active_user = self.regular_user
        ok = self.client.post("/api/admin/invites/accept", json={"token": raw_token})
        self.assertEqual(ok.status_code, 200)
        self.assertTrue(ok.json()["is_admin"])
        self.assertFalse(ok.json()["is_super_admin"])

        # Reusing accepted token fails with 400
        reuse = self.client.post("/api/admin/invites/accept", json={"token": raw_token})
        self.assertEqual(reuse.status_code, 400)

        # Regular admin can read overview/users, but CANNOT invite or revoke
        self.assertEqual(self.client.get("/api/admin/overview").status_code, 200)
        self.assertEqual(self.client.get("/api/admin/users").status_code, 200)
        self.assertEqual(
            self.client.post("/api/admin/invites", json={"email": "other@example.com"}).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(f"/api/admin/users/{self.super_admin.id}/revoke").status_code,
            403,
        )

        # Super Admin cannot revoke self
        self.active_user = self.super_admin
        self_rev = self.client.post(f"/api/admin/users/{self.super_admin.id}/revoke")
        self.assertEqual(self_rev.status_code, 400)

        # Super Admin revokes promoted admin
        rev = self.client.post(f"/api/admin/users/{self.regular_user.id}/revoke")
        self.assertEqual(rev.status_code, 200)
        self.assertFalse(rev.json()["is_admin"])

        self.active_user = self.regular_user
        self.assertEqual(self.client.get("/api/admin/overview").status_code, 403)

    def test_invite_unconfigured_smtp_fallback_and_expired_token(self):
        self.active_user = self.super_admin
        with patch.dict(os.environ, {"SMTP_EMAIL": "", "SMTP_APP_PASSWORD": ""}, clear=False):
            res = self.client.post("/api/admin/invites", json={"email": "other@example.com"})
        self.assertEqual(res.status_code, 201)
        data = res.json()
        self.assertFalse(data["email_sent"])
        self.assertIn("not configured", (data["email_error"] or "").lower())
        raw_token = self._extract_token(data["invite_url"])

        # Force expiration
        inv = self.db.query(AdminInvite).filter(AdminInvite.id == data["id"]).first()
        inv.expires_at = datetime.utcnow() - timedelta(minutes=5)
        self.db.commit()

        self.active_user = self.other_user
        expired = self.client.post("/api/admin/invites/accept", json={"token": raw_token})
        self.assertEqual(expired.status_code, 400)
        self.assertIn("expired", expired.json()["detail"].lower())

    def test_send_admin_invite_email_uses_gmail_ssl_465(self):
        mock_server = MagicMock()
        mock_ctx = MagicMock()
        mock_ctx.__enter__.return_value = mock_server
        mock_ctx.__exit__.return_value = False

        with patch.dict(
            os.environ,
            {"SMTP_EMAIL": "sender@gmail.com", "SMTP_APP_PASSWORD": "dummy-app-password"},
            clear=False,
        ), patch("email_service.smtplib.SMTP_SSL", return_value=mock_ctx) as mock_ssl:
            sent, err = send_admin_invite_email(
                "target@example.com",
                "https://app.example.com/?admin_invite=abc123",
                "Owner <Admin>",
            )

        self.assertTrue(sent)
        self.assertIsNone(err)
        mock_ssl.assert_called_once_with("smtp.gmail.com", 465, timeout=10)
        mock_server.login.assert_called_once_with("sender@gmail.com", "dummy-app-password")
        mock_server.send_message.assert_called_once()

    def test_mtrifat_and_db_role_super_admin_promote_demote_delete_and_self_guard(self):
        # 1. mtrifat634452251@gmail.com is recognized as super_admin even when SUPER_ADMIN_EMAIL env var is empty
        owner = User(
            email="mtrifat634452251@gmail.com",
            hashed_password="x",
            full_name="Rifat Owner",
            is_active=True,
            is_verified=True,
            is_admin=True,
            role="admin",
        )
        # 2. User promoted via DB role="super_admin" is also recognized
        db_sa = User(
            email="dbsa@example.com",
            hashed_password="x",
            full_name="DB Super",
            is_active=True,
            is_verified=True,
            is_admin=False,
            role="super_admin",
        )
        self.db.add_all([owner, db_sa])
        self.db.commit()
        self.db.refresh(owner)
        self.db.refresh(db_sa)

        with patch.dict(os.environ, {"SUPER_ADMIN_EMAIL": ""}, clear=False):
            self.active_user = owner
            me = self.client.get("/api/auth/me")
            self.assertEqual(me.status_code, 200)
            self.assertEqual(me.json()["role"], "super_admin")
            self.assertTrue(me.json()["is_super_admin"])
            self.assertTrue(me.json()["is_admin"])

            # Users list exposes role + is_super_admin for both owner & db_sa
            ulist = self.client.get("/api/admin/users").json()
            by_email = {u["email"]: u for u in ulist}
            self.assertEqual(by_email["mtrifat634452251@gmail.com"]["role"], "super_admin")
            self.assertTrue(by_email["mtrifat634452251@gmail.com"]["is_super_admin"])
            self.assertEqual(by_email["dbsa@example.com"]["role"], "super_admin")
            self.assertTrue(by_email["dbsa@example.com"]["is_super_admin"])

            # Self-revoke and self-delete are blocked with 400
            self.assertEqual(self.client.post(f"/api/admin/users/{owner.id}/revoke").status_code, 400)
            self.assertEqual(self.client.delete(f"/api/admin/users/{owner.id}").status_code, 400)
            self.assertEqual(self.client.delete(f"/api/admin/users/{db_sa.id}").status_code, 400)

            # Promote -> Admin -> Revoke -> User -> Delete user cleanly (with child tx removed)
            prom = self.client.post(f"/api/admin/users/{self.regular_user.id}/promote")
            self.assertEqual(prom.status_code, 200)
            self.assertEqual(prom.json()["role"], "admin")
            self.assertTrue(prom.json()["is_admin"])

            rev = self.client.post(f"/api/admin/users/{self.regular_user.id}/revoke")
            self.assertEqual(rev.status_code, 200)
            self.assertEqual(rev.json()["role"], "user")
            self.assertFalse(rev.json()["is_admin"])

            d_res = self.client.delete(f"/api/admin/users/{self.regular_user.id}")
            self.assertEqual(d_res.status_code, 200)
            self.assertTrue(d_res.json()["deleted"])
            self.assertIsNone(self.db.query(User).filter(User.id == self.regular_user.id).first())
            self.assertEqual(
                self.db.query(Transaction).filter(Transaction.user_id == self.regular_user.id).count(),
                0,
            )

        # Quoted SUPER_ADMIN_EMAIL env var is trimmed cleanly
        with patch.dict(os.environ, {"SUPER_ADMIN_EMAIL": ' "OWNER@example.com" '}, clear=False):
            self.active_user = self.super_admin
            self.assertTrue(self.client.get("/api/auth/me").json()["is_super_admin"])

    def test_two_tier_rbac_flags_announcements_suspend_stats_and_audit_logs(self):
        from auth import create_access_token, get_current_user as real_get_current_user

        # Promote regular_user to Regular Admin
        self.active_user = self.super_admin
        self.assertEqual(self.client.post(f"/api/admin/users/{self.regular_user.id}/promote").status_code, 200)

        # Switch to Regular Admin
        self.active_user = self.regular_user

        # Regular Admin CAN read stats & post announcement
        st = self.client.get("/api/admin/stats")
        self.assertEqual(st.status_code, 200)
        self.assertEqual(st.json()["db_status"], "healthy")
        self.assertIn("ai_usage", st.json())
        self.assertIn("gemini", st.json()["ai_usage"])
        self.assertIn("groq", st.json()["ai_usage"])

        ann = self.client.post("/api/admin/announcement", json={"message": "Maintenance at 11 PM", "level": "warning"})
        self.assertEqual(ann.status_code, 200)
        live = self.client.get("/api/announcement/active").json()
        self.assertTrue(live["active"])
        self.assertEqual(live["announcement"]["message"], "Maintenance at 11 PM")
        self.assertEqual(live["announcement"]["level"], "warning")

        # Regular Admin CANNOT clear announcement, suspend, promote, delete, view flags queue, or audit logs (403)
        self.assertEqual(self.client.delete("/api/admin/announcement").status_code, 403)
        self.assertEqual(self.client.patch(f"/api/admin/users/{self.other_user.id}/suspend", json={"suspended": True}).status_code, 403)
        self.assertEqual(self.client.post(f"/api/admin/users/{self.other_user.id}/promote").status_code, 403)
        self.assertEqual(self.client.delete(f"/api/admin/users/{self.other_user.id}").status_code, 403)
        self.assertEqual(self.client.get("/api/admin/flags").status_code, 403)
        self.assertEqual(self.client.get("/api/admin/audit-logs").status_code, 403)

        # Regular Admin CANNOT flag Super Admin (400), CAN flag a regular user (201)
        self.assertEqual(
            self.client.post("/api/admin/flags", json={"target_user_id": self.super_admin.id, "reason": "invalid test"}).status_code,
            400,
        )
        fl_res = self.client.post("/api/admin/flags", json={"target_user_id": self.other_user.id, "reason": "Repeated spam"})
        self.assertEqual(fl_res.status_code, 201)
        flag_id = fl_res.json()["id"]

        # Super Admin reviews queue & suspends via flag action
        self.active_user = self.super_admin
        self.assertEqual(self.client.patch(f"/api/admin/users/{self.super_admin.id}/suspend", json={"suspended": True}).status_code, 400)
        q = self.client.get("/api/admin/flags?status=open")
        self.assertEqual(q.status_code, 200)
        self.assertEqual(len(q.json()), 1)

        act = self.client.patch(f"/api/admin/flags/{flag_id}", json={"action": "suspend"})
        self.assertEqual(act.status_code, 200)
        self.assertTrue(act.json()["target_is_suspended"])
        self.assertEqual(act.json()["status"], "resolved")

        # Suspended user is blocked at login (403 "Account suspended")
        with patch("routers.auth_routes.verify_password", return_value=True):
            login_blocked = self.client.post(
                "/api/auth/login",
                json={"email": self.other_user.email, "password": "StrongP@ss1"},
            )
        self.assertEqual(login_blocked.status_code, 403)
        self.assertIn("suspended", login_blocked.json()["detail"].lower())

        # Suspended user is also blocked by real get_current_user dependency (403 "Account suspended")
        from fastapi import HTTPException
        tok = create_access_token({"sub": self.other_user.email, "uid": self.other_user.id})
        s = self.SessionLocal()
        try:
            with self.assertRaises(HTTPException) as ctx:
                real_get_current_user(token=tok, db=s)
            self.assertEqual(ctx.exception.status_code, 403)
            self.assertIn("suspended", ctx.exception.detail.lower())
        finally:
            s.close()

        # Super Admin unsuspends user & clears announcement
        uns = self.client.patch(f"/api/admin/users/{self.other_user.id}/suspend", json={"suspended": False})
        self.assertEqual(uns.status_code, 200)
        self.assertFalse(uns.json()["is_suspended"])

        clr = self.client.delete("/api/admin/announcement")
        self.assertEqual(clr.status_code, 200)
        self.assertFalse(self.client.get("/api/announcement/active").json()["active"])

        # Audit logs record all sensitive actions chronologically
        logs = self.client.get("/api/admin/audit-logs")
        self.assertEqual(logs.status_code, 200)
        actions = {row["action"] for row in logs.json()}
        for expected in ("promote_admin", "post_announcement", "flag_user", "flag_suspend_user", "unsuspend_user", "clear_announcement"):
            self.assertIn(expected, actions)


if __name__ == "__main__":
    unittest.main()
