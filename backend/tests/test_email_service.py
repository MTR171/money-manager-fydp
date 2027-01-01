"""
Unit tests for unified email delivery service:
  1. EMAIL_DEBUG_LOG=true skips HTTP/SMTP and succeeds cleanly (0 quota).
  2. BREVO_API_KEY sends exact Brevo v3 JSON payload to https://api.brevo.com/v3/smtp/email.
  3. Non-2xx Brevo error & network exceptions return clean failures without raising or leaking API keys.
  4. Gmail SMTP fallback runs only when BREVO_API_KEY is unset.
"""
from __future__ import annotations

import io
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import MagicMock, patch
from contextlib import redirect_stdout

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from email_service import (
    BREVO_API_URL,
    send_admin_invite_email,
    send_email_unified,
    send_otp_email,
)


class UnifiedEmailServiceTests(unittest.TestCase):
    def test_debug_log_mode_skips_http_and_smtp(self):
        buf = io.StringIO()
        with patch.dict(
            os.environ,
            {
                "EMAIL_DEBUG_LOG": "true",
                "BREVO_API_KEY": "secret-should-not-be-used",
                "SMTP_EMAIL": "sender@gmail.com",
                "SMTP_APP_PASSWORD": "dummy",
            },
            clear=False,
        ), patch("email_service.httpx.post") as mock_post, patch(
            "email_service.smtplib.SMTP_SSL"
        ) as mock_ssl, redirect_stdout(buf):
            res = send_email_unified(
                "user@example.com",
                "Your OTP",
                "<p>123456</p>",
                "123456",
                debug_detail="OTP (signup): 123456",
            )
            otp_sent, otp_err = send_otp_email("user@example.com", "654321", purpose="signup", full_name="Meem")

        self.assertEqual(res, {"sent": True, "provider": "debug_log", "error": None})
        self.assertTrue(otp_sent)
        self.assertIsNone(otp_err)
        mock_post.assert_not_called()
        mock_ssl.assert_not_called()
        logged = buf.getvalue()
        self.assertIn("user@example.com", logged)
        self.assertIn("654321", logged)
        self.assertNotIn("secret-should-not-be-used", logged)

    def test_brevo_http_sends_exact_v3_payload(self):
        fake_resp = MagicMock(status_code=201)
        fake_resp.json.return_value = {"messageId": "<abc@brevo>"}

        with patch.dict(
            os.environ,
            {
                "EMAIL_DEBUG_LOG": "false",
                "BREVO_API_KEY": "xkeysib-test-secret",
                "BREVO_SENDER_EMAIL": "verified@example.com",
            },
            clear=False,
        ), patch("email_service.httpx.post", return_value=fake_resp) as mock_post, patch(
            "email_service.smtplib.SMTP_SSL"
        ) as mock_ssl:
            sent, err = send_otp_email("rifat@example.com", "482910", purpose="reset_password", full_name="Rifat")

        self.assertTrue(sent)
        self.assertIsNone(err)
        mock_ssl.assert_not_called()
        mock_post.assert_called_once()
        args, kwargs = mock_post.call_args
        self.assertEqual(args[0], BREVO_API_URL)
        self.assertEqual(kwargs["timeout"], 10.0)
        self.assertEqual(kwargs["headers"]["api-key"], "xkeysib-test-secret")
        self.assertEqual(kwargs["headers"]["Content-Type"], "application/json")
        body = kwargs["json"]
        self.assertEqual(body["sender"], {"name": "Money Manager AI", "email": "verified@example.com"})
        self.assertEqual(body["to"], [{"email": "rifat@example.com"}])
        self.assertIn("Reset Your Money Manager AI Password", body["subject"])
        self.assertIn("482910", body["htmlContent"])
        self.assertIn("482910", body["textContent"])

    def test_brevo_sender_falls_back_to_smtp_email_for_admin_invite(self):
        fake_resp = MagicMock(status_code=201)
        with patch.dict(
            os.environ,
            {
                "EMAIL_DEBUG_LOG": "false",
                "BREVO_API_KEY": "xkeysib-invite-secret",
                "BREVO_SENDER_EMAIL": "",
                "SMTP_EMAIL": "fallback@gmail.com",
            },
            clear=False,
        ), patch("email_service.httpx.post", return_value=fake_resp) as mock_post:
            sent, err = send_admin_invite_email(
                "teammate@example.com",
                "https://app.example.com/?admin_invite=tok123",
                "Owner",
            )

        self.assertTrue(sent)
        self.assertIsNone(err)
        self.assertEqual(
            mock_post.call_args.kwargs["json"]["sender"],
            {"name": "Money Manager AI", "email": "fallback@gmail.com"},
        )
        self.assertIn("tok123", mock_post.call_args.kwargs["json"]["htmlContent"])

    def test_brevo_non_2xx_and_exception_return_clean_failure_without_leaking_key(self):
        bad_resp = MagicMock(status_code=401)
        bad_resp.json.return_value = {"message": "Key not found: xkeysib-leak-check"}
        bad_resp.text = '{"message":"Key not found: xkeysib-leak-check"}'

        with patch.dict(
            os.environ,
            {
                "EMAIL_DEBUG_LOG": "false",
                "BREVO_API_KEY": "xkeysib-leak-check",
                "BREVO_SENDER_EMAIL": "verified@example.com",
            },
            clear=False,
        ), patch("email_service.httpx.post", return_value=bad_resp):
            res = send_email_unified("u@example.com", "Test", "<p>Hi</p>", "Hi")

        self.assertFalse(res["sent"])
        self.assertEqual(res["provider"], "brevo")
        self.assertIn("401", res["error"])
        self.assertNotIn("xkeysib-leak-check", res["error"])
        self.assertIn("[REDACTED]", res["error"])

        with patch.dict(
            os.environ,
            {
                "EMAIL_DEBUG_LOG": "false",
                "BREVO_API_KEY": "xkeysib-timeout-key",
                "BREVO_SENDER_EMAIL": "verified@example.com",
            },
            clear=False,
        ), patch("email_service.httpx.post", side_effect=RuntimeError("timeout xkeysib-timeout-key")):
            res2 = send_email_unified("u@example.com", "Test", "<p>Hi</p>", "Hi")

        self.assertFalse(res2["sent"])
        self.assertEqual(res2["provider"], "brevo")
        self.assertNotIn("xkeysib-timeout-key", res2["error"])

    def test_smtp_fallback_runs_only_when_brevo_unset(self):
        mock_server = MagicMock()
        mock_ctx = MagicMock()
        mock_ctx.__enter__.return_value = mock_server
        mock_ctx.__exit__.return_value = False

        with patch.dict(
            os.environ,
            {
                "EMAIL_DEBUG_LOG": "false",
                "BREVO_API_KEY": "",
                "SMTP_EMAIL": "sender@gmail.com",
                "SMTP_APP_PASSWORD": "dummy-app-password",
            },
            clear=False,
        ), patch("email_service.httpx.post") as mock_post, patch(
            "email_service.smtplib.SMTP_SSL", return_value=mock_ctx
        ) as mock_ssl:
            res = send_email_unified("u@example.com", "Fallback", "<p>Hi</p>", "Hi")

        self.assertEqual(res, {"sent": True, "provider": "gmail_smtp", "error": None})
        mock_post.assert_not_called()
        mock_ssl.assert_called_once_with("smtp.gmail.com", 465, timeout=10)


if __name__ == "__main__":
    unittest.main()
