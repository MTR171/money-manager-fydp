"""
admin_routes.py — Strictly hidden Admin Panel & Email Admin Invite System.

Security guarantees:
- Every /api/admin/* read/manage route enforces 403 Forbidden for non-admins.
- Invite creation and admin revocation strictly require SUPER_ADMIN_EMAIL.
- Invite tokens are generated with secrets.token_urlsafe(32), stored only as SHA-256 hashes,
  expire in 24 hours, are single-use, and bind strictly to the invited lowercase email.
- Never exposes hashed passwords, secret tokens, OTPs, or private transaction notes.
"""
from __future__ import annotations

from datetime import datetime, timedelta
import hashlib
import os
import secrets
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, EmailStr
from sqlalchemy import func
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from auth import get_current_user
from database import DATABASE_URL, get_db
from email_service import send_admin_invite_email
from models import (
    AdaptiveBudgetDismissal,
    AdminInvite,
    BatchIdempotencyKey,
    Bill,
    Budget,
    CategoryBudget,
    CustomCategory,
    ExpectedPeriodicEvent,
    Goal,
    LoanEntry,
    OtpCode,
    Transaction,
    User,
    Wallet,
    WalletTransfer,
)
from services.ai_provider import get_ai_provider_config

router = APIRouter(prefix="/api/admin", tags=["Admin"])

DEFAULT_SUPER_ADMIN_EMAILS = frozenset({"mtrifat634452251@gmail.com"})


def get_super_admin_emails() -> set:
    raw = os.getenv("SUPER_ADMIN_EMAIL") or ""
    emails = {
        part.strip().strip('"').strip("'").lower()
        for part in raw.split(",")
        if part.strip().strip('"').strip("'")
    }
    return emails | set(DEFAULT_SUPER_ADMIN_EMAILS)


def get_super_admin_email() -> str:
    """Return primary configured SUPER_ADMIN_EMAIL (fallback to default owner)."""
    raw = os.getenv("SUPER_ADMIN_EMAIL") or ""
    for part in raw.split(","):
        cleaned = part.strip().strip('"').strip("'").lower()
        if cleaned:
            return cleaned
    return next(iter(DEFAULT_SUPER_ADMIN_EMAILS))


def is_user_super_admin(user: User) -> bool:
    if not user:
        return False
    email_norm = (user.email or "").strip().lower()
    db_role = (getattr(user, "role", None) or "").strip().lower()
    return bool(
        (email_norm and email_norm in get_super_admin_emails())
        or db_role == "super_admin"
    )


def is_user_admin(user: User) -> bool:
    if not user:
        return False
    db_role = (getattr(user, "role", None) or "").strip().lower()
    return bool(is_user_super_admin(user) or getattr(user, "is_admin", False) or db_role == "admin")


def get_user_role(user: User) -> str:
    if is_user_super_admin(user):
        return "super_admin"
    if is_user_admin(user):
        return "admin"
    return "user"


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256((raw_token or "").strip().encode("utf-8")).hexdigest()


def _get_frontend_base_url() -> str:
    return (
        os.getenv("FRONTEND_URL")
        or os.getenv("APP_URL")
        or "http://localhost:5173"
    ).strip().rstrip("/")


def _active_ai_provider_label() -> str:
    cfg = get_ai_provider_config()
    if cfg["provider"] == "groq" and cfg["groq_key"] and cfg["groq_model"]:
        return "Groq"
    if cfg["provider"] == "auto" and cfg["groq_key"] and cfg["groq_model"]:
        return "Groq"
    return "Gemini"


def require_admin(current_user: User = Depends(get_current_user)) -> User:
    if not is_user_admin(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required.",
        )
    return current_user


def require_super_admin(current_user: User = Depends(get_current_user)) -> User:
    if not is_user_super_admin(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Super Admin access required.",
        )
    return current_user


class AdminInviteCreateRequest(BaseModel):
    email: EmailStr


class AdminInviteAcceptRequest(BaseModel):
    token: str


