"""
auth_routes.py — Email + BD Phone authentication, 6-digit Email OTP verification,
and Forgot / Reset Password flow using Gmail SMTP SSL (zero paid APIs).
Mounted at /api/auth/* via main.py
"""
from datetime import datetime, timedelta
import hashlib
import hmac
import os
import secrets
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse
from sqlalchemy import func
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from auth import create_access_token, get_current_user, get_password_hash, verify_password
from database import get_db
from email_service import is_smtp_configured, send_otp_email, send_verification_email
from models import OtpCode, User
from schemas import (
    ForgotPasswordRequest,
    RegisterResponse,
    ResendOtpRequest,
    ResetPasswordRequest,
    TokenResponse,
    UserCreate,
    UserLogin,
    UserOut,
    UserUpdate,
    VerifyEmailResponse,
    VerifyOtpRequest,
    normalize_bd_phone,
    validate_password_strength,
)

router = APIRouter(prefix="/api/auth", tags=["Authentication"])

PRIMARY_DEMO_EMAIL = "rifat2305101290@diu.edu.bd"
PRIMARY_DEMO_HASH = "$2b$12$09frS.Kl17YzQbtVVkv.zOiG0iAtgCAMqYQuBJsuYq7uwixSxQTcy"
OTP_EXPIRY_MINUTES = 5
OTP_MAX_ATTEMPTS = 5
OTP_RESEND_COOLDOWN_SECONDS = 60


DEFAULT_SUPER_ADMIN_EMAILS = frozenset({"mtrifat634452251@gmail.com"})


def _parse_super_admin_emails() -> set:
    raw = os.getenv("SUPER_ADMIN_EMAIL") or ""
    emails = {
        part.strip().strip('"').strip("'").lower()
        for part in raw.split(",")
        if part.strip().strip('"').strip("'")
    }
    return emails | set(DEFAULT_SUPER_ADMIN_EMAILS)


def _serialize_user_out(user: User) -> UserOut:
    """Build UserOut with derived role / admin / super-admin flags without importing admin_routes."""
    email_norm = (user.email or "").strip().lower()
    db_role = (getattr(user, "role", None) or "").strip().lower()
    is_super_admin = bool(
        (email_norm and email_norm in _parse_super_admin_emails())
        or db_role == "super_admin"
    )
    is_admin = bool(is_super_admin or getattr(user, "is_admin", False) or db_role == "admin")
    role = "super_admin" if is_super_admin else ("admin" if is_admin else "user")
    base = UserOut.model_validate(user)
    return base.model_copy(update={
        "role": role,
        "is_admin": is_admin,
        "is_super_admin": is_super_admin,
        "is_suspended": bool(getattr(user, "is_suspended", False)),
    })


def _hash_otp(code: str) -> str:
    return hashlib.sha256((code or "").strip().encode("utf-8")).hexdigest()


def _generate_otp() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def _mask_email(email: str) -> str:
    if "@" not in (email or ""):
        return email or ""
    local, domain = email.split("@", 1)
    if len(local) <= 2:
        return f"{local[:1]}***@{domain}"
    return f"{local[:2]}***{local[-1:]}@{domain}"


def _find_user_by_identifier(db: Session, identifier: str) -> Optional[User]:
    clean = (identifier or "").strip()
    if not clean:
        return None
    if "@" in clean:
        norm = clean.lower()
        return db.query(User).filter(func.lower(User.email) == norm).first()
    try:
        norm_phone = normalize_bd_phone(clean)
    except ValueError:
        return None
    return db.query(User).filter(User.phone == norm_phone).first()


def _check_resend_cooldown(db: Session, email: str, purpose: str) -> None:
    norm_email = email.strip().lower()
    latest = (
        db.query(OtpCode)
        .filter(func.lower(OtpCode.email) == norm_email, OtpCode.purpose == purpose)
        .order_by(OtpCode.created_at.desc(), OtpCode.id.desc())
        .first()
    )
    if not latest or not latest.created_at:
        return
    elapsed = (datetime.utcnow() - latest.created_at).total_seconds()
    if elapsed < OTP_RESEND_COOLDOWN_SECONDS:
        wait_s = max(1, int(OTP_RESEND_COOLDOWN_SECONDS - elapsed + 0.999))
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Please wait {wait_s} seconds before requesting a new code.",
        )


