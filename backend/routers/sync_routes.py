import uuid
from collections import Counter
from datetime import datetime
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from auth import get_current_user
from database import DATABASE_URL, get_db, get_persistence_mode
from models import (
    Bill,
    CategoryBudget,
    CustomCategory,
    Goal,
    LoanEntry,
    SystemMeta,
    Transaction,
    User,
    Wallet,
    WalletTransfer,
)

router = APIRouter(prefix="/api/sync", tags=["Sync & Persistence"])


def _parse_dt(val: Any, fallback: Optional[datetime] = None) -> Optional[datetime]:
    if not val:
        return fallback
    if isinstance(val, datetime):
        return val.replace(tzinfo=None)
    s = str(val).strip()
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).replace(tzinfo=None)
    except Exception:
        try:
            return datetime.strptime(s[:10], "%Y-%m-%d")
        except Exception:
            return fallback


def get_or_create_db_instance_id(db: Session) -> str:
    meta = db.query(SystemMeta).filter(SystemMeta.key == "db_instance_id").first()
    if meta and meta.value:
        return meta.value
    new_id = str(uuid.uuid4())
    meta = SystemMeta(key="db_instance_id", value=new_id)
    db.add(meta)
    db.commit()
    return new_id


def _has_only_seed_transactions(db: Session, user_id: int) -> bool:
    """Return True when the user's server transactions are empty or strictly match initial seed rows."""
    tx_count = db.query(Transaction).filter(Transaction.user_id == user_id).count()
    if tx_count == 0 or tx_count == 15:
        return True
    if tx_count == 68:
        non_sep = (
            db.query(Transaction)
            .filter(
                Transaction.user_id == user_id,
                (Transaction.date < datetime(2026, 9, 1)) | (Transaction.date >= datetime(2026, 10, 1)),
            )
            .count()
        )
        return non_sep == 0
    return False


def _looks_like_fresh_seed(db: Session, user_id: int) -> bool:
    """Detect whether this user's data on the server only contains initial/seed transactions."""
    if (
        db.query(Bill).filter(Bill.user_id == user_id).count() > 0
        or db.query(LoanEntry).filter(LoanEntry.user_id == user_id).count() > 0
        or db.query(Wallet).filter(Wallet.user_id == user_id).count() > 0
        or db.query(Goal).filter(Goal.user_id == user_id).count() > 0
        or db.query(CategoryBudget).filter(CategoryBudget.user_id == user_id).count() > 0
        or db.query(CustomCategory).filter(CustomCategory.user_id == user_id).count() > 0
    ):
        return False

    return _has_only_seed_transactions(db, user_id)


class RestoreVaultRequest(BaseModel):
    mode: Literal["merge_missing", "replace_all"] = "merge_missing"
    restore_transactions: bool = True
    user_profile: Optional[Dict[str, Any]] = None
    custom_categories: List[Dict[str, Any]] = []
    wallets: List[Dict[str, Any]] = []
    wallet_transfers: List[Dict[str, Any]] = []
    loans: List[Dict[str, Any]] = []
    bills: List[Dict[str, Any]] = []
    goals: List[Dict[str, Any]] = []
    category_budgets: List[Dict[str, Any]] = []
    transactions: List[Dict[str, Any]] = []


