from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import func, case
from typing import List, Optional
from collections import Counter
from datetime import datetime, date, timedelta

from database import get_db
from models import User, Transaction, Wallet
from auth import get_current_user
from schemas import TransactionCreate, TransactionUpdate, TransactionOut, SummaryResponse, CategoryBreakdown

router = APIRouter(prefix='/api/transactions', tags=['Transactions'])


def _parse_date(date_str: str) -> datetime:
    """Parse ISO date string safely as naive UTC datetime (SQLite + PostgreSQL safe)."""
    try:
        return datetime.fromisoformat(date_str.replace("Z", "+00:00")).replace(tzinfo=None)
    except ValueError:
        return datetime.strptime(date_str[:10], "%Y-%m-%d")


def _month_bounds(year: int, month: int):
    start = datetime(year, month, 1)
    if month == 12:
        end = datetime(year + 1, 1, 1)
    else:
        end = datetime(year, month + 1, 1)
    return start, end


def _sql_summary(db: Session, user_id: int, start_dt: datetime, end_dt: datetime, period_name: str) -> SummaryResponse:
    """SQL-level SUM aggregation for income & expense inside [start_dt, end_dt)."""
    row = db.query(
        func.coalesce(func.sum(case((Transaction.type == 'income', Transaction.amount), else_=0.0)), 0.0).label("income"),
        func.coalesce(func.sum(case((Transaction.type == 'expense', Transaction.amount), else_=0.0)), 0.0).label("expense"),
    ).filter(
        Transaction.user_id == user_id,
        Transaction.date >= start_dt,
        Transaction.date < end_dt,
    ).first()
    total_income = float(row.income or 0.0) if row else 0.0
    total_expense = float(row.expense or 0.0) if row else 0.0
    net = total_income - total_expense
    savings_rate = (net / total_income * 100) if total_income > 0 else 0.0
    return SummaryResponse(
        total_income=total_income,
        total_expense=total_expense,
        net_balance=net,
        savings_rate=savings_rate,
        period=period_name
    )


def _apply_wallet_delta(db: Session, user_id: int, wallet_id: Optional[int], tx_type: str, amount: float, sign: int = 1):
    """Adjust linked wallet balance when transaction is created (+1) or reversed (-1)."""
    if not wallet_id:
        return
    wallet = db.query(Wallet).filter(Wallet.id == wallet_id, Wallet.user_id == user_id).first()
    if not wallet:
        raise HTTPException(status_code=404, detail="Selected wallet not found")
    delta = amount * (1 if tx_type == 'income' else -1) * sign
    wallet.balance = round((wallet.balance or 0.0) + delta, 2)


# ─── Summary endpoints MUST come BEFORE /{transaction_id} to avoid routing conflict ───

