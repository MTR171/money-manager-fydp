from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.orm import Session
from sqlalchemy import func, case
from typing import List, Optional, Literal, Dict, Any
from collections import Counter
from datetime import datetime, date, timedelta
import json

from pydantic import BaseModel, Field
from database import get_db
from models import User, Transaction, Wallet, WalletTransfer, LoanEntry, BatchIdempotencyKey
from auth import get_current_user
from ml.adaptive_budget import (
    ALL_VALID_BUCKETS,
    ALL_VALID_FLOW_CLASSES,
    CATEGORY_DEFAULT_BUCKET,
    classify_transaction,
    compute_adaptive_budget_plan,
    is_large_unusual_inflow,
    suggest_categories,
)
from ml.category_normalizer import normalize_category
from schemas import (
    TransactionCreate,
    TransactionCreateResponse,
    TransactionClassifyRequest,
    TransactionUpdate,
    TransactionOut,
    SummaryResponse,
    CategoryBreakdown,
)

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
        Transaction.note,
        Transaction.amount,
    ).filter(
        Transaction.user_id == current_user.id,
        Transaction.type == 'expense',
        Transaction.date >= start_dt,
        Transaction.date < end_dt,
    ).all()

    totals: Dict[str, float] = {}
    for r in rows:
        canon = normalize_category(r.category, r.note)
        totals[canon] = totals.get(canon, 0.0) + float(r.amount or 0.0)

    total_expense = sum(totals.values())
    return [
        CategoryBreakdown(
            category=cat,
            amount=round(amt, 2),
            percentage=(amt / total_expense * 100) if total_expense > 0 else 0
        )
        for cat, amt in sorted(totals.items(), key=lambda kv: kv[1], reverse=True)
    ]


# ─── CRUD endpoints ───