@router.get("/vault")
def export_account_vault(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Export complete user state + DB persistence metadata in one request."""
    db_instance_id = get_or_create_db_instance_id(db)
    db_type = "postgresql" if "postgresql" in DATABASE_URL else "sqlite"

    wallets = db.query(Wallet).filter(Wallet.user_id == current_user.id).order_by(Wallet.id.asc()).all()
    wallet_name_by_id = {w.id: w.name for w in wallets}

    transfers = db.query(WalletTransfer).filter(WalletTransfer.user_id == current_user.id).order_by(WalletTransfer.date.desc()).all()
    loans = db.query(LoanEntry).filter(LoanEntry.user_id == current_user.id).order_by(LoanEntry.date.desc()).all()
    bills = db.query(Bill).filter(Bill.user_id == current_user.id).order_by(Bill.due_date.asc()).all()
    goals = db.query(Goal).filter(Goal.user_id == current_user.id).order_by(Goal.created_at.desc()).all()
    custom_cats = db.query(CustomCategory).filter(CustomCategory.user_id == current_user.id).order_by(CustomCategory.created_at.asc()).all()
    budgets = db.query(CategoryBudget).filter(CategoryBudget.user_id == current_user.id).all()
    transactions = db.query(Transaction).filter(Transaction.user_id == current_user.id).order_by(Transaction.date.desc()).all()

    return {
        "db_instance_id": db_instance_id,
        "database": db_type,
        "persistence_mode": get_persistence_mode(),
        "exported_at": datetime.utcnow().isoformat(),
        "user_profile": {
            "email": current_user.email,
            "full_name": current_user.full_name,
            "monthly_income": current_user.monthly_income,
            "target_savings_goal": current_user.target_savings_goal,
            "currency": current_user.currency,
            "sms_webhook_token": current_user.sms_webhook_token,
        },
        "custom_categories": [
            {
                "id": c.id,
                "name": c.name,
                "type": c.type,
                "icon": c.icon,
                "color": c.color,
            }
            for c in custom_cats
        ],
        "wallets": [
            {
                "id": w.id,
                "name": w.name,
                "type": w.type,
                "balance": w.balance,
                "color": w.color,
                "icon": w.icon,
            }
            for w in wallets
        ],
        "wallet_transfers": [
            {
                "id": t.id,
                "from_wallet_id": t.from_wallet_id,
                "to_wallet_id": t.to_wallet_id,
                "from_wallet_name": wallet_name_by_id.get(t.from_wallet_id),
                "to_wallet_name": wallet_name_by_id.get(t.to_wallet_id),
                "amount": t.amount,
                "date": t.date.isoformat() if t.date else None,
                "note": t.note,
            }
            for t in transfers
        ],
        "loans": [
            {
                "id": l.id,
                "person_name": l.person_name,
                "amount": l.amount,
                "type": l.type,
                "date": l.date.isoformat() if l.date else None,
                "note": l.note,
                "is_settled": bool(l.is_settled),
                "settled_date": l.settled_date.isoformat() if l.settled_date else None,
            }
            for l in loans
        ],
        "bills": [
            {
                "id": b.id,
                "title": b.title,
                "amount": b.amount,
                "due_date": b.due_date.isoformat() if b.due_date else None,
                "is_paid": bool(b.is_paid),
                "recurring_frequency": b.recurring_frequency,
                "category": b.category,
            }
            for b in bills
        ],
        "goals": [
            {
                "id": g.id,
                "title": g.title,
                "target_amount": g.target_amount,
                "current_amount": g.current_amount,
                "deadline": g.deadline.isoformat() if g.deadline else None,
                "icon": g.icon,
            }
            for g in goals
        ],
        "category_budgets": [
            {
                "id": cb.id,
                "category": cb.category,
                "monthly_limit": cb.monthly_limit,
                "month": cb.month,
                "year": cb.year,
                "rollover_enabled": bool(getattr(cb, "rollover_enabled", False)),
                "rollover_amount": float(getattr(cb, "rollover_amount", 0.0) or 0.0),
            }
            for cb in budgets
        ],
        "transactions": [
            {
                "id": tx.id,
                "wallet_id": tx.wallet_id,
                "wallet_name": wallet_name_by_id.get(tx.wallet_id) if tx.wallet_id else None,
                "amount": tx.amount,
                "type": tx.type,
                "category": tx.category,
                "date": tx.date.isoformat() if tx.date else None,
                "note": tx.note,
            }
            for tx in transactions
        ],
        "entity_counts": {
            "wallets": len(wallets),
            "wallet_transfers": len(transfers),
            "loans": len(loans),
            "bills": len(bills),
            "goals": len(goals),
            "custom_categories": len(custom_cats),
            "category_budgets": len(budgets),
            "transactions": len(transactions),
        },
    }


@router.post("/vault/restore")
def restore_account_vault(
    payload: RestoreVaultRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Atomically restore user's Bills, Loans, Wallets, Transfers, Goals, Category Budgets,
    Custom Categories, Profile settings, and Transactions after a container reset or manual JSON import.
    """
    uid = current_user.id
    is_replace = payload.mode == "replace_all"
    should_replace_txs = is_replace or _looks_like_fresh_seed(db, uid) or _has_only_seed_transactions(db, uid)

    restored = {
        "custom_categories": 0,
        "wallets": 0,
        "wallet_transfers": 0,
        "loans": 0,
        "bills": 0,
        "goals": 0,
        "category_budgets": 0,
        "transactions": 0,
    }

    try:
        if is_replace:
            # Remove in strict FK order for Postgres compatibility
            db.query(Transaction).filter(Transaction.user_id == uid).delete(synchronize_session=False)
            db.query(WalletTransfer).filter(WalletTransfer.user_id == uid).delete(synchronize_session=False)
            db.query(Wallet).filter(Wallet.user_id == uid).delete(synchronize_session=False)
            db.query(LoanEntry).filter(LoanEntry.user_id == uid).delete(synchronize_session=False)
            db.query(Bill).filter(Bill.user_id == uid).delete(synchronize_session=False)
            db.query(Goal).filter(Goal.user_id == uid).delete(synchronize_session=False)
            db.query(CategoryBudget).filter(CategoryBudget.user_id == uid).delete(synchronize_session=False)
            db.query(CustomCategory).filter(CustomCategory.user_id == uid).delete(synchronize_session=False)
            db.flush()

        # 1. Restore User Profile & SMS Webhook Token
        if payload.user_profile:
            prof = payload.user_profile
            if prof.get("full_name"):
                current_user.full_name = str(prof["full_name"]).strip()
            if prof.get("monthly_income") is not None:
                current_user.monthly_income = float(prof["monthly_income"])
            if prof.get("target_savings_goal") is not None:
                current_user.target_savings_goal = float(prof["target_savings_goal"])
            if prof.get("currency"):
                current_user.currency = str(prof["currency"])
            saved_hook = prof.get("sms_webhook_token")
            if saved_hook and (is_replace or not current_user.sms_webhook_token):
                existing_owner = db.query(User).filter(
                    User.sms_webhook_token == saved_hook,
                    User.id != uid,
                ).first()
                if not existing_owner:
                    current_user.sms_webhook_token = str(saved_hook)

        # 2. Restore Custom Categories
        existing_cats = {
            (c.name or "").strip().lower()
            for c in db.query(CustomCategory).filter(CustomCategory.user_id == uid).all()
        }
        for item in payload.custom_categories:
            name = str(item.get("name") or "").strip()
            if not name or name.lower() in existing_cats:
                continue
            existing_cats.add(name.lower())
            db.add(CustomCategory(
                user_id=uid,
                name=name,
                type=item.get("type") or "expense",
                icon=item.get("icon") or "📌",
                color=item.get("color") or "#10b981",
            ))
            restored["custom_categories"] += 1

        # 3. Restore Wallets (preserving ID/name map for transactions & transfers)
        wallet_id_map: Dict[int, int] = {}
        wallet_name_map: Dict[str, int] = {}
        existing_wallets = db.query(Wallet).filter(Wallet.user_id == uid).all()
        for ew in existing_wallets:
            if ew.name:
                wallet_name_map[ew.name.strip().lower()] = ew.id

        for item in payload.wallets:
            name = str(item.get("name") or "").strip()
            if not name:
                continue
            old_id = item.get("id")
            key_name = name.lower()
            if key_name in wallet_name_map:
                new_id = wallet_name_map[key_name]
                if old_id is not None:
                    try:
                        wallet_id_map[int(old_id)] = new_id
                    except (TypeError, ValueError):
                        pass
                continue
            w = Wallet(
                user_id=uid,
                name=name,
                type=item.get("type") or "cash",
                balance=float(item.get("balance") or 0.0),
                color=item.get("color") or "#10b981",
                icon=item.get("icon") or "💵",
            )
            db.add(w)
            db.flush()
            wallet_name_map[key_name] = w.id
            if old_id is not None:
                try:
                    wallet_id_map[int(old_id)] = w.id
                except (TypeError, ValueError):
                    pass
            restored["wallets"] += 1

        # 4. Restore Wallet Transfers
        if is_replace or db.query(WalletTransfer).filter(WalletTransfer.user_id == uid).count() == 0:
            for item in payload.wallet_transfers:
                from_id = None
                to_id = None
                if item.get("from_wallet_id") is not None:
                    from_id = wallet_id_map.get(int(item["from_wallet_id"])) if str(item["from_wallet_id"]).isdigit() else None
                if not from_id and item.get("from_wallet_name"):
                    from_id = wallet_name_map.get(str(item["from_wallet_name"]).strip().lower())

                if item.get("to_wallet_id") is not None:
                    to_id = wallet_id_map.get(int(item["to_wallet_id"])) if str(item["to_wallet_id"]).isdigit() else None
                if not to_id and item.get("to_wallet_name"):
                    to_id = wallet_name_map.get(str(item["to_wallet_name"]).strip().lower())

                amt = float(item.get("amount") or 0.0)
                if from_id and to_id and amt > 0:
                    db.add(WalletTransfer(
                        user_id=uid,
                        from_wallet_id=from_id,
                        to_wallet_id=to_id,
                        amount=amt,
                        date=_parse_dt(item.get("date"), datetime.utcnow()),
                        note=item.get("note"),
                    ))
                    restored["wallet_transfers"] += 1

        # 5. Restore Loans
        if is_replace or db.query(LoanEntry).filter(LoanEntry.user_id == uid).count() == 0:
            for item in payload.loans:
                person = str(item.get("person_name") or "").strip()
                amt = float(item.get("amount") or 0.0)
                ltype = item.get("type") if item.get("type") in ("lent", "borrowed") else "lent"
                if not person or amt <= 0:
                    continue
                db.add(LoanEntry(
                    user_id=uid,
                    person_name=person,
                    amount=amt,
                    type=ltype,
                    date=_parse_dt(item.get("date"), datetime.utcnow()),
                    note=item.get("note"),
                    is_settled=bool(item.get("is_settled", False)),
                    settled_date=_parse_dt(item.get("settled_date"), None),
                ))
                restored["loans"] += 1

        # 6. Restore Bills
        if is_replace or db.query(Bill).filter(Bill.user_id == uid).count() == 0:
            for item in payload.bills:
                title = str(item.get("title") or "").strip()
                amt = float(item.get("amount") or 0.0)
                if not title or amt <= 0:
                    continue
                db.add(Bill(
                    user_id=uid,
                    title=title,
                    amount=amt,
                    due_date=_parse_dt(item.get("due_date"), datetime.utcnow()),
                    is_paid=bool(item.get("is_paid", False)),
                    recurring_frequency=item.get("recurring_frequency") or "monthly",
                    category=item.get("category") or "Utilities",
                ))
                restored["bills"] += 1

        # 7. Restore Goals
        if is_replace or db.query(Goal).filter(Goal.user_id == uid).count() == 0:
            for item in payload.goals:
                title = str(item.get("title") or "").strip()
                target = float(item.get("target_amount") or 0.0)
                if not title or target <= 0:
                    continue
                db.add(Goal(
                    user_id=uid,
                    title=title,
                    target_amount=target,
                    current_amount=float(item.get("current_amount") or 0.0),
                    deadline=_parse_dt(item.get("deadline"), None),
                    icon=item.get("icon") or "🎯",
                ))
                restored["goals"] += 1

        # 8. Restore Category Budgets
        existing_budgets = {
            (cb.category, cb.month, cb.year): cb
            for cb in db.query(CategoryBudget).filter(CategoryBudget.user_id == uid).all()
        }
        for item in payload.category_budgets:
            cat = str(item.get("category") or "").strip()
            limit_val = float(item.get("monthly_limit") or 0.0)
            month_val = int(item.get("month") or 0)
            year_val = int(item.get("year") or 0)
            if not cat or limit_val <= 0 or not (1 <= month_val <= 12) or year_val < 2000:
                continue
            b_key = (cat, month_val, year_val)
            if b_key in existing_budgets:
                if is_replace:
                    existing_budgets[b_key].monthly_limit = limit_val
                    existing_budgets[b_key].rollover_enabled = bool(item.get("rollover_enabled", False))
                    existing_budgets[b_key].rollover_amount = float(item.get("rollover_amount") or 0.0)
                continue
            db.add(CategoryBudget(
                user_id=uid,
                category=cat,
                monthly_limit=limit_val,
                month=month_val,
                year=year_val,
                rollover_enabled=bool(item.get("rollover_enabled", False)),
                rollover_amount=float(item.get("rollover_amount") or 0.0),
            ))
            restored["category_budgets"] += 1

        # 9. Restore Transactions (replace seed rows OR non-destructively merge missing history)
        if payload.restore_transactions and payload.transactions:
            def _tx_sig(amt_val: float, t_type: str, cat_val: str, dt_val: Optional[datetime], note_val: Optional[str]):
                day_str = dt_val.strftime("%Y-%m-%d") if dt_val else ""
                return (
                    round(float(amt_val), 2),
                    str(t_type or "").strip().lower(),
                    str(cat_val or "Other").strip().lower(),
                    day_str,
                    str(note_val or "").strip().lower(),
                )

            payload_has_non_seed = any(
                (item.get("date") and not str(item.get("date")).startswith("2026-09"))
                for item in payload.transactions
            ) or len(payload.transactions) not in (0, 15, 68)

            existing_sig_counts: Counter = Counter()
            if is_replace:
                pass
            elif _has_only_seed_transactions(db, uid) and payload_has_non_seed:
                db.query(Transaction).filter(Transaction.user_id == uid).delete(synchronize_session=False)
                db.flush()
            else:
                existing_txs = db.query(Transaction).filter(Transaction.user_id == uid).all()
                for et in existing_txs:
                    existing_sig_counts[_tx_sig(et.amount, et.type, et.category, et.date, et.note)] += 1

            for item in payload.transactions:
                amt = float(item.get("amount") or 0.0)
                tx_type = item.get("type")
                cat = str(item.get("category") or "Other").strip() or "Other"
                if amt <= 0 or tx_type not in ("income", "expense"):
                    continue
                parsed_dt = _parse_dt(item.get("date"), datetime.utcnow())
                note_val = item.get("note")
                if not is_replace and existing_sig_counts:
                    sig = _tx_sig(amt, tx_type, cat, parsed_dt, note_val)
                    if existing_sig_counts[sig] > 0:
                        existing_sig_counts[sig] -= 1
                        continue

                resolved_wallet_id = None
                old_wid = item.get("wallet_id")
                if old_wid is not None and str(old_wid).isdigit():
                    resolved_wallet_id = wallet_id_map.get(int(old_wid))
                if not resolved_wallet_id and item.get("wallet_name"):
                    resolved_wallet_id = wallet_name_map.get(str(item["wallet_name"]).strip().lower())

                db.add(Transaction(
                    user_id=uid,
                    wallet_id=resolved_wallet_id,
                    amount=amt,
                    type=tx_type,
                    category=cat,
                    date=parsed_dt,
                    note=note_val,
                ))
                restored["transactions"] += 1

        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Vault restore failed: {exc}")

    return {
        "status": "restored",
        "db_instance_id": get_or_create_db_instance_id(db),
        "restored": restored,
    }
