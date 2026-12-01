from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import Optional
from datetime import datetime
from database import get_db
from auth import get_current_user
from models import LoanEntry, User

router = APIRouter(prefix="/api/loans", tags=["loans"])

class LoanCreate(BaseModel):
    person_name: str
    amount: float
    type: str           # 'lent' | 'borrowed'
    note: Optional[str] = None
    date: Optional[str] = None

class LoanUpdate(BaseModel):
    person_name: Optional[str] = None
    amount: Optional[float] = None
    note: Optional[str] = None

# ── GET all loans ─────────────────────────────────────────────────────────────
@router.get("")
def get_loans(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    loans = db.query(LoanEntry).filter(LoanEntry.user_id == current_user.id).order_by(LoanEntry.date.desc()).all()
    result = []
    for l in loans:
        result.append({
            "id": l.id,
            "person_name": l.person_name,
            "amount": l.amount,
            "type": l.type,
            "date": l.date.isoformat() if l.date else None,
            "note": l.note,
            "is_settled": l.is_settled,
            "settled_date": l.settled_date.isoformat() if l.settled_date else None,
        })
    # Summary
    total_lent     = sum(l["amount"] for l in result if l["type"] == "lent"     and not l["is_settled"])
    total_borrowed = sum(l["amount"] for l in result if l["type"] == "borrowed" and not l["is_settled"])
    return {
        "loans": result,
        "summary": {
            "total_lent": total_lent,
            "total_borrowed": total_borrowed,
            "net": total_lent - total_borrowed,
        }
    }

# ── POST create loan ──────────────────────────────────────────────────────────
@router.post("")
def create_loan(payload: LoanCreate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if payload.type not in ("lent", "borrowed"):
        raise HTTPException(status_code=400, detail="type must be 'lent' or 'borrowed'")
    try:
        loan_date = datetime.fromisoformat(str(payload.date).replace("Z", "+00:00")).replace(tzinfo=None) if payload.date else datetime.utcnow()
    except Exception:
        loan_date = datetime.utcnow()
    loan = LoanEntry(
        user_id=current_user.id,
        person_name=payload.person_name,
        amount=payload.amount,
        type=payload.type,
        date=loan_date,
        note=payload.note,
    )
    db.add(loan)
    db.commit()
    db.refresh(loan)
    return {"message": "Loan entry created", "loan": {"id": loan.id, "person_name": loan.person_name, "amount": loan.amount, "type": loan.type}}

# ── PATCH settle a loan ───────────────────────────────────────────────────────
@router.patch("/{loan_id}/settle")
def settle_loan(loan_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    loan = db.query(LoanEntry).filter(LoanEntry.id == loan_id, LoanEntry.user_id == current_user.id).first()
    if not loan:
        raise HTTPException(status_code=404, detail="Loan not found")
    loan.is_settled = True
    loan.settled_date = datetime.utcnow()
    db.commit()
    return {"message": "Loan marked as settled", "settled_date": loan.settled_date.isoformat()}

# ── PUT update loan ───────────────────────────────────────────────────────────
@router.put("/{loan_id}")
def update_loan(loan_id: int, payload: LoanUpdate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    loan = db.query(LoanEntry).filter(LoanEntry.id == loan_id, LoanEntry.user_id == current_user.id).first()
    if not loan:
        raise HTTPException(status_code=404, detail="Loan not found")
    if payload.person_name is not None:
        loan.person_name = payload.person_name
    if payload.amount is not None:
        loan.amount = payload.amount
    if payload.note is not None:
        loan.note = payload.note
    db.commit()
    return {"message": "Loan updated"}

# ── DELETE loan ───────────────────────────────────────────────────────────────
@router.delete("/{loan_id}")
def delete_loan(loan_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    loan = db.query(LoanEntry).filter(LoanEntry.id == loan_id, LoanEntry.user_id == current_user.id).first()
    if not loan:
        raise HTTPException(status_code=404, detail="Loan not found")
    db.delete(loan)
    db.commit()
    return {"message": "Loan deleted"}
