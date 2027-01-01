"""
Isolated tests for Email + BD Phone Authentication, 6-Digit Email OTP Verification,
and Forgot / Reset Password Flow (in-memory SQLite + mocked Gmail SMTP).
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

from database import Base, get_db
from email_service import send_otp_email
from models import OtpCode, User
from routers import auth_routes
from schemas import normalize_bd_phone


def _fake_hash(pw: str) -> str:
    return "sha256$" + hashlib.sha256(pw.encode("utf-8")).hexdigest()


def _fake_verify(plain: str, hashed: str) -> bool:
    return _fake_hash(plain) == hashed


class AuthOtpPhoneTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(bind=self.engine)
        self.SessionLocal = sessionmaker(bind=self.engine, autoflush=False, autocommit=False)
        self.db = self.SessionLocal()

        self.app = FastAPI()
        self.app.include_router(auth_routes.router)

        def _override_get_db():
            s = self.SessionLocal()
            try:
                yield s
            finally:
                s.close()

        self.app.dependency_overrides[get_db] = _override_get_db
        self.client = TestClient(self.app)

        self.hash_patch = patch("routers.auth_routes.get_password_hash", side_effect=_fake_hash)
        self.verify_patch = patch("routers.auth_routes.verify_password", side_effect=_fake_verify)
        self.hash_patch.start()
        self.verify_patch.start()

        self.sent_otps = []

        def _capture_otp(to_email, otp_code, purpose="signup", full_name="User"):
            self.sent_otps.append((to_email, otp_code, purpose, full_name))
            return True, None

        self.smtp_patch = patch("routers.auth_routes.send_otp_email", side_effect=_capture_otp)
        self.smtp_patch.start()

    def tearDown(self):
        self.smtp_patch.stop()
        self.verify_patch.stop()
        self.hash_patch.stop()
        self.db.close()
        self.engine.dispose()

    def test_bd_phone_normalization_and_validation(self):
        self.assertEqual(normalize_bd_phone("+8801712-345678"), "01712345678")
        self.assertEqual(normalize_bd_phone("8801911223344"), "01911223344")
        self.assertEqual(normalize_bd_phone("০১৭১২৩৪৫৬৭৮"), "01712345678")
        with self.assertRaises(ValueError):
            normalize_bd_phone("01212345678")
        with self.assertRaises(ValueError):
            normalize_bd_phone("12345")

    def test_register_requires_otp_blocks_login_verifies_and_allows_phone_login(self):
        reg = self.client.post(
            "/api/auth/register",
            json={
                "name": "Meem Akter",
                "email": "Meem@Example.com",
                "phone": "+8801712345678",
                "password": "StrongP@ss1",
            },
        )
        self.assertEqual(reg.status_code, 201)
        body = reg.json()
        self.assertTrue(body["requires_verification"])
        self.assertFalse(body["is_verified"])
        self.assertIsNone(body["access_token"])
        self.assertEqual(body["email"], "meem@example.com")
        self.assertEqual(len(self.sent_otps), 1)
        raw_otp = self.sent_otps[0][1]
        self.assertEqual(len(raw_otp), 6)

        # Stored strictly as SHA-256 hash
        rec = self.db.query(OtpCode).filter(OtpCode.email == "meem@example.com").first()
        self.assertIsNotNone(rec)
        self.assertEqual(rec.code_hash, hashlib.sha256(raw_otp.encode("utf-8")).hexdigest())
        self.assertNotEqual(rec.code_hash, raw_otp)

        # Duplicate phone rejected
        dup_phone = self.client.post(
            "/api/auth/register",
            json={
                "name": "Dup User",
                "email": "dup@example.com",
                "phone": "01712345678",
                "password": "StrongP@ss1",
            },
        )
        self.assertEqual(dup_phone.status_code, 400)
        self.assertIn("phone", dup_phone.json()["detail"].lower())

        # Login blocked before OTP verification (403 with requires_verification=True)
        pre_login = self.client.post(
            "/api/auth/login",
            json={"identifier": "01712345678", "password": "StrongP@ss1"},
        )
        self.assertEqual(pre_login.status_code, 403)
        self.assertTrue(pre_login.json()["requires_verification"])
        self.assertEqual(pre_login.json()["email"], "meem@example.com")

        # Invalid OTP increments attempts and rejects
        bad = self.client.post(
            "/api/auth/verify-otp",
            json={"email": "meem@example.com", "otp": "000000" if raw_otp != "000000" else "111111"},
        )
        self.assertEqual(bad.status_code, 400)
        self.assertIn("attempt", bad.json()["detail"].lower())

        # Resend cooldown blocks immediate resend with 429
        cool = self.client.post("/api/auth/resend-otp", json={"email": "meem@example.com", "purpose": "signup"})
        self.assertEqual(cool.status_code, 429)

        # Valid OTP verifies & returns full JWT login payload
        ok = self.client.post(
            "/api/auth/verify-otp",
            json={"email": "meem@example.com", "otp": raw_otp},
        )
        self.assertEqual(ok.status_code, 200)
        self.assertIn("access_token", ok.json())
        self.assertTrue(ok.json()["user"]["is_verified"])
        self.assertEqual(ok.json()["user"]["phone"], "01712345678")

        # Dual login via normalized BD phone AND +880 format works
        phone_login = self.client.post(
            "/api/auth/login",
            json={"identifier": "+8801712-345678", "password": "StrongP@ss1"},
        )
        self.assertEqual(phone_login.status_code, 200)
        self.assertEqual(phone_login.json()["user"]["email"], "meem@example.com")

    def test_expired_and_max_attempts_otp_rejected(self):
        self.client.post(
            "/api/auth/register",
            json={
                "name": "Rifat",
                "email": "rifat@example.com",
                "phone": "01812345678",
                "password": "StrongP@ss1",
            },
        )
        raw_otp = self.sent_otps[0][1]

        # Expire the OTP
        s = self.SessionLocal()
        rec = s.query(OtpCode).filter(OtpCode.email == "rifat@example.com").first()
        rec.expires_at = datetime.utcnow() - timedelta(seconds=10)
        s.commit()
        s.close()

        exp = self.client.post("/api/auth/verify-otp", json={"email": "rifat@example.com", "otp": raw_otp})
        self.assertEqual(exp.status_code, 400)
        self.assertIn("expired", exp.json()["detail"].lower())

        # Fast-forward cooldown and resend
        s = self.SessionLocal()
        rec = s.query(OtpCode).filter(OtpCode.email == "rifat@example.com").first()
        rec.created_at = datetime.utcnow() - timedelta(seconds=65)
        s.commit()
        s.close()

        resent = self.client.post("/api/auth/resend-otp", json={"email": "rifat@example.com", "purpose": "signup"})
        self.assertEqual(resent.status_code, 200)
        new_otp = self.sent_otps[-1][1]
        wrong_otp = "999999" if new_otp != "999999" else "888888"

        # 5 wrong attempts lock the OTP
        for _ in range(5):
            resp = self.client.post("/api/auth/verify-otp", json={"email": "rifat@example.com", "otp": wrong_otp})
            self.assertEqual(resp.status_code, 400)
        # Even the right OTP now fails after 5 bad attempts
        after_lock = self.client.post("/api/auth/verify-otp", json={"email": "rifat@example.com", "otp": new_otp})
        self.assertEqual(after_lock.status_code, 400)

    def test_forgot_and_reset_password_flow_via_phone(self):
        # Create verified user directly
        s = self.SessionLocal()
        s.add(
            User(
                email="resetuser@example.com",
                phone="01612345678",
                hashed_password=_fake_hash("OldP@ssword1"),
                full_name="Reset User",
                is_active=True,
                is_verified=True,
            )
        )
        s.commit()
        s.close()

        # Request reset OTP using BD phone number
        fp = self.client.post("/api/auth/forgot-password", json={"identifier": "01612345678"})
        self.assertEqual(fp.status_code, 200)
        self.assertEqual(fp.json()["email"], "resetuser@example.com")
        reset_otp = self.sent_otps[-1][1]
        self.assertEqual(self.sent_otps[-1][2], "reset_password")

        # Complete reset with OTP + strong new password
        rp = self.client.post(
            "/api/auth/reset-password",
            json={
                "email": "resetuser@example.com",
                "otp": reset_otp,
                "new_password": "NewP@ssword2",
            },
        )
        self.assertEqual(rp.status_code, 200)

        # Old password rejected, new password works
        old_login = self.client.post("/api/auth/login", json={"identifier": "resetuser@example.com", "password": "OldP@ssword1"})
        self.assertEqual(old_login.status_code, 401)

        new_login = self.client.post("/api/auth/login", json={"identifier": "01612345678", "password": "NewP@ssword2"})
        self.assertEqual(new_login.status_code, 200)

        # Reusing consumed reset OTP rejected
        reuse = self.client.post(
            "/api/auth/reset-password",
            json={
                "email": "resetuser@example.com",
                "otp": reset_otp,
                "new_password": "NewP@ssword3",
            },
        )
        self.assertEqual(reuse.status_code, 400)

    def test_send_otp_email_uses_gmail_ssl_465(self):
        mock_server = MagicMock()
        mock_ctx = MagicMock()
        mock_ctx.__enter__.return_value = mock_server
        mock_ctx.__exit__.return_value = False

        with patch.dict(
            os.environ,
            {"SMTP_EMAIL": "sender@gmail.com", "SMTP_APP_PASSWORD": "dummy-app-password"},
            clear=False,
        ), patch("email_service.smtplib.SMTP_SSL", return_value=mock_ctx) as mock_ssl:
            ok, err = send_otp_email("u@example.com", "123456", purpose="signup", full_name="User")
        self.assertTrue(ok)
        self.assertIsNone(err)
        mock_ssl.assert_called_once_with("smtp.gmail.com", 465, timeout=10)
        mock_server.login.assert_called_once_with("sender@gmail.com", "dummy-app-password")
        mock_server.send_message.assert_called_once()


if __name__ == "__main__":
    unittest.main()