@router.post('/', response_model=TransactionCreateResponse)
def create_transaction(
    trans_in: TransactionCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    note_val = trans_in.note if trans_in.note is not None else trans_in.description
    raw_category = (trans_in.category or "").strip()
    if not raw_category:
        suggested = suggest_categories(note_val, trans_in.amount, trans_in.type)
        raise HTTPException(
            status_code=422,
            detail={
                "message": "Category is required. Please choose a sector.",
                "suggested_categories": suggested,
            },
        )
    clean_category = normalize_category(raw_category, note_val)

    tx_dt = trans_in.date.replace(tzinfo=None) if trans_in.date else datetime.utcnow()
    cls = classify_transaction(
        tx_type=trans_in.type,
        amount=trans_in.amount,
        category=clean_category,
        note=note_val,
        existing_flow_class=trans_in.flow_class if trans_in.flow_class in ALL_VALID_FLOW_CLASSES else None,
        existing_bucket=trans_in.budget_bucket if trans_in.budget_bucket in ALL_VALID_BUCKETS else None,
        existing_review_status=trans_in.review_status or "ok",
    )

    if trans_in.wallet_id:
        _apply_wallet_delta(db, current_user.id, trans_in.wallet_id, trans_in.type, trans_in.amount, sign=1)

    new_trans = Transaction(
        user_id=current_user.id,
        wallet_id=trans_in.wallet_id,
        amount=trans_in.amount,
        type=trans_in.type,
        category=clean_category,
        date=tx_dt,
        note=note_val,
        flow_class=cls["flow_class"],
        budget_bucket=cls["budget_bucket"],
        review_status=cls["review_status"],
    )
    db.add(new_trans)
    db.commit()
    db.refresh(new_trans)

    # Check if this inflow should trigger the non-blocking 1-tap classification banner
    large_inflow_prompt = False
    large_inflow_threshold = None
    if trans_in.type == "income":
        hist_txs = db.query(Transaction).filter(
            Transaction.user_id == current_user.id,
            Transaction.id != new_trans.id,
        ).all()
        plan = compute_adaptive_budget_plan(
            transactions=hist_txs,
            monthly_base_income_hint=getattr(current_user, "monthly_base_income_hint", None),
            target_month=tx_dt.month,
            target_year=tx_dt.year,
        )
        has_thin_history = plan["clean_months_count"] < 2
        triggered, threshold = is_large_unusual_inflow(
            tx_type=new_trans.type,
            amount=new_trans.amount,
            flow_class=cls["flow_class"],
            core_income_base=plan["core_income_base"],
            has_thin_history=has_thin_history,
        )
        large_inflow_prompt = triggered
        large_inflow_threshold = threshold if threshold > 0 else None

    out = TransactionCreateResponse.model_validate(new_trans)
    out.large_inflow_prompt = large_inflow_prompt
    out.large_inflow_threshold = large_inflow_threshold
    return out


def _batch_tx_sig(
    dt: Optional[datetime],
    amount: float,
    tx_type: Optional[str],
    category: Optional[str],
    note: Optional[str],
) -> tuple:
    """Canonical signature matching date, amount, type, category, and note for safe batch dedup."""
    day_str = dt.strftime("%Y-%m-%d") if dt else datetime.utcnow().strftime("%Y-%m-%d")
    norm_note = " ".join(str(note or "").split()).lower()
    norm_cat = normalize_category(category, note).strip().lower()
    return (
        day_str,
        round(float(amount or 0.0), 2),
        str(tx_type or "").strip().lower(),
        norm_cat,
        norm_note,
    )


@router.post('/batch', response_model=List[TransactionOut], status_code=201)
def create_transactions_batch(
    items: List[TransactionCreate],
    response: Response,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    if not items:
        response.headers["X-Imported-Count"] = "0"
        response.headers["X-Duplicates-Skipped"] = "0"
        return []

    existing_sig_counts: Counter = Counter()
    existing_txs = db.query(Transaction).filter(Transaction.user_id == current_user.id).all()
    for et in existing_txs:
        existing_sig_counts[_batch_tx_sig(et.date, et.amount, et.type, et.category, et.note)] += 1

    created: List[Transaction] = []
    skipped_count = 0
    for trans_in in items:
        note_val = trans_in.note if trans_in.note is not None else trans_in.description
        if note_val is not None:
            note_val = note_val.strip() or None
        tx_dt = trans_in.date.replace(tzinfo=None) if trans_in.date else datetime.utcnow()
        sig = _batch_tx_sig(tx_dt, trans_in.amount, trans_in.type, trans_in.category, note_val)
        if existing_sig_counts[sig] > 0:
            existing_sig_counts[sig] -= 1
            skipped_count += 1
            continue

        if trans_in.wallet_id:
            _apply_wallet_delta(db, current_user.id, trans_in.wallet_id, trans_in.type, trans_in.amount, sign=1)
        clean_cat = normalize_category(trans_in.category or "Other", note_val)
        cls = classify_transaction(
            tx_type=trans_in.type,
            amount=trans_in.amount,
            category=clean_cat,
            note=note_val,
            existing_flow_class=trans_in.flow_class if trans_in.flow_class in ALL_VALID_FLOW_CLASSES else None,
            existing_bucket=trans_in.budget_bucket if trans_in.budget_bucket in ALL_VALID_BUCKETS else None,
            existing_review_status=trans_in.review_status or "ok",
        )
        new_trans = Transaction(
            user_id=current_user.id,
            wallet_id=trans_in.wallet_id,
            amount=round(float(trans_in.amount), 2),
            type=trans_in.type,
            category=clean_cat,
            date=tx_dt,
            note=note_val,
            flow_class=cls["flow_class"],
            budget_bucket=cls["budget_bucket"],
            review_status=cls["review_status"],
        )
        db.add(new_trans)
        created.append(new_trans)
    db.commit()
    for t in created:
        db.refresh(t)
    response.headers["X-Imported-Count"] = str(len(created))
    response.headers["X-Duplicates-Skipped"] = str(skipped_count)
    return created


class BatchEntryItem(BaseModel):
    entry_kind: Literal['expense', 'income', 'transfer', 'loan'] = 'expense'
    amount: float = Field(gt=0)
    category: Optional[str] = 'Other'
    wallet_id: Optional[int] = None
    to_wallet_id: Optional[int] = None
    person_name: Optional[str] = None
    loan_direction: Optional[Literal['lent', 'borrowed']] = None
    date: Optional[str] = None
    note: Optional[str] = None


class BatchCreateRequest(BaseModel):
    idempotency_key: str = Field(..., min_length=8, max_length=128)
    items: List[BatchEntryItem] = Field(..., min_length=1, max_length=50)


class CreatedRecordRef(BaseModel):
    id: int
    entry_kind: Literal['expense', 'income', 'transfer', 'loan']


class BatchUndoRequest(BaseModel):
    idempotency_key: Optional[str] = None
    created_ids: List[int] = Field(default_factory=list)
    transfer_ids: List[int] = Field(default_factory=list)
    loan_ids: List[int] = Field(default_factory=list)
    created_records: List[CreatedRecordRef] = Field(default_factory=list)


def _parse_entry_dt(raw_date: Optional[str]) -> datetime:
    if not raw_date:
        return datetime.utcnow()
    text = str(raw_date).strip()
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).replace(tzinfo=None)
    except ValueError:
        try:
            d = datetime.strptime(text[:10], "%Y-%m-%d")
            return d.replace(hour=12, minute=0, second=0)
        except ValueError:
            return datetime.utcnow()


@router.post('/batch-create', status_code=201)
def batch_create_entries(
    payload: BatchCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Atomically persist confirmed expense, income, transfer, and loan items in one DB transaction.
    Uses a DB-backed idempotency key so double-taps on slow mobile networks never duplicate rows.
    """
    clean_key = (payload.idempotency_key or "").strip()
    if not clean_key:
        raise HTTPException(status_code=400, detail="idempotency_key is required")

    scoped_key = f"{current_user.id}:{clean_key}"
    existing_idem = (
        db.query(BatchIdempotencyKey)
        .filter(BatchIdempotencyKey.idempotency_key == scoped_key)
        .first()
    )
    if existing_idem:
        try:
            saved = json.loads(existing_idem.result_json)
        except Exception:
            saved = {"created_ids": [], "created_transfer_ids": [], "created_loan_ids": [], "created_records": [], "created_count": 0, "updated_wallets": []}
        saved["skipped_duplicate_batch"] = True
        return saved

    # Validate wallet ownership upfront across all items
    user_wallets: Dict[int, Wallet] = {
        w.id: w for w in db.query(Wallet).filter(Wallet.user_id == current_user.id).all()
    }
    for idx, item in enumerate(payload.items, start=1):
        if item.wallet_id is not None and item.wallet_id not in user_wallets:
            raise HTTPException(status_code=404, detail=f"Wallet not found for item #{idx}")
        if item.to_wallet_id is not None and item.to_wallet_id not in user_wallets:
            raise HTTPException(status_code=404, detail=f"Destination wallet not found for item #{idx}")
        if item.entry_kind == "transfer":
            if item.wallet_id is None or item.to_wallet_id is None:
                raise HTTPException(status_code=400, detail=f"Transfer item #{idx} requires both source and destination wallets")
            if item.wallet_id == item.to_wallet_id:
                raise HTTPException(status_code=400, detail=f"Transfer item #{idx} cannot use the same source and destination wallet")
        if item.entry_kind == "loan":
            if not (item.person_name or "").strip():
                raise HTTPException(status_code=400, detail=f"Loan item #{idx} requires a person name")
            if item.loan_direction not in ("lent", "borrowed"):
                raise HTTPException(status_code=400, detail=f"Loan item #{idx} requires direction 'lent' or 'borrowed'")

    created_tx_ids: List[int] = []
    created_tr_ids: List[int] = []
    created_ln_ids: List[int] = []
    created_records: List[Dict[str, Any]] = []
    touched_wallet_ids = set()

    try:
        for item in payload.items:
            entry_dt = _parse_entry_dt(item.date)
            clean_note = (item.note or "").strip() or None
            amt = round(float(item.amount), 2)

            if item.entry_kind in ("expense", "income"):
                if item.wallet_id is not None:
                    w = user_wallets[item.wallet_id]
                    delta = amt if item.entry_kind == "income" else -amt
                    w.balance = round((w.balance or 0.0) + delta, 2)
                    touched_wallet_ids.add(w.id)
                clean_cat = normalize_category(item.category or "Other", clean_note)
                cls = classify_transaction(
                    tx_type=item.entry_kind,
                    amount=amt,
                    category=clean_cat,
                    note=clean_note,
                    existing_review_status="ok",
                )
                new_tx = Transaction(
                    user_id=current_user.id,
                    wallet_id=item.wallet_id,
                    amount=amt,
                    type=item.entry_kind,
                    category=clean_cat,
                    date=entry_dt,
                    note=clean_note,
                    flow_class=cls["flow_class"],
                    budget_bucket=cls["budget_bucket"],
                    review_status=cls["review_status"],
                )
                db.add(new_tx)
                db.flush()
                created_tx_ids.append(new_tx.id)
                created_records.append({"id": new_tx.id, "entry_kind": item.entry_kind})

            elif item.entry_kind == "transfer":
                from_w = user_wallets[item.wallet_id]
                to_w = user_wallets[item.to_wallet_id]
                from_w.balance = round((from_w.balance or 0.0) - amt, 2)
                to_w.balance = round((to_w.balance or 0.0) + amt, 2)
                touched_wallet_ids.add(from_w.id)
                touched_wallet_ids.add(to_w.id)
                new_tr = WalletTransfer(
                    user_id=current_user.id,
                    from_wallet_id=from_w.id,
                    to_wallet_id=to_w.id,
                    amount=amt,
                    date=entry_dt,
                    note=clean_note,
                )
                db.add(new_tr)
                db.flush()
                created_tr_ids.append(new_tr.id)
                created_records.append({"id": new_tr.id, "entry_kind": "transfer"})

            elif item.entry_kind == "loan":
                new_ln = LoanEntry(
                    user_id=current_user.id,
                    person_name=item.person_name.strip(),
                    amount=amt,
                    type=item.loan_direction,
                    date=entry_dt,
                    note=clean_note,
                )
                db.add(new_ln)
                db.flush()
                created_ln_ids.append(new_ln.id)
                created_records.append({"id": new_ln.id, "entry_kind": "loan"})

        updated_wallets = [
            {"id": wid, "name": user_wallets[wid].name, "balance": user_wallets[wid].balance}
            for wid in sorted(touched_wallet_ids)
        ]

        result = {
            "created_ids": created_tx_ids,
            "created_transfer_ids": created_tr_ids,
            "created_loan_ids": created_ln_ids,
            "created_records": created_records,
            "created_count": len(created_records),
            "updated_wallets": updated_wallets,
            "skipped_duplicate_batch": False,
        }
        db.add(BatchIdempotencyKey(
            user_id=current_user.id,
            idempotency_key=scoped_key,
            result_json=json.dumps(result),
        ))
        db.commit()
        return result
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Failed to save entries atomically. No records were created.")


@router.post('/batch-undo')
def batch_undo_entries(
    payload: BatchUndoRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Safely undo a recently created batch (strict ownership + 10-minute creation window check).
    Reverses wallet deltas for transactions and transfers cleanly in one DB commit.
    """
    tx_ids = set(payload.created_ids or [])
    tr_ids = set(payload.transfer_ids or [])
    ln_ids = set(payload.loan_ids or [])
    for ref in (payload.created_records or []):
        if ref.entry_kind in ("expense", "income"):
            tx_ids.add(ref.id)
        elif ref.entry_kind == "transfer":
            tr_ids.add(ref.id)
        elif ref.entry_kind == "loan":
            ln_ids.add(ref.id)

    if not tx_ids and not tr_ids and not ln_ids:
        raise HTTPException(status_code=400, detail="No record IDs provided for undo.")

    cutoff = datetime.utcnow() - timedelta(minutes=10)
    undone_count = 0

    try:
        if tx_ids:
            tx_rows = (
                db.query(Transaction)
                .filter(
                    Transaction.user_id == current_user.id,
                    Transaction.id.in_(list(tx_ids)),
                    Transaction.created_at >= cutoff,
                )
                .all()
            )
            for tx in tx_rows:
                if tx.wallet_id:
                    w = db.query(Wallet).filter(Wallet.id == tx.wallet_id, Wallet.user_id == current_user.id).first()
                    if w:
                        delta = (tx.amount or 0.0) * (-1 if tx.type == 'income' else 1)
                        w.balance = round((w.balance or 0.0) + delta, 2)
                db.delete(tx)
                undone_count += 1

        if tr_ids:
            tr_rows = (
                db.query(WalletTransfer)
                .filter(
                    WalletTransfer.user_id == current_user.id,
                    WalletTransfer.id.in_(list(tr_ids)),
                    WalletTransfer.created_at >= cutoff,
                )
                .all()
            )
            for tr in tr_rows:
                from_w = db.query(Wallet).filter(Wallet.id == tr.from_wallet_id, Wallet.user_id == current_user.id).first()
                to_w = db.query(Wallet).filter(Wallet.id == tr.to_wallet_id, Wallet.user_id == current_user.id).first()
                if from_w:
                    from_w.balance = round((from_w.balance or 0.0) + (tr.amount or 0.0), 2)
                if to_w:
                    to_w.balance = round((to_w.balance or 0.0) - (tr.amount or 0.0), 2)
                db.delete(tr)
                undone_count += 1

        if ln_ids:
            ln_rows = (
                db.query(LoanEntry)
                .filter(
                    LoanEntry.user_id == current_user.id,
                    LoanEntry.id.in_(list(ln_ids)),
                    LoanEntry.created_at >= cutoff,
                )
                .all()
            )
            for ln in ln_rows:
                db.delete(ln)
                undone_count += 1

        if payload.idempotency_key:
            scoped_key = f"{current_user.id}:{payload.idempotency_key.strip()}"
            db.query(BatchIdempotencyKey).filter(
                BatchIdempotencyKey.user_id == current_user.id,
                BatchIdempotencyKey.idempotency_key == scoped_key,
            ).delete(synchronize_session=False)

        db.commit()
        return {"undone_count": undone_count}
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Failed to undo batch entries cleanly.")


@router.get('/review-queue', response_model=List[TransactionOut])
def get_review_queue(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Return transactions flagged with review_status='needs_review' (e.g. unmatched SMS webhook rows)."""
    return (
        db.query(Transaction)
        .filter(
            Transaction.user_id == current_user.id,
            Transaction.review_status == "needs_review",
        )
        .order_by(Transaction.date.desc())
        .limit(100)
        .all()
    )


@router.get('/', response_model=List[TransactionOut])
def list_transactions(
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    category: Optional[str] = None,
    type: Optional[str] = None,
    wallet_id: Optional[int] = None,
    review_status: Optional[str] = None,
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
    if review_status:
        query = query.filter(Transaction.review_status == review_status)

    return query.order_by(Transaction.date.desc()).offset(skip).limit(limit).all()


@router.patch('/{transaction_id}/classify', response_model=TransactionOut)
def classify_transaction_override(
    transaction_id: int,
    payload: TransactionClassifyRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """One-tap override for flow_class, budget_bucket, category, or review_status."""
    trans = db.query(Transaction).filter(
        Transaction.id == transaction_id,
        Transaction.user_id == current_user.id,
    ).first()
    if not trans:
        raise HTTPException(status_code=404, detail="Transaction not found")

    if payload.category is not None and payload.category.strip():
        trans.category = payload.category.strip()
    if payload.flow_class is not None:
        trans.flow_class = payload.flow_class
        if payload.budget_bucket is None:
            if payload.flow_class == "earmarked_pass_through":
                trans.budget_bucket = "pass_through"
            elif payload.flow_class == "debt_or_transfer":
                trans.budget_bucket = "debt_transfer"
            elif trans.type == "income":
                trans.budget_bucket = "income_base" if payload.flow_class == "base_recurring" else "income_irregular"
            else:
                trans.budget_bucket = CATEGORY_DEFAULT_BUCKET.get(trans.category, "wants")
    if payload.budget_bucket is not None and payload.budget_bucket in ALL_VALID_BUCKETS:
        trans.budget_bucket = payload.budget_bucket
    trans.review_status = payload.review_status or "ok"

    db.commit()
    db.refresh(trans)
    return trans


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
    if trans_in.date is not None:
        trans.date = trans_in.date.replace(tzinfo=None)
    if trans_in.note is not None:
        trans.note = trans_in.note
    elif trans_in.description is not None:
        trans.note = trans_in.description
    if trans_in.category is not None:
        trans.category = normalize_category(trans_in.category, trans.note)
    elif trans_in.note is not None or trans_in.description is not None:
        trans.category = normalize_category(trans.category, trans.note)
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
