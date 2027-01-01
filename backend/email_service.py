import html
import os
import smtplib
from email.message import EmailMessage
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from typing import Optional, Tuple

FRONTEND_URL = os.getenv("FRONTEND_URL") or os.getenv("APP_URL") or "http://localhost:5173"

SMTP_HOST = os.getenv("SMTP_HOST")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD") or os.getenv("SMTP_PASS")
SMTP_FROM = os.getenv("SMTP_FROM") or SMTP_USER or "Money Manager <noreply@moneymanager.com>"


def is_smtp_configured() -> bool:
    """Check if all necessary SMTP environment variables are defined."""
    return bool(SMTP_HOST and SMTP_USER and SMTP_PASSWORD)


def get_verification_url(token: str) -> str:
    """Build the frontend email verification URL."""
    base = FRONTEND_URL.rstrip('/')
    return f"{base}/verify-email?token={token}"


def send_verification_email(to_email: str, token: str, full_name: str = "User", subject: str = "Verify your Money Manager Account") -> Tuple[bool, str]:
    """
    Send account verification email via SMTP.
    If SMTP credentials are not configured or sending fails, prints a clear,
    prominent banner to the console/Render logs and returns (False, verification_url).
    If sent successfully, returns (True, verification_url).
    """
    verification_url = get_verification_url(token)

    # If SMTP is not configured, log to console for development/Render preview
    if not is_smtp_configured():
        print("\n" + "=" * 65)
        print(" [EMAIL SERVICE - MOCK/FALLBACK] SMTP NOT CONFIGURED")
        print(f" User:              {to_email} ({full_name})")
        print(f" Direct Link:       {verification_url}")
        print("=" * 65 + "\n")
        return False, verification_url

    try:
        msg = MIMEMultipart("alternative")
        msg["Subject"] = subject
        msg["From"] = SMTP_FROM
        msg["To"] = to_email

        plain_text = f"""Hello {full_name},

Thank you for registering for Money Manager AI!
Please verify your email address by opening the following link in your browser:

{verification_url}

If you did not create this account, please ignore this email.

Best regards,
Money Manager Team
"""

        html_text = f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f8fafc; margin: 0; padding: 20px; }}
    .card {{ max-width: 500px; margin: 0 auto; background: #ffffff; border-radius: 16px; padding: 32px; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1); }}
    .btn {{ display: inline-block; background: linear-gradient(135deg, #2563eb, #7c3aed); color: #ffffff !important; text-decoration: none; padding: 12px 28px; border-radius: 12px; font-weight: 600; margin-top: 20px; }}
    .footer {{ font-size: 12px; color: #94a3b8; margin-top: 30px; border-top: 1px solid #f1f5f9; padding-top: 15px; }}
  </style>
</head>
<body>
  <div class="card">
    <h2 style="color: #1e293b; margin-top: 0;">Welcome to Money Manager! 💰</h2>
    <p style="color: #475569; font-size: 15px; line-height: 1.5;">
      Hi <strong>{full_name}</strong>, thanks for creating an account with Money Manager AI. Please click the button below to verify your email and activate your account.
    </p>
    <div style="text-align: center;">
      <a href="{verification_url}" class="btn">Verify Email Address</a>
    </div>
    <p style="color: #64748b; font-size: 13px; margin-top: 25px;">
      Or copy and paste this link into your browser:<br>
      <a href="{verification_url}" style="color: #2563eb; word-break: break-all;">{verification_url}</a>
    </p>
    <div class="footer">
      If you did not request this account, you can safely ignore this email.
    </div>
  </div>
</body>
</html>"""

        msg.attach(MIMEText(plain_text, "plain"))
        msg.attach(MIMEText(html_text, "html"))

        server = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=10)
        server.starttls()
        server.login(SMTP_USER, SMTP_PASSWORD)
        server.sendmail(SMTP_FROM, [to_email], msg.as_string())
        server.quit()
        print(f"[Email Service] Verification email successfully sent via SMTP to {to_email}")
        return True, verification_url

    except Exception as e:
        print("\n" + "=" * 65)
        print(" [EMAIL SERVICE - SMTP ERROR - LOGGED FOR RENDER CONSOLE]")
        print(f" Error:             {e}")
        print(f" Recipient:         {to_email} ({full_name})")
        print(f" Verification Link: {verification_url}")
        print("=" * 65 + "\n")
        return False, verification_url


def send_admin_invite_email(
    to_email: str,
    invite_url: str,
    invited_by: str = "Admin",
) -> Tuple[bool, Optional[str]]:
    """
    Send a 24-hour single-use Admin Invite email via Gmail SMTP SSL (smtp.gmail.com:465).
    Reads SMTP_EMAIL and SMTP_APP_PASSWORD dynamically at call time so env changes/tests
    work cleanly without logging or exposing credentials.
    Returns (email_sent, error_message_or_none).
    """
    smtp_email = (os.getenv("SMTP_EMAIL") or "").strip()
    smtp_app_password = (os.getenv("SMTP_APP_PASSWORD") or "").strip()
    if not smtp_email or not smtp_app_password:
        return False, "SMTP_EMAIL / SMTP_APP_PASSWORD not configured"

    safe_inviter = html.escape((invited_by or "Admin").strip())
    safe_url = html.escape((invite_url or "").strip(), quote=True)
    safe_recipient = html.escape((to_email or "").strip())

    msg = EmailMessage()
    msg["Subject"] = "You're Invited: Money Manager AI Admin Access"
    msg["From"] = f"Money Manager AI <{smtp_email}>"
    msg["To"] = to_email.strip()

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

    msg.set_content(plain_body)
    msg.add_alternative(html_body, subtype="html")

    try:
        with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=10) as server:
            server.login(smtp_email, smtp_app_password)
            server.send_message(msg)
        return True, None
    except Exception as exc:
        # Never log smtp_app_password; return error class/summary for admin UI fallback
        err_detail = str(exc).strip() or exc.__class__.__name__
        return False, f"SMTP send failed: {err_detail}"


def send_otp_email(
    to_email: str,
    otp_code: str,
    purpose: str = "signup",
    full_name: str = "User",
) -> Tuple[bool, Optional[str]]:
    """
    Send a 6-digit OTP email for signup verification or password reset via
    Gmail SMTP SSL (smtp.gmail.com:465) using SMTP_EMAIL & SMTP_APP_PASSWORD.
    Never logs credentials or the raw OTP code.
    Returns (email_sent, error_message_or_none).
    """
    smtp_email = (os.getenv("SMTP_EMAIL") or "").strip()
    smtp_app_password = (os.getenv("SMTP_APP_PASSWORD") or "").strip()
    if not smtp_email or not smtp_app_password:
        return False, "SMTP_EMAIL / SMTP_APP_PASSWORD not configured"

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

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = f"Money Manager AI <{smtp_email}>"
    msg["To"] = to_email.strip()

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

    msg.set_content(plain_body)
    msg.add_alternative(html_body, subtype="html")

    try:
        with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=10) as server:
            server.login(smtp_email, smtp_app_password)
            server.send_message(msg)
        return True, None
    except Exception as exc:
        err_detail = str(exc).strip() or exc.__class__.__name__
        return False, f"SMTP send failed: {err_detail}"