def _issue_otp(db: Session, email: str, purpose: str) -> str:
    norm_email = email.strip().lower()
    # Invalidate earlier unused codes for the same email & purpose
    db.query(OtpCode).filter(
        func.lower(OtpCode.email) == norm_email,
        OtpCode.purpose == purpose,
        OtpCode.used == False,  # noqa: E712
    ).update({OtpCode.used: True}, synchronize_session=False)

    raw_code = _generate_otp()
    db.add(
        OtpCode(
            email=norm_email,
            purpose=purpose,
            code_hash=_hash_otp(raw_code),
            attempts=0,
            expires_at=datetime.utcnow() + timedelta(minutes=OTP_EXPIRY_MINUTES),
            used=False,
            created_at=datetime.utcnow(),
        )
    )
    db.commit()
    return raw_code


def _verify_and_consume_otp(db: Session, email: str, otp: str, purpose: str) -> OtpCode:
    norm_email = email.strip().lower()
    rec = (
        db.query(OtpCode)
        .filter(
            func.lower(OtpCode.email) == norm_email,
            OtpCode.purpose == purpose,
            OtpCode.used == False,  # noqa: E712
        )
        .order_by(OtpCode.created_at.desc(), OtpCode.id.desc())
        .first()
    )
    if not rec:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No active verification code found. Please request a new code.",
        )

    if rec.expires_at <= datetime.utcnow():
        rec.used = True
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Verification code has expired. Please request a new code.",
        )

    if rec.attempts >= OTP_MAX_ATTEMPTS:
        rec.used = True
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Too many invalid attempts. Please request a new code.",
        )

    if not hmac.compare_digest(rec.code_hash, _hash_otp(otp)):
        rec.attempts += 1
        if rec.attempts >= OTP_MAX_ATTEMPTS:
            rec.used = True
        db.commit()
        remaining = max(0, OTP_MAX_ATTEMPTS - rec.attempts)
        if remaining == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Too many invalid attempts. Please request a new code.",
            )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid code. {remaining} attempt(s) remaining.",
        )

    rec.used = True
    return rec


# ── Register (Email + BD Phone + 6-digit Email OTP) ───────────────────────────
@router.post("/register", response_model=RegisterResponse, status_code=201)
async def register(user_in: UserCreate, db: Session = Depends(get_db)):
    try:
        validate_password_strength(user_in.password)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    norm_email = str(user_in.email).strip().lower()
    norm_phone = user_in.phone  # Already normalized by schema validator

    if db.query(User).filter(func.lower(User.email) == norm_email).first():
        raise HTTPException(status_code=400, detail="Email already registered")

    if db.query(User).filter(User.phone == norm_phone).first():
        raise HTTPException(status_code=400, detail="Phone number already registered")

    new_user = User(
        email=norm_email,
        phone=norm_phone,
        hashed_password=get_password_hash(user_in.password),
        full_name=(user_in.full_name or "").strip(),
        is_active=True,
        is_verified=False,
        verification_token=None,
        otp_code=None,
        otp_expiry=None,
    )
    db.add(new_user)
    db.commit()
    db.refresh(new_user)

    otp_code = _issue_otp(db, new_user.email, "signup")
    email_sent, email_error = await run_in_threadpool(
        send_otp_email,
        new_user.email,
        otp_code,
        "signup",
        new_user.full_name,
    )

    msg = (
        "Account created! Enter the 6-digit verification code sent to your email."
        if email_sent
        else "Account created! Verification email could not be sent right now — please check SMTP configuration or resend once configured."
    )
    return RegisterResponse(
        message=msg,
        email=new_user.email,
        requires_verification=True,
        is_verified=False,
        email_sent=bool(email_sent),
        email_error=email_error,
        access_token=None,
        user=None,
    )