@router.get('/summary/daily', response_model=SummaryResponse)
def get_daily_summary(
    date_str: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    target_date = _parse_date(date_str).date() if date_str else date.today()
    start_dt = datetime(target_date.year, target_date.month, target_date.day)
    end_dt = start_dt + timedelta(days=1)
    return _sql_summary(db, current_user.id, start_dt, end_dt, str(target_date))


@router.get('/summary/weekly', response_model=SummaryResponse)
def get_weekly_summary(
    week_start: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    if week_start:
        start = _parse_date(week_start).date()
    else:
        today = date.today()
        start = today - timedelta(days=today.weekday())
    end = start + timedelta(days=6)
    start_dt = datetime(start.year, start.month, start.day)
    end_dt = datetime(end.year, end.month, end.day) + timedelta(days=1)
    return _sql_summary(db, current_user.id, start_dt, end_dt, f"{start} to {end}")


@router.get('/summary/monthly', response_model=SummaryResponse)
def get_monthly_summary(
    year: Optional[int] = None,
    month: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    today = date.today()
    target_year = year or today.year
    target_month = month or today.month
    start_dt, end_dt = _month_bounds(target_year, target_month)
    return _sql_summary(db, current_user.id, start_dt, end_dt, f"{target_year}-{target_month:02d}")


@router.get('/summary/category-breakdown', response_model=List[CategoryBreakdown])
def get_category_breakdown(
    year: Optional[int] = None,
    month: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    today = date.today()
    target_year = year or today.year
    target_month = month or today.month
    start_dt, end_dt = _month_bounds(target_year, target_month)

    rows = db.query(
        Transaction.category,
        func.coalesce(func.sum(Transaction.amount), 0.0).label("total"),
    ).filter(
        Transaction.user_id == current_user.id,
        Transaction.type == 'expense',
        Transaction.date >= start_dt,
        Transaction.date < end_dt,
    ).group_by(Transaction.category).all()

    total_expense = sum(float(r.total or 0.0) for r in rows)
    return [
        CategoryBreakdown(
            category=r.category,
            amount=float(r.total or 0.0),
            percentage=(float(r.total or 0.0) / total_expense * 100) if total_expense > 0 else 0
        )
        for r in rows
    ]


# ─── CRUD endpoints ───

@router.post('/', response_model=TransactionOut)
def create_transaction(
    trans_in: TransactionCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    note_val = trans_in.note if trans_in.note is not None else trans_in.description
    if trans_in.wallet_id:
        _apply_wallet_delta(db, current_user.id, trans_in.wallet_id, trans_in.type, trans_in.amount, sign=1)

    new_trans = Transaction(
        user_id=current_user.id,
        wallet_id=trans_in.wallet_id,
        amount=trans_in.amount,
        type=trans_in.type,
        category=trans_in.category,
        date=trans_in.date.replace(tzinfo=None) if trans_in.date else datetime.utcnow(),
        note=note_val
    )
    db.add(new_trans)
    db.commit()
    db.refresh(new_trans)
    return new_trans


def _batch_tx_sig(
    dt: Optional[datetime],
    amount: float,
    tx_type: Optional[str],
    category: Optional[str],
    note: Optional[str],
) -> tuple:
    """Canonical signature matching date, amount, type, category, and note for safe batch dedup."""
    day_str = dt.strftime("%Y-%m-%d") if dt else datetime.utcnow().strftime("%Y-%m-%d")
    return (
        day_str,
        round(float(amount or 0.0), 2),
        str(tx_type or "").strip().lower(),
        str(category or "Other").strip().lower(),
        str(note or "").strip().lower(),
    )


@router.post('/batch', response_model=List[TransactionOut], status_code=201)
def create_transactions_batch(
    items: List[TransactionCreate],
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    existing_sig_counts: Counter = Counter()
    existing_txs = db.query(Transaction).filter(Transaction.user_id == current_user.id).all()
    for et in existing_txs:
        existing_sig_counts[_batch_tx_sig(et.date, et.amount, et.type, et.category, et.note)] += 1

    created: List[Transaction] = []
    for trans_in in items:
        note_val = trans_in.note if trans_in.note is not None else trans_in.description
        tx_dt = trans_in.date.replace(tzinfo=None) if trans_in.date else datetime.utcnow()
        sig = _batch_tx_sig(tx_dt, trans_in.amount, trans_in.type, trans_in.category, note_val)
        if existing_sig_counts[sig] > 0:
            existing_sig_counts[sig] -= 1
            continue

        if trans_in.wallet_id:
            _apply_wallet_delta(db, current_user.id, trans_in.wallet_id, trans_in.type, trans_in.amount, sign=1)
        new_trans = Transaction(
            user_id=current_user.id,
            wallet_id=trans_in.wallet_id,
            amount=trans_in.amount,
            type=trans_in.type,
            category=trans_in.category,
            date=tx_dt,
            note=note_val
        )
        db.add(new_trans)
        created.append(new_trans)
    db.commit()
    for t in created:
        db.refresh(t)
    return created


@router.get('/', response_model=List[TransactionOut])
def list_transactions(
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    category: Optional[str] = None,
    type: Optional[str] = None,
    wallet_id: Optional[int] = None,
    limit: int = 100,
    skip: int = 0,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    query = db.query(Transaction).filter(Transaction.user_id == current_user.id)

    if start_date:
        query = query.filter(Transaction.date >= _parse_date(start_date))
    if end_date:
        query = query.filter(Transaction.date <= _parse_date(end_date))
    if category:
        query = query.filter(Transaction.category == category)
    if type:
        query = query.filter(Transaction.type == type)
    if wallet_id is not None:
        query = query.filter(Transaction.wallet_id == wallet_id)

    return query.order_by(Transaction.date.desc()).offset(skip).limit(limit).all()


@router.get('/{transaction_id}', response_model=TransactionOut)
def get_transaction(
    transaction_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    trans = db.query(Transaction).filter(
        Transaction.id == transaction_id,
        Transaction.user_id == current_user.id
    ).first()
    if not trans:
        raise HTTPException(status_code=404, detail="Transaction not found")
    return trans


@router.put('/{transaction_id}', response_model=TransactionOut)
def update_transaction(
    transaction_id: int,
    trans_in: TransactionUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    trans = db.query(Transaction).filter(
        Transaction.id == transaction_id,
        Transaction.user_id == current_user.id
    ).first()
    if not trans:
        raise HTTPException(status_code=404, detail="Transaction not found")

    # Reverse prior wallet adjustment before applying updated fields
    if trans.wallet_id:
        _apply_wallet_delta(db, current_user.id, trans.wallet_id, trans.type, trans.amount, sign=-1)

    if trans_in.amount is not None:
        trans.amount = trans_in.amount
    if trans_in.type is not None:
        trans.type = trans_in.type
    if trans_in.category is not None:
        trans.category = trans_in.category
    if trans_in.date is not None:
        trans.date = trans_in.date.replace(tzinfo=None)
    if trans_in.note is not None:
        trans.note = trans_in.note
    elif trans_in.description is not None:
        trans.note = trans_in.description
    if trans_in.wallet_id is not None:
        trans.wallet_id = trans_in.wallet_id if trans_in.wallet_id > 0 else None

    if trans.wallet_id:
        _apply_wallet_delta(db, current_user.id, trans.wallet_id, trans.type, trans.amount, sign=1)

    db.commit()
    db.refresh(trans)
    return trans


@router.delete('/all')
def delete_all_transactions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Permanently delete ALL transactions for the current user."""
    deleted = db.query(Transaction).filter(Transaction.user_id == current_user.id).delete()
    db.commit()
    return {"message": f"Deleted {deleted} transactions successfully.", "deleted_count": deleted}


@router.delete('/{transaction_id}')
def delete_transaction(
    transaction_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    trans = db.query(Transaction).filter(
        Transaction.id == transaction_id,
        Transaction.user_id == current_user.id
    ).first()
    if not trans:
        raise HTTPException(status_code=404, detail="Transaction not found")

    if trans.wallet_id:
        _apply_wallet_delta(db, current_user.id, trans.wallet_id, trans.type, trans.amount, sign=-1)

    db.delete(trans)
    db.commit()
    return {"message": "Transaction deleted successfully"}
