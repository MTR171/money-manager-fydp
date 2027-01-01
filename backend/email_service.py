"""
email_service.py — Unified transactional email delivery service.

Provider Priority Order:
1. EMAIL_DEBUG_LOG=true  -> Local stdout debug log (0 quota, zero external calls).
2. BREVO_API_KEY set     -> Brevo HTTP API v3 (HTTPS port 443, Render Free Tier safe).
3. SMTP_EMAIL + SMTP_APP_PASSWORD -> Gmail SMTP SSL fallback (port 465, local testing).

Never logs or exposes BREVO_API_KEY or SMTP_APP_PASSWORD in logs or returned errors.
"""
from email.message import EmailMessage
import html
import os
import smtplib
from typing import Any, Dict, Optional, Tuple

import httpx

BREVO_API_URL = "https://api.brevo.com/v3/smtp/email"
DEFAULT_SENDER_NAME = "Money Manager AI"
EMAIL_TIMEOUT_SECONDS = 10.0

FRONTEND_URL = os.getenv("FRONTEND_URL") or os.getenv("APP_URL") or "http://localhost:5173"

# Legacy SMTP settings kept for backward compatibility
SMTP_HOST = os.getenv("SMTP_HOST")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD") or os.getenv("SMTP_PASS")
SMTP_FROM = os.getenv("SMTP_FROM") or SMTP_USER or "Money Manager <noreply@moneymanager.com>"


def _is_truthy(val: Optional[str]) -> bool:
    return (val or "").strip().lower() in ("true", "1", "yes", "on")


def _scrub_secret(text: str, *secrets: str) -> str:
    cleaned = text or ""
    for sec in secrets:
        s = (sec or "").strip()
        if s:
            cleaned = cleaned.replace(s, "[REDACTED]")
    return cleaned


def is_smtp_configured() -> bool:
    """Return True if any supported email delivery mode is configured."""
    if _is_truthy(os.getenv("EMAIL_DEBUG_LOG")):
        return True
    if (os.getenv("BREVO_API_KEY") or "").strip():
        return True
    if (os.getenv("SMTP_EMAIL") or "").strip() and (os.getenv("SMTP_APP_PASSWORD") or "").strip():
        return True
    return bool(SMTP_HOST and SMTP_USER and SMTP_PASSWORD)


def get_verification_url(token: str) -> str:
    """Build the frontend email verification URL."""
    base = (os.getenv("FRONTEND_URL") or os.getenv("APP_URL") or FRONTEND_URL).rstrip("/")
    return f"{base}/verify-email?token={token}"