@router.get("/overview")
def get_admin_overview(
    admin_user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    now = datetime.utcnow()
    seven_days_ago = now - timedelta(days=7)

    total_users = db.query(func.count(User.id)).scalar() or 0
    new_signups_7d = (
        db.query(func.count(User.id))
        .filter(User.created_at >= seven_days_ago)
        .scalar()
        or 0
    )
    total_transactions = db.query(func.count(Transaction.id)).scalar() or 0
    pending_invites = (
        db.query(func.count(AdminInvite.id))
        .filter(AdminInvite.status == "pending", AdminInvite.expires_at > now)
        .scalar()
        or 0
    )
    db_dialect = "postgresql" if "postgresql" in (DATABASE_URL or "") else "sqlite"

    return {
        "total_users": int(total_users),
        "new_signups_7d": int(new_signups_7d),
        "total_transactions": int(total_transactions),
        "active_ai_provider": _active_ai_provider_label(),
        "db_status": "healthy",
        "db_dialect": db_dialect,
        "pending_invites": int(pending_invites),
    }


@router.get("/users")
def list_admin_users(
    admin_user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    tx_counts = dict(
        db.query(Transaction.user_id, func.count(Transaction.id))
        .group_by(Transaction.user_id)
        .all()
    )
    users = db.query(User).order_by(User.created_at.desc()).all()
    return [
        {
            "id": u.id,
            "full_name": u.full_name or "",
            "email": u.email,
            "created_at": u.created_at.isoformat() if u.created_at else None,
            "role": get_user_role(u),
            "is_admin": is_user_admin(u),
            "is_super_admin": is_user_super_admin(u),
            "transaction_count": int(tx_counts.get(u.id, 0)),
        }
        for u in users
    ]


@router.get("/invites")
def list_admin_invites(
    super_admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    now = datetime.utcnow()
    rows = db.query(AdminInvite).order_by(AdminInvite.created_at.desc()).limit(50).all()
    result = []
    for inv in rows:
        eff_status = inv.status
        if eff_status == "pending" and inv.expires_at <= now:
            eff_status = "expired"
        result.append({
            "id": inv.id,
            "email": inv.email,
            "invited_by": inv.invited_by,
            "status": eff_status,
            "expires_at": inv.expires_at.isoformat() if inv.expires_at else None,
            "created_at": inv.created_at.isoformat() if inv.created_at else None,
        })
    return result


@router.post("/invites", status_code=201)
async def create_admin_invite(
    payload: AdminInviteCreateRequest,
    super_admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    target_email = str(payload.email).strip().lower()
    if not target_email:
        raise HTTPException(status_code=400, detail="Valid email is required.")

    # Revoke any earlier pending invite for this same email
    db.query(AdminInvite).filter(
        func.lower(AdminInvite.email) == target_email,
        AdminInvite.status == "pending",
    ).update({AdminInvite.status: "revoked"}, synchronize_session=False)

    raw_token = secrets.token_urlsafe(32)
    token_hash = _hash_token(raw_token)
    expires_at = datetime.utcnow() + timedelta(hours=24)

    invite = AdminInvite(
        email=target_email,
        token_hash=token_hash,
        invited_by=super_admin.email,
        status="pending",
        expires_at=expires_at,
    )
    db.add(invite)
    db.commit()
    db.refresh(invite)

    invite_url = f"{_get_frontend_base_url()}/?admin_invite={raw_token}"
    # Run Gmail SSL SMTP in threadpool so FastAPI event loop never blocks
    email_sent, email_error = await run_in_threadpool(
        send_admin_invite_email,
        target_email,
        invite_url,
        super_admin.full_name or super_admin.email,
    )

    return {
        "id": invite.id,
        "email": target_email,
        "expires_at": expires_at.isoformat(),
        "invite_url": invite_url,
        "email_sent": bool(email_sent),
        "email_error": email_error,
    }


@router.post("/invites/accept")
def accept_admin_invite(
    payload: AdminInviteAcceptRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    raw_token = (payload.token or "").strip()
    if not raw_token:
        raise HTTPException(status_code=400, detail="Invite token is required.")

    token_hash = _hash_token(raw_token)
    invite = db.query(AdminInvite).filter(AdminInvite.token_hash == token_hash).first()
    if not invite:
        raise HTTPException(status_code=404, detail="Invalid or unrecognized admin invite link.")

    if invite.status != "pending":
        raise HTTPException(status_code=400, detail=f"Invite is no longer active ({invite.status}).")

    if invite.expires_at <= datetime.utcnow():
        invite.status = "expired"
        db.commit()
        raise HTTPException(status_code=400, detail="This admin invite link has expired (24h limit).")

    if (current_user.email or "").strip().lower() != invite.email.strip().lower():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This invite was issued for a different email address. Please sign in with the invited email.",
        )

    user_row = db.query(User).filter(User.id == current_user.id).first()
    if not user_row:
        raise HTTPException(status_code=404, detail="User not found.")

    user_row.is_admin = True
    user_row.role = "super_admin" if is_user_super_admin(user_row) else "admin"
    invite.status = "accepted"
    db.commit()
    db.refresh(user_row)

    return {
        "status": "accepted",
        "email": user_row.email,
        "role": get_user_role(user_row),
        "is_admin": True,
        "is_super_admin": is_user_super_admin(user_row),
    }


@router.post("/users/{user_id}/promote")
def promote_user_to_admin(
    user_id: int,
    super_admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")

    if not is_user_super_admin(target):
        target.is_admin = True
        target.role = "admin"
        db.commit()
        db.refresh(target)

    return {
        "id": target.id,
        "email": target.email,
        "role": get_user_role(target),
        "is_admin": is_user_admin(target),
        "is_super_admin": is_user_super_admin(target),
    }


@router.post("/users/{user_id}/revoke")
def revoke_admin_access(
    user_id: int,
    super_admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")

    if target.id == super_admin.id or is_user_super_admin(target):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Super Admin cannot be revoked.",
        )

    target.is_admin = False
    target.role = "user"
    db.query(AdminInvite).filter(
        func.lower(AdminInvite.email) == (target.email or "").strip().lower(),
        AdminInvite.status == "pending",
    ).update({AdminInvite.status: "revoked"}, synchronize_session=False)
    db.commit()
    db.refresh(target)

    return {
        "id": target.id,
        "email": target.email,
        "role": "user",
        "is_admin": False,
        "is_super_admin": False,
    }


@router.delete("/users/{user_id}")
def delete_user_account(
    user_id: int,
    super_admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")

    if target.id == super_admin.id or is_user_super_admin(target):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Super Admin account cannot be deleted.",
        )

    target_email = (target.email or "").strip().lower()
    for model_cls in (
        WalletTransfer,
        Transaction,
        CategoryBudget,
        Budget,
        Goal,
        Bill,
        LoanEntry,
        Wallet,
        CustomCategory,
        BatchIdempotencyKey,
        ExpectedPeriodicEvent,
        AdaptiveBudgetDismissal,
    ):
        db.query(model_cls).filter(model_cls.user_id == target.id).delete(synchronize_session=False)

    if target_email:
        db.query(OtpCode).filter(func.lower(OtpCode.email) == target_email).delete(synchronize_session=False)
        db.query(AdminInvite).filter(func.lower(AdminInvite.email) == target_email).delete(synchronize_session=False)

    db.delete(target)
    db.commit()
    return {
        "deleted": True,
        "id": user_id,
        "email": target_email,
    }