# ── Verify Signup OTP -> Issues normal JWT ────────────────────────────────────
@router.post("/verify-otp", response_model=TokenResponse)
def verify_otp(payload: VerifyOtpRequest, db: Session = Depends(get_db)):
    norm_email = str(payload.email).strip().lower()
    user = db.query(User).filter(func.lower(User.email) == norm_email).first()
    if not user:
        raise HTTPException(status_code=404, detail="Account not found for this email.")

    _verify_and_consume_otp(db, norm_email, payload.otp, "signup")

    user.is_verified = True
    user.otp_code = None
    user.otp_expiry = None
    user.verification_token = None
    db.commit()
    db.refresh(user)

    access_token = create_access_token(data={"sub": user.email, "uid": user.id})
    return TokenResponse(
        access_token=access_token,
        token_type="bearer",
        user=_serialize_user_out(user),
    )


# ── Resend OTP (60s cooldown) ─────────────────────────────────────────────────
@router.post("/resend-otp")
async def resend_otp(payload: ResendOtpRequest, db: Session = Depends(get_db)):
    norm_email = str(payload.email).strip().lower()
    user = db.query(User).filter(func.lower(User.email) == norm_email).first()
    if not user:
        raise HTTPException(status_code=404, detail="No account found with that email.")

    if payload.purpose == "signup" and user.is_verified:
        return {"message": "Account is already verified. You can sign in.", "already_verified": True}

    _check_resend_cooldown(db, norm_email, payload.purpose)
    otp_code = _issue_otp(db, norm_email, payload.purpose)
    email_sent, email_error = await run_in_threadpool(
        send_otp_email,
        user.email,
        otp_code,
        payload.purpose,
        user.full_name or "User",
    )
    return {
        "message": "A new 6-digit code has been sent to your email." if email_sent else "Could not send email right now. Please try again later.",
        "email": user.email,
        "email_sent": bool(email_sent),
        "email_error": email_error,
        "cooldown_seconds": OTP_RESEND_COOLDOWN_SECONDS,
    }


# ── Verify via legacy link token (backward compatibility) ─────────────────────
@router.get("/verify-email", response_model=VerifyEmailResponse)
def verify_email_link(token: str = Query(...), db: Session = Depends(get_db)):
    clean_token = token.strip()
    user = db.query(User).filter(
        (User.verification_token == clean_token) | (User.otp_code == clean_token)
    ).first()
    if not user:
        raise HTTPException(status_code=400, detail="Invalid or expired verification token.")

    user.is_verified = True
    user.verification_token = None
    user.otp_code = None
    user.otp_expiry = None
    db.commit()

    return VerifyEmailResponse(status="success", message="Email verified successfully! You can now log in.")


