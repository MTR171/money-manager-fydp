from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import text
from pydantic import BaseModel
from typing import Optional
from datetime import datetime
from database import get_db
from auth import get_current_user
from models import Wallet, WalletTransfer, Transaction, User

router = APIRouter(prefix="/api/wallets", tags=["wallets"])

# ── Pydantic schemas ──────────────────────────────────────────────────────────
class WalletCreate(BaseModel):
    name: str
    type: str = "cash"
    balance: float = 0.0
    color: Optional[str] = None
    icon: Optional[str] = None

class WalletUpdate(BaseModel):
    name: Optional[str] = None
    type: Optional[str] = None
    balance: Optional[float] = None
    color: Optional[str] = None
    icon: Optional[str] = None

class TransferCreate(BaseModel):
    from_wallet_id: int
    to_wallet_id: int
    amount: float
    note: Optional[str] = None
    date: Optional[str] = None

# ── WALLET SUBTYPE CONFIG ────────────────────────────────────────────────────
VALID_WALLET_TYPES = {"cash", "bkash", "nagad", "rocket", "bank", "other"}
WALLET_ICONS = {"cash": "💵", "bkash": "📱", "nagad": "🟠", "rocket": "🚀", "bank": "🏦", "other": "👛"}
WALLET_COLORS = {"cash": "#f59e0b", "bkash": "#e11d48", "nagad": "#f97316", "rocket": "#9333ea", "bank": "#3b82f6", "other": "#8b5cf6"}

def _normalize_wallet_type(raw_type: Optional[str]) -> str:
    t = (raw_type or "other").strip().lower()
    if t in VALID_WALLET_TYPES:
        return t
    if "bkash" in t or "b-kash" in t:
        return "bkash"
    if "nagad" in t:
        return "nagad"
    if "rocket" in t or "dbbl" in t or "16216" in t:
        return "rocket"
    if "bank" in t:
        return "bank"
    if "cash" in t:
        return "cash"
    return "other"

# ── GET all wallets ───────────────────────────────────────────────────────────
@router.get("")
def get_wallets(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    wallets = db.query(Wallet).filter(Wallet.user_id == current_user.id).all()
    result = []
    for w in wallets:
        # Calculate total transfer in/out
        transfers_out = sum(t.amount for t in w.transfers_from)
        transfers_in  = sum(t.amount for t in w.transfers_to)
        result.append({
            "id": w.id,
            "name": w.name,
            "type": w.type,
            "balance": w.balance,
            "color": w.color,
            "icon": w.icon,
            "created_at": w.created_at.isoformat() if w.created_at else None,
        })
    total = sum(w["balance"] for w in result)
    return {"wallets": result, "total_balance": total}

# ── POST create wallet ────────────────────────────────────────────────────────
@router.post("")
def create_wallet(payload: WalletCreate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    w_type = _normalize_wallet_type(payload.type)
    icon = (payload.icon or "").strip() or WALLET_ICONS.get(w_type, "👛")
    color = (payload.color or "").strip() or WALLET_COLORS.get(w_type, "#10b981")
    wallet = Wallet(
        user_id=current_user.id,
        name=payload.name.strip(),
        type=w_type,
        balance=payload.balance,
        color=color,
        icon=icon,
    )
    db.add(wallet)
    db.commit()
    db.refresh(wallet)
    return {"message": "Wallet created", "wallet": {"id": wallet.id, "name": wallet.name, "type": wallet.type, "balance": wallet.balance, "color": wallet.color, "icon": wallet.icon}}

# ── PUT update wallet ─────────────────────────────────────────────────────────
@router.put("/{wallet_id}")
def update_wallet(wallet_id: int, payload: WalletUpdate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    wallet = db.query(Wallet).filter(Wallet.id == wallet_id, Wallet.user_id == current_user.id).first()
    if not wallet:
        raise HTTPException(status_code=404, detail="Wallet not found")
    if payload.name is not None:
        wallet.name = payload.name.strip()
    if payload.type is not None:
        wallet.type = _normalize_wallet_type(payload.type)
    if payload.balance is not None:
        wallet.balance = payload.balance
    if payload.color is not None:
        wallet.color = payload.color
    if payload.icon is not None:
        wallet.icon = payload.icon
    db.commit()
    db.refresh(wallet)
    return {"message": "Wallet updated", "wallet": {"id": wallet.id, "name": wallet.name, "type": wallet.type, "balance": wallet.balance, "color": wallet.color, "icon": wallet.icon}}

# ── DELETE wallet ─────────────────────────────────────────────────────────────
@router.delete("/{wallet_id}")
def delete_wallet(wallet_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    wallet = db.query(Wallet).filter(Wallet.id == wallet_id, Wallet.user_id == current_user.id).first()
    if not wallet:
        raise HTTPException(status_code=404, detail="Wallet not found")
    # Unlink transactions and remove referencing transfers cleanly (FK-safe on PostgreSQL)
    db.query(Transaction).filter(
        Transaction.user_id == current_user.id,
        Transaction.wallet_id == wallet_id,
    ).update({Transaction.wallet_id: None}, synchronize_session=False)
    db.query(WalletTransfer).filter(
        WalletTransfer.user_id == current_user.id,
        (WalletTransfer.from_wallet_id == wallet_id) | (WalletTransfer.to_wallet_id == wallet_id),
    ).delete(synchronize_session=False)
    db.delete(wallet)
    db.commit()
    return {"message": "Wallet deleted"}

# ── POST transfer between wallets ─────────────────────────────────────────────
@router.post("/transfer")
def transfer_between_wallets(payload: TransferCreate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from_w = db.query(Wallet).filter(Wallet.id == payload.from_wallet_id, Wallet.user_id == current_user.id).first()
    to_w   = db.query(Wallet).filter(Wallet.id == payload.to_wallet_id,   Wallet.user_id == current_user.id).first()
    if not from_w or not to_w:
        raise HTTPException(status_code=404, detail="Wallet not found")
    if from_w.balance < payload.amount:
        raise HTTPException(status_code=400, detail="Insufficient balance")
    from_w.balance -= payload.amount
    to_w.balance   += payload.amount
    try:
        transfer_date = datetime.fromisoformat(str(payload.date).replace("Z", "+00:00")).replace(tzinfo=None) if payload.date else datetime.utcnow()
    except Exception:
        transfer_date = datetime.utcnow()
    transfer = WalletTransfer(
        user_id=current_user.id,
        from_wallet_id=payload.from_wallet_id,
        to_wallet_id=payload.to_wallet_id,
        amount=payload.amount,
        date=transfer_date,
        note=payload.note,
    )
    db.add(transfer)
    db.commit()
    return {"message": "Transfer successful", "from_balance": from_w.balance, "to_balance": to_w.balance}

# ── GET transfer history ──────────────────────────────────────────────────────
@router.get("/transfers")
def get_transfers(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    transfers = db.query(WalletTransfer).filter(WalletTransfer.user_id == current_user.id).order_by(WalletTransfer.date.desc()).limit(50).all()
    result = []
    for t in transfers:
        result.append({
            "id": t.id,
            "from_wallet": t.from_wallet.name if t.from_wallet else "?",
            "to_wallet": t.to_wallet.name if t.to_wallet else "?",
            "amount": t.amount,
            "date": t.date.isoformat() if t.date else None,
            "note": t.note,
        })
    return {"transfers": result}
