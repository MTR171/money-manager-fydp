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
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, text
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from auth import get_current_user
from database import DATABASE_URL, get_db
from email_service import send_admin_invite_email
from models import (
    AdaptiveBudgetDismissal,
    AdminAuditLog,
    AdminInvite,
    Announcement,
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
    UserFlag,
    Wallet,
    WalletTransfer,
)
from services.ai_provider import get_ai_provider_config, get_ai_usage_counts

router = APIRouter(prefix="/api/admin", tags=["Admin"])
announcement_router = APIRouter(prefix="/api/announcement", tags=["Announcements"])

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


def _write_audit_log(
    db: Session,
    actor: User,
    action: str,
    target: Optional[str] = None,
    details: Optional[str] = None,
) -> None:
    """Append an immutable entry to admin_audit_logs (caller commits)."""
    db.add(
        AdminAuditLog(
            actor_email=(actor.email or "").strip().lower(),
            actor_role=get_user_role(actor),
            action=action[:64],
            target=(target or "")[:160] or None,
            details=(details or "")[:280] or None,
        )
    )


def _compute_stats_payload(db: Session) -> dict:
    now = datetime.utcnow()
    seven_days_ago = now - timedelta(days=7)

    total_users = db.query(func.count(User.id)).scalar() or 0
    new_signups_7d = (
        db.query(func.count(User.id))
        .filter(User.created_at >= seven_days_ago)
        .scalar()
        or 0
    )
    suspended_users = (
        db.query(func.count(User.id))
        .filter(User.is_suspended == True)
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
    open_flags = (
        db.query(func.count(UserFlag.id))
        .filter(UserFlag.status == "open")
        .scalar()
        or 0
    )
    db_healthy = True
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        db_healthy = False
    db_dialect = "postgresql" if "postgresql" in (DATABASE_URL or "") else "sqlite"

    return {
        "total_users": int(total_users),
        "new_signups_7d": int(new_signups_7d),
        "suspended_users": int(suspended_users),
        "total_transactions": int(total_transactions),
        "active_ai_provider": _active_ai_provider_label(),
        "ai_usage": get_ai_usage_counts(db),
        "db_status": "healthy" if db_healthy else "degraded",
        "db_dialect": db_dialect,
        "pending_invites": int(pending_invites),
        "open_flags": int(open_flags),
    }


def _serialize_announcement(row: Announcement) -> dict:
    return {
        "id": row.id,
        "message": row.message,
        "level": row.level,
        "is_active": bool(row.is_active),
        "created_by_email": row.created_by_email,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


@announcement_router.get("/active")
def get_active_announcement(db: Session = Depends(get_db)):
    """Public/authenticated endpoint returning the active global dashboard banner."""
    row = (
        db.query(Announcement)
        .filter(Announcement.is_active == True)
        .order_by(Announcement.updated_at.desc(), Announcement.id.desc())
        .first()
    )
    if not row:
        return {"active": False, "announcement": None}
    return {"active": True, "announcement": _serialize_announcement(row)}


class AdminInviteCreateRequest(BaseModel):
    email: EmailStr


class AdminInviteAcceptRequest(BaseModel):
    token: str


class AnnouncementUpsertRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=280)
    level: Literal["info", "warning"] = "info"
    is_active: bool = True


class UserFlagCreateRequest(BaseModel):
    target_user_id: int
    reason: str = Field(..., min_length=3, max_length=280)


class UserFlagActionRequest(BaseModel):
    action: Literal["dismiss", "resolve", "suspend"]


class UserSuspendRequest(BaseModel):
    suspended: Optional[bool] = None


@router.get("/overview")
def get_admin_overview(
    admin_user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return _compute_stats_payload(db)


@router.get("/stats")
def get_admin_stats(
    admin_user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return _compute_stats_payload(db)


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
            "is_suspended": bool(getattr(u, "is_suspended", False)),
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
    _write_audit_log(db, super_admin, "create_invite", target=target_email, details="Issued 24h admin invite")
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
    _write_audit_log(db, user_row, "accept_invite", target=user_row.email, details=f"Invited by {invite.invited_by}")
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
        _write_audit_log(db, super_admin, "promote_admin", target=target.email, details=f"user_id={target.id} -> admin")
        db.commit()
        db.refresh(target)

    return {
        "id": target.id,
        "email": target.email,
        "role": get_user_role(target),
        "is_admin": is_user_admin(target),
        "is_super_admin": is_user_super_admin(target),
        "is_suspended": bool(getattr(target, "is_suspended", False)),
    }


@router.patch("/users/{user_id}/suspend")
def toggle_suspend_user(
    user_id: int,
    payload: Optional[UserSuspendRequest] = None,
    super_admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")

    if target.id == super_admin.id or is_user_super_admin(target):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Super Admin account cannot be suspended.",
        )

    currently = bool(getattr(target, "is_suspended", False))
    next_state = (not currently) if (payload is None or payload.suspended is None) else bool(payload.suspended)
    target.is_suspended = next_state
    action = "suspend_user" if next_state else "unsuspend_user"
    _write_audit_log(db, super_admin, action, target=target.email, details=f"user_id={target.id}")
    db.commit()
    db.refresh(target)

    return {
        "id": target.id,
        "email": target.email,
        "role": get_user_role(target),
        "is_admin": is_user_admin(target),
        "is_super_admin": is_user_super_admin(target),
        "is_suspended": bool(target.is_suspended),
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
    _write_audit_log(db, super_admin, "revoke_admin", target=target.email, details=f"user_id={target.id} -> user")
    db.commit()
    db.refresh(target)

    return {
        "id": target.id,
        "email": target.email,
        "role": "user",
        "is_admin": False,
        "is_super_admin": False,
        "is_suspended": bool(getattr(target, "is_suspended", False)),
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
    db.query(UserFlag).filter(UserFlag.target_user_id == target.id).delete(synchronize_session=False)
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

    _write_audit_log(db, super_admin, "delete_user", target=target_email, details=f"Deleted user_id={user_id}")
    db.delete(target)
    db.commit()
    return {
        "deleted": True,
        "id": user_id,
        "email": target_email,
    }


# ── Global Announcement Banner (Admin & Super Admin write; Super Admin clear) ─
@router.post("/announcement")
def upsert_announcement(
    payload: AnnouncementUpsertRequest,
    admin_user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    msg = (payload.message or "").strip()
    if not msg:
        raise HTTPException(status_code=400, detail="Announcement message cannot be empty.")

    # Deactivate prior active announcements so only one banner displays
    db.query(Announcement).filter(Announcement.is_active == True).update(
        {Announcement.is_active: False}, synchronize_session=False
    )
    row = Announcement(
        message=msg,
        level=payload.level,
        is_active=bool(payload.is_active),
        created_by_email=(admin_user.email or "").strip().lower(),
        updated_at=datetime.utcnow(),
    )
    db.add(row)
    _write_audit_log(
        db,
        admin_user,
        "post_announcement",
        target=f"level:{payload.level}",
        details=msg[:160],
    )
    db.commit()
    db.refresh(row)
    return _serialize_announcement(row)


@router.delete("/announcement")
def clear_announcement(
    super_admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    db.query(Announcement).filter(Announcement.is_active == True).update(
        {Announcement.is_active: False}, synchronize_session=False
    )
    _write_audit_log(db, super_admin, "clear_announcement", target="global_banner", details="Cleared active announcement")
    db.commit()
    return {"cleared": True}


# ── Flagged Account Queue (Admin submits; Super Admin reviews & resolves) ─────
@router.post("/flags", status_code=201)
def create_user_flag(
    payload: UserFlagCreateRequest,
    admin_user: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    target = db.query(User).filter(User.id == payload.target_user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Target user not found.")
    if is_user_super_admin(target):
        raise HTTPException(status_code=400, detail="Super Admin account cannot be flagged.")
    reason = (payload.reason or "").strip()
    if len(reason) < 3:
        raise HTTPException(status_code=400, detail="Please provide a short reason (at least 3 characters).")

    flag = UserFlag(
        target_user_id=target.id,
        reported_by_email=(admin_user.email or "").strip().lower(),
        reason=reason,
        status="open",
    )
    db.add(flag)
    _write_audit_log(
        db,
        admin_user,
        "flag_user",
        target=target.email,
        details=reason[:160],
    )
    db.commit()
    db.refresh(flag)

    return {
        "id": flag.id,
        "target_user_id": flag.target_user_id,
        "target_email": target.email,
        "target_full_name": target.full_name or "",
        "reported_by_email": flag.reported_by_email,
        "reason": flag.reason,
        "status": flag.status,
        "created_at": flag.created_at.isoformat() if flag.created_at else None,
        "resolved_at": None,
    }


@router.get("/flags")
def list_user_flags(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    super_admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    q = db.query(UserFlag)
    if status_filter and status_filter in ("open", "resolved", "dismissed"):
        q = q.filter(UserFlag.status == status_filter)
    rows = q.order_by(UserFlag.created_at.desc()).limit(100).all()

    user_ids = {r.target_user_id for r in rows}
    users_by_id = (
        {u.id: u for u in db.query(User).filter(User.id.in_(user_ids)).all()}
        if user_ids
        else {}
    )
    result = []
    for r in rows:
        tu = users_by_id.get(r.target_user_id)
        result.append({
            "id": r.id,
            "target_user_id": r.target_user_id,
            "target_email": tu.email if tu else f"user#{r.target_user_id}",
            "target_full_name": (tu.full_name or "") if tu else "",
            "target_is_suspended": bool(getattr(tu, "is_suspended", False)) if tu else False,
            "reported_by_email": r.reported_by_email,
            "reason": r.reason,
            "status": r.status,
            "created_at": r.created_at.isoformat() if r.created_at else None,
            "resolved_at": r.resolved_at.isoformat() if r.resolved_at else None,
        })
    return result


@router.patch("/flags/{flag_id}")
def resolve_user_flag(
    flag_id: int,
    payload: UserFlagActionRequest,
    super_admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    flag = db.query(UserFlag).filter(UserFlag.id == flag_id).first()
    if not flag:
        raise HTTPException(status_code=404, detail="Flag report not found.")
    target = db.query(User).filter(User.id == flag.target_user_id).first()
    target_label = target.email if target else f"user#{flag.target_user_id}"

    now = datetime.utcnow()
    if payload.action == "suspend":
        if not target:
            raise HTTPException(status_code=404, detail="Target user no longer exists.")
        if target.id == super_admin.id or is_user_super_admin(target):
            raise HTTPException(status_code=400, detail="Super Admin account cannot be suspended.")
        target.is_suspended = True
        flag.status = "resolved"
        flag.resolved_at = now
        _write_audit_log(db, super_admin, "flag_suspend_user", target=target_label, details=f"flag_id={flag.id}: {flag.reason[:120]}")
    elif payload.action == "resolve":
        flag.status = "resolved"
        flag.resolved_at = now
        _write_audit_log(db, super_admin, "resolve_flag", target=target_label, details=f"flag_id={flag.id}")
    else:
        flag.status = "dismissed"
        flag.resolved_at = now
        _write_audit_log(db, super_admin, "dismiss_flag", target=target_label, details=f"flag_id={flag.id}")

    db.commit()
    db.refresh(flag)
    return {
        "id": flag.id,
        "status": flag.status,
        "target_user_id": flag.target_user_id,
        "target_is_suspended": bool(getattr(target, "is_suspended", False)) if target else False,
        "resolved_at": flag.resolved_at.isoformat() if flag.resolved_at else None,
    }


# ── Admin Audit Logs (Super Admin ONLY) ───────────────────────────────────────
@router.get("/audit-logs")
def list_audit_logs(
    limit: int = Query(default=100, ge=1, le=250),
    super_admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(AdminAuditLog)
        .order_by(AdminAuditLog.created_at.desc(), AdminAuditLog.id.desc())
        .limit(limit)
        .all()
    )
    return [
        {
            "id": r.id,
            "actor_email": r.actor_email,
            "actor_role": r.actor_role,
            "action": r.action,
            "target": r.target,
            "details": r.details,
            "created_at": r.created_at.isoformat() if r.created_at else None,
        }
        for r in rows
    ]