def send_email_unified(
    to_email: str,
    subject: str,
    html_body: str,
    text_body: str,
    *,
    debug_detail: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Send a transactional email through the first active provider:
      1. EMAIL_DEBUG_LOG=true -> log to stdout, return {sent: True, provider: "debug_log", error: None}
      2. BREVO_API_KEY set    -> POST https://api.brevo.com/v3/smtp/email via httpx (10s timeout)
      3. SMTP_EMAIL + SMTP_APP_PASSWORD -> Gmail SMTP SSL (smtp.gmail.com:465)

    Always catches network/provider errors and returns a structured dict instead of crashing.
    """
    recipient = (to_email or "").strip()
    if not recipient:
        return {"sent": False, "provider": "none", "error": "Recipient email is required"}

    # Mode 1: Zero-quota local debug mode
    if _is_truthy(os.getenv("EMAIL_DEBUG_LOG")):
        print("\n" + "=" * 60)
        print(" [EMAIL_DEBUG_LOG] Simulated email delivery (0 quota used)")
        print(f" To:      {recipient}")
        print(f" Subject: {subject}")
        if debug_detail:
            print(f" Payload: {debug_detail}")
        print("=" * 60 + "\n")
        return {"sent": True, "provider": "debug_log", "error": None}

    # Mode 2: Brevo HTTP API v3 (HTTPS port 443 — bypasses Render SMTP blocks)
    brevo_api_key = (os.getenv("BREVO_API_KEY") or "").strip()
    if brevo_api_key:
        sender_email = (
            os.getenv("BREVO_SENDER_EMAIL")
            or os.getenv("SMTP_EMAIL")
            or os.getenv("SMTP_USER")
            or ""
        ).strip()
        if not sender_email:
            return {
                "sent": False,
                "provider": "brevo",
                "error": "BREVO_SENDER_EMAIL / SMTP_EMAIL not configured",
            }

        payload = {
            "sender": {"name": DEFAULT_SENDER_NAME, "email": sender_email},
            "to": [{"email": recipient}],
            "subject": subject,
            "htmlContent": html_body,
            "textContent": text_body,
        }
        headers = {
            "api-key": brevo_api_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        try:
            resp = httpx.post(
                BREVO_API_URL,
                headers=headers,
                json=payload,
                timeout=EMAIL_TIMEOUT_SECONDS,
            )
            if 200 <= resp.status_code < 300:
                return {"sent": True, "provider": "brevo", "error": None}

            err_msg = ""
            try:
                err_json = resp.json()
                if isinstance(err_json, dict):
                    err_msg = str(err_json.get("message") or err_json.get("code") or "").strip()
            except Exception:
                err_msg = ""
            if not err_msg:
                err_msg = (resp.text or "").strip()[:180] or f"HTTP {resp.status_code}"
            safe_err = _scrub_secret(err_msg, brevo_api_key)
            return {
                "sent": False,
                "provider": "brevo",
                "error": f"Brevo HTTP {resp.status_code}: {safe_err}",
            }
        except Exception as exc:
            raw_err = str(exc).strip() or exc.__class__.__name__
            safe_err = _scrub_secret(raw_err, brevo_api_key)
            return {
                "sent": False,
                "provider": "brevo",
                "error": f"Brevo request failed: {safe_err}",
            }

    # Mode 3: Gmail SMTP SSL fallback (port 465 — local environments only)
    smtp_email = (os.getenv("SMTP_EMAIL") or "").strip()
    smtp_app_password = (os.getenv("SMTP_APP_PASSWORD") or "").strip()
    if not smtp_email or not smtp_app_password:
        return {
            "sent": False,
            "provider": "none",
            "error": "Email provider not configured (set BREVO_API_KEY or SMTP_EMAIL / SMTP_APP_PASSWORD)",
        }

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = f"{DEFAULT_SENDER_NAME} <{smtp_email}>"
    msg["To"] = recipient
    msg.set_content(text_body)
    msg.add_alternative(html_body, subtype="html")

    try:
        with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=int(EMAIL_TIMEOUT_SECONDS)) as server:
            server.login(smtp_email, smtp_app_password)
            server.send_message(msg)
        return {"sent": True, "provider": "gmail_smtp", "error": None}
    except Exception as exc:
        raw_err = str(exc).strip() or exc.__class__.__name__
        safe_err = _scrub_secret(raw_err, smtp_app_password)
        return {
            "sent": False,
            "provider": "gmail_smtp",
            "error": f"SMTP send failed: {safe_err}",
        }


def send_verification_email(
    to_email: str,
    token: str,
    full_name: str = "User",
    subject: str = "Verify your Money Manager Account",
) -> Tuple[bool, str]:
    """
    Legacy verification email helper routed through send_email_unified.
    Returns (email_sent, verification_url).
    """
    verification_url = get_verification_url(token)
    safe_name = html.escape((full_name or "User").strip())
    safe_url = html.escape(verification_url, quote=True)

    plain_text = (
        f"Hello {full_name},\n\n"
        f"Thank you for registering for Money Manager AI!\n"
        f"Please verify your email address by opening the following link:\n\n"
        f"{verification_url}\n\n"
        f"If you did not create this account, please ignore this email.\n"
    )
    html_text = f"""<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:24px;background-color:#0B0F0E;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#DCE7E2;">
  <div style="max-width:500px;margin:0 auto;background:#121A17;border-radius:16px;padding:32px;border:1px solid #1F2D27;">
    <h2 style="color:#DCE7E2;margin-top:0;">Welcome to Money Manager AI</h2>
    <p style="color:#8EA39A;font-size:15px;line-height:1.5;">
      Hi <strong style="color:#DCE7E2;">{safe_name}</strong>, please verify your email to activate your account.
    </p>
    <div style="text-align:center;margin:24px 0;">
      <a href="{safe_url}" style="display:inline-block;background:#10B981;color:#052016;text-decoration:none;padding:12px 28px;border-radius:10px;font-weight:700;">Verify Email Address</a>
    </div>
    <p style="color:#8EA39A;font-size:12px;word-break:break-all;">
      <a href="{safe_url}" style="color:#14B8A6;">{safe_url}</a>
    </p>
  </div>
</body>
</html>"""

    res = send_email_unified(
        to_email=to_email,
        subject=subject,
        html_body=html_text,
        text_body=plain_text,
        debug_detail=verification_url,
    )
    return bool(res["sent"]), verification_url


def send_admin_invite_email(
    to_email: str,
    invite_url: str,
    invited_by: str = "Admin",
) -> Tuple[bool, Optional[str]]:
    """
    Send a 24-hour single-use Admin Invite email via the unified email sender.
    Returns (email_sent, error_message_or_none).
    """
    safe_inviter = html.escape((invited_by or "Admin").strip())
    safe_url = html.escape((invite_url or "").strip(), quote=True)
    safe_recipient = html.escape((to_email or "").strip())

    subject = "You're Invited: Money Manager AI Admin Access"
    plain_body = (
        f"Hello,\n\n"
        f"{invited_by} has invited {to_email} to become an Admin on Money Manager AI.\n\n"
        f"Accept your invite (valid for 24 hours, single-use):\n"
        f"{invite_url}\n\n"
        f"Sign in with this exact email address ({to_email}) to activate Admin access.\n"
        f"If you were not expecting this invitation, you can safely ignore this email.\n"
    )

    html_body = f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Admin Access Invitation</title>
</head>
<body style="margin:0;padding:24px;background-color:#0B0F0E;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#DCE7E2;">
  <div style="max-width:520px;margin:0 auto;background-color:#121A17;border:1px solid #1F2D27;border-radius:16px;padding:32px;">
    <div style="font-size:13px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#10B981;margin-bottom:8px;">
      Money Manager AI
    </div>
    <h1 style="margin:0 0 12px 0;font-size:22px;line-height:1.3;color:#DCE7E2;">
      Admin Access Invitation
    </h1>
    <p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:#8EA39A;">
      <strong style="color:#DCE7E2;">{safe_inviter}</strong> has invited
      <strong style="color:#DCE7E2;">{safe_recipient}</strong> to join the Money Manager AI Admin Panel.
    </p>
    <div style="margin:24px 0;">
      <a href="{safe_url}" style="display:inline-block;background-color:#10B981;color:#052016;text-decoration:none;font-weight:700;font-size:14px;padding:12px 24px;border-radius:10px;">
        Accept Admin Invite
      </a>
    </div>
    <p style="margin:0 0 12px 0;font-size:13px;line-height:1.5;color:#8EA39A;">
      This single-use link expires in <strong style="color:#DCE7E2;">24 hours</strong> and only works when signed in with
      <strong style="color:#DCE7E2;">{safe_recipient}</strong>.
    </p>
    <p style="margin:16px 0 0 0;padding-top:16px;border-top:1px solid #18221E;font-size:12px;line-height:1.5;color:#8EA39A;word-break:break-all;">
      Direct link:<br>
      <a href="{safe_url}" style="color:#14B8A6;">{safe_url}</a>
    </p>
  </div>
</body>
</html>"""

    res = send_email_unified(
        to_email=to_email,
        subject=subject,
        html_body=html_body,
        text_body=plain_body,
        debug_detail=f"Invite URL: {invite_url}",
    )
    return bool(res["sent"]), res["error"]


def send_otp_email(
    to_email: str,
    otp_code: str,
    purpose: str = "signup",
    full_name: str = "User",
) -> Tuple[bool, Optional[str]]:
    """
    Send a 6-digit OTP email for signup verification or password reset
    via the unified email sender. Never logs credentials or raw OTP in production.
    Returns (email_sent, error_message_or_none).
    """
    is_reset = purpose == "reset_password"
    subject = (
        "Reset Your Money Manager AI Password"
        if is_reset
        else "Your Money Manager AI Verification Code"
    )
    heading = "Password Reset Code" if is_reset else "Verify Your Email"
    intro = (
        "Use the 6-digit code below to reset your Money Manager AI password."
        if is_reset
        else "Welcome to Money Manager AI! Enter the 6-digit code below to verify your email address."
    )

    safe_name = html.escape((full_name or "User").strip())
    safe_code = html.escape((otp_code or "").strip())

    plain_body = (
        f"Hello {full_name},\n\n"
        f"{intro}\n\n"
        f"Your 6-digit code: {otp_code}\n\n"
        f"This code expires in 5 minutes and can only be used once.\n"
        f"If you did not request this, you can safely ignore this email.\n"
    )

    html_body = f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>{heading}</title>
</head>
<body style="margin:0;padding:24px;background-color:#0B0F0E;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#DCE7E2;">
  <div style="max-width:480px;margin:0 auto;background-color:#121A17;border:1px solid #1F2D27;border-radius:16px;padding:32px;text-align:center;">
    <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#10B981;margin-bottom:8px;">
      Money Manager AI
    </div>
    <h1 style="margin:0 0 12px 0;font-size:22px;color:#DCE7E2;">{heading}</h1>
    <p style="margin:0 0 22px 0;font-size:14px;line-height:1.6;color:#8EA39A;">
      Hi <strong style="color:#DCE7E2;">{safe_name}</strong>, {intro}
    </p>
    <div style="display:inline-block;padding:16px 28px;border-radius:12px;background-color:#0B0F0E;border:1px solid #10B981;font-family:monospace;font-size:32px;font-weight:700;letter-spacing:0.28em;color:#10B981;margin:8px 0 20px 0;">
      {safe_code}
    </div>
    <p style="margin:0;font-size:12px;line-height:1.5;color:#8EA39A;">
      This code expires in <strong style="color:#DCE7E2;">5 minutes</strong> and allows at most 5 attempts.<br>
      If you did not request this, you can safely ignore this email.
    </p>
  </div>
</body>
</html>"""

    res = send_email_unified(
        to_email=to_email,
        subject=subject,
        html_body=html_body,
        text_body=plain_body,
        debug_detail=f"OTP ({purpose}): {otp_code}",
    )
    return bool(res["sent"]), res["error"]