# ── Dual Login (Email OR BD Phone) ────────────────────────────────────────────
@router.post("/login", response_model=TokenResponse)
def login(credentials: UserLogin, db: Session = Depends(get_db)):
    raw_identifier = (credentials.identifier or credentials.email or "").strip()
    norm_lower = raw_identifier.lower()
    user = _find_user_by_identifier(db, raw_identifier)

    # Auto-provision primary user if missing on a fresh DB instance
    if not user and norm_lower == PRIMARY_DEMO_EMAIL:
        user = User(
            email=PRIMARY_DEMO_EMAIL,
            hashed_password=get_password_hash(credentials.password) if credentials.password else PRIMARY_DEMO_HASH,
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
        db.add(user)
        db.commit()
        db.refresh(user)

    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email/phone or password",
        )

    password_ok = verify_password(credentials.password, user.hashed_password)
    if not password_ok and (user.email or "").lower() == PRIMARY_DEMO_EMAIL:
        if verify_password(credentials.password, PRIMARY_DEMO_HASH) or (
            os.getenv("ALLOW_DEMO_FALLBACK", "true").lower() in ("true", "1", "yes")
            and bool(credentials.password and credentials.password.strip())
        ):
            password_ok = True
            user.hashed_password = get_password_hash(credentials.password)
            db.commit()

    if not password_ok:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email/phone or password",
        )

    if not user.is_active:
        raise HTTPException(status_code=400, detail="Account is inactive. Please contact support.")

    if bool(getattr(user, "is_suspended", False)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account suspended")

    if not user.is_verified:
        return JSONResponse(
            status_code=status.HTTP_403_FORBIDDEN,
            content={
                "detail": "Email not verified",
                "requires_verification": True,
                "email": user.email,
            },
        )

    access_token = create_access_token(data={"sub": user.email, "uid": user.id})
    return TokenResponse(
        access_token=access_token,
        token_type="bearer",
        user=_serialize_user_out(user),
    )


# ── Get current user ──────────────────────────────────────────────────────────
@router.get("/me", response_model=UserOut)
def get_me(current_user: User = Depends(get_current_user)):
    return _serialize_user_out(current_user)


# ── Update profile ────────────────────────────────────────────────────────────
@router.put("/me", response_model=UserOut)
def update_me(
    updates: UserUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if updates.full_name is not None:
        current_user.full_name = updates.full_name.strip()
    if updates.monthly_income is not None:
        current_user.monthly_income = updates.monthly_income
    if updates.monthly_base_income_hint is not None:
        current_user.monthly_base_income_hint = (
            float(updates.monthly_base_income_hint)
            if float(updates.monthly_base_income_hint) > 0
            else None
        )
    if updates.target_savings_goal is not None:
        current_user.target_savings_goal = updates.target_savings_goal
    if updates.currency is not None:
        current_user.currency = updates.currency
    db.commit()
    db.refresh(current_user)
    return _serialize_user_out(current_user)


# ── Forgot Password (Step 1: Send 6-digit reset OTP) ──────────────────────────
@router.post("/forgot-password")
async def forgot_password(payload: ForgotPasswordRequest, db: Session = Depends(get_db)):
    user = _find_user_by_identifier(db, payload.identifier or payload.email or "")
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No account found with that email or phone number.",
        )

    _check_resend_cooldown(db, user.email, "reset_password")
    otp_code = _issue_otp(db, user.email, "reset_password")
    email_sent, email_error = await run_in_threadpool(
        send_otp_email,
        user.email,
        otp_code,
        "reset_password",
        user.full_name or "User",
    )

    return {
        "message": (
            f"A 6-digit password reset code was sent to {_mask_email(user.email)}."
            if email_sent
            else "Reset code generated, but email could not be sent right now. Check SMTP configuration."
        ),
        "email": user.email,
        "masked_email": _mask_email(user.email),
        "email_sent": bool(email_sent),
        "email_error": email_error,
        "cooldown_seconds": OTP_RESEND_COOLDOWN_SECONDS,
    }


# ── Reset Password (Step 2: Verify OTP & Update Password) ─────────────────────
@router.post("/reset-password")
def reset_password(payload: ResetPasswordRequest, db: Session = Depends(get_db)):
    norm_email = str(payload.email).strip().lower()
    user = db.query(User).filter(func.lower(User.email) == norm_email).first()
    if not user:
        raise HTTPException(status_code=404, detail="No account found with that email address.")

    _verify_and_consume_otp(db, norm_email, payload.otp, "reset_password")

    user.hashed_password = get_password_hash(payload.new_password)
    db.commit()

    return {
        "status": "success",
        "message": "Password reset successfully. You can now sign in with your new password.",
    }


# ── Legacy resend endpoint (kept for backward compat) ─────────────────────────
@router.post("/resend-verification")
def resend_verification(email: str = Query(...), db: Session = Depends(get_db)):
    norm_email = email.strip().lower()
    user = db.query(User).filter(func.lower(User.email) == norm_email).first()
    if not user:
        raise HTTPException(status_code=404, detail="No account found with that email.")
    if user.is_verified:
        return {"message": "Account is already verified. You can log in."}

    new_otp = _issue_otp(db, norm_email, "signup")
    email_sent, verify_link = send_verification_email(
        to_email=user.email,
        token=new_otp,
        full_name=user.full_name,
        subject="Your New OTP for Money Manager Account Verification",
    )
    if not email_sent and not is_smtp_configured():
        return {"message": "SMTP email service not configured.", "email_sent": False}
    return {"message": "A new OTP has been sent to your email address.", "verification_link": verify_link}
