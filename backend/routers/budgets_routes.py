from datetime import date, datetime
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from sqlalchemy import func
from typing import List, Optional
from database import get_db
from schemas import (
    AdaptiveBudgetApplyRequest,
    AdaptiveBudgetDismissRequest,
    CategoryBudgetCreate,
    CategoryBudgetOut,
    BudgetStatusItem,
    ExpectedPeriodicEventCreate,
    ExpectedPeriodicEventOut,
)
from auth import get_current_user
from ml.adaptive_budget import compute_adaptive_budget_plan
from ml.category_normalizer import normalize_category
from models import (
    AdaptiveBudgetDismissal,
    CategoryBudget,
    CustomCategory,
    ExpectedPeriodicEvent,
    Transaction,
    User,
)

router = APIRouter(prefix='/api/budgets', tags=['Budgets'])

CATEGORIES = [
    'Food/Dining',
    'Tea/Snacks',
    'Housing/Rent',
    'Transport',
    'Entertainment',
    'Utilities',
    'Healthcare',
    'Shopping',
    'Education',
    'Other',
]


def _month_bounds(year: int, month: int):
    start = datetime(year, month, 1)
    if month == 12:
        end = datetime(year + 1, 1, 1)
    else:
        end = datetime(year, month + 1, 1)
    return start, end


def _prev_month(month: int, year: int):
    if month == 1:
        return 12, year - 1
    return month - 1, year


def _sql_spent_by_category(db: Session, user_id: int, month: int, year: int) -> dict:
    start_dt, end_dt = _month_bounds(year, month)
    rows = db.query(
        Transaction.category,
        Transaction.note,
        Transaction.amount,
    ).filter(
        Transaction.user_id == user_id,
        Transaction.type == 'expense',
        Transaction.date >= start_dt,
        Transaction.date < end_dt
    ).all()
    totals: dict = {}
    for r in rows:
        canon = normalize_category(r.category, r.note)
        totals[canon] = totals.get(canon, 0.0) + float(r.amount or 0.0)
    return totals


def _merge_canonical_budgets(budgets: List[CategoryBudget]) -> dict:
    """
    Resolve legacy alias CategoryBudget rows into a single canonical entry per category.
    Never sums duplicate/alias rows — prefers the exact canonical category row (and newest id on ties).
    """
    def _sort_key(b: CategoryBudget):
        canon = normalize_category(b.category)
        is_exact_canon = 1 if (b.category or '').strip() == canon else 0
        return (is_exact_canon, int(b.id or 0))

    merged: dict = {}
    for b in sorted(budgets, key=_sort_key):
        canon = normalize_category(b.category)
        merged[canon] = {
            "id": b.id,
            "monthly_limit": float(b.monthly_limit or 0.0),
            "rollover_enabled": bool(getattr(b, "rollover_enabled", False)),
            "rollover_amount": float(getattr(b, "rollover_amount", 0.0) or 0.0),
        }
    return merged


def _find_canonical_budget_rows(
    db: Session,
    user_id: int,
    month: int,
    year: int,
    canon_cat: str,
) -> List[CategoryBudget]:
    """Return all budget rows for (user, month, year) whose normalized category equals canon_cat."""
    rows = db.query(CategoryBudget).filter(
        CategoryBudget.user_id == user_id,
        CategoryBudget.month == month,
        CategoryBudget.year == year,
    ).order_by(CategoryBudget.id.asc()).all()
    return [r for r in rows if normalize_category(r.category) == canon_cat]


def _pick_primary_budget_row(rows: List[CategoryBudget], canon_cat: str) -> CategoryBudget:
    """Prefer an exact canonical row (newest id on ties), else the newest legacy alias row."""
    exact = [r for r in rows if (r.category or '').strip() == canon_cat]
    pool = exact if exact else rows
    return max(pool, key=lambda r: int(r.id or 0))


def _replace_canonical_budget(
    db: Session,
    user_id: int,
    budget_in: CategoryBudgetCreate,
) -> CategoryBudget:
    """
    Upsert a single canonical CategoryBudget row for (user, year, month), replacing its limit
    and deleting any duplicate or legacy alias rows that map to the same canonical category.
    """
    canon_cat = normalize_category(budget_in.category)
    matching = _find_canonical_budget_rows(db, user_id, budget_in.month, budget_in.year, canon_cat)

    rollover_amt = 0.0
    if budget_in.rollover_enabled:
        pm, py = _prev_month(budget_in.month, budget_in.year)
        prev_rows = db.query(CategoryBudget).filter(
            CategoryBudget.user_id == user_id,
            CategoryBudget.month == pm,
            CategoryBudget.year == py,
        ).all()
        prev_merged = _merge_canonical_budgets(prev_rows)
        if canon_cat in prev_merged:
            prev_spent = _sql_spent_by_category(db, user_id, pm, py).get(canon_cat, 0.0)
            rollover_amt = round(max(prev_merged[canon_cat]["monthly_limit"] - prev_spent, 0.0), 2)

    if matching:
        budget = _pick_primary_budget_row(matching, canon_cat)
        budget.category = canon_cat
        budget.monthly_limit = budget_in.monthly_limit
        budget.rollover_enabled = budget_in.rollover_enabled
        budget.rollover_amount = rollover_amt if budget_in.rollover_enabled else 0.0
        for dup in matching:
            if dup is not budget:
                db.delete(dup)
    else:
        budget = CategoryBudget(
            user_id=user_id,
            category=canon_cat,
            monthly_limit=budget_in.monthly_limit,
            month=budget_in.month,
            year=budget_in.year,
            rollover_enabled=budget_in.rollover_enabled,
            rollover_amount=rollover_amt,
        )
        db.add(budget)

    db.commit()
    db.refresh(budget)
    return budget


@router.get('/status', response_model=List[BudgetStatusItem])
def get_budget_status(
    month: int,
    year: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Dynamic Budgets with SQL-level aggregation & Auto-Rollover:
    Derives consumption from SQL SUM + GROUP BY over Transactions, includes user CustomCategories,
    and carries forward previous month's unused budget when rollover_enabled=True.
    """
    budgets = db.query(CategoryBudget).filter(
        CategoryBudget.user_id == current_user.id,
        CategoryBudget.month == month,
        CategoryBudget.year == year
    ).all()
    budget_obj_map = _merge_canonical_budgets(budgets)

    # Canonical-aggregated current month spend (merges aliases & Education note overrides)
    spent_map = _sql_spent_by_category(db, current_user.id, month, year)

    # Load previous month budgets + spend only if any rollover is enabled
    has_rollover = any(info["rollover_enabled"] for info in budget_obj_map.values())
    prev_budget_map = {}
    prev_spent_map = {}
    if has_rollover:
        pm, py = _prev_month(month, year)
        prev_budgets = db.query(CategoryBudget).filter(
            CategoryBudget.user_id == current_user.id,
            CategoryBudget.month == pm,
            CategoryBudget.year == py
        ).all()
        prev_merged = _merge_canonical_budgets(prev_budgets)
        prev_budget_map = {k: v["monthly_limit"] for k, v in prev_merged.items()}
        prev_spent_map = _sql_spent_by_category(db, current_user.id, pm, py)

    # Merge built-in canonical categories + normalized custom/budgeted/spent categories (no orphan aliases)
    custom_cats = db.query(CustomCategory).filter(CustomCategory.user_id == current_user.id).all()
    all_categories = list(CATEGORIES)
    for cc in custom_cats:
        canon = normalize_category(cc.name)
        if canon and canon not in all_categories:
            all_categories.append(canon)
    for cat in list(budget_obj_map.keys()) + list(spent_map.keys()):
        canon = normalize_category(cat)
        if canon and canon not in all_categories:
            all_categories.append(canon)

    result = []
    for cat in all_categories:
        b = budget_obj_map.get(cat)
        limit = round(b["monthly_limit"], 2) if b else 0.0
        rollover_enabled = bool(b["rollover_enabled"]) if b else False

        rollover_amount = round(b["rollover_amount"], 2) if b else 0.0
        if rollover_enabled and rollover_amount == 0.0 and cat in prev_budget_map:
            unused_prev = max(prev_budget_map[cat] - prev_spent_map.get(cat, 0.0), 0.0)
            rollover_amount = round(unused_prev, 2)

        effective_limit = round(limit + (rollover_amount if rollover_enabled else 0.0), 2)
        spent = round(spent_map.get(cat, 0.0), 2)
        remaining = round(max(effective_limit - spent, 0.0), 2) if effective_limit > 0 else 0.0
        pct = round((spent / effective_limit) * 100, 1) if effective_limit > 0 else 0.0

        stat = 'safe'
        if effective_limit > 0 and pct >= 100:
            stat = 'over'
        elif effective_limit > 0 and pct >= 80:
            stat = 'warning'

        result.append(BudgetStatusItem(
            category=cat,
            monthly_limit=limit,
            rollover_enabled=rollover_enabled,
            rollover_amount=rollover_amount if rollover_enabled else 0.0,
            effective_limit=effective_limit,
            spent=spent,
            remaining=remaining,
            percentage=pct,
            status=stat
        ))
    return result


@router.post('/rollover')
def rollover_previous_month_budgets(
    month: int = Query(..., ge=1, le=12),
    year: int = Query(..., ge=2020, le=2100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Copy previous month's budgets into target month/year, carrying forward unused balances for rollover budgets."""
    pm, py = _prev_month(month, year)
    prev_budgets = db.query(CategoryBudget).filter(
        CategoryBudget.user_id == current_user.id,
        CategoryBudget.month == pm,
        CategoryBudget.year == py
    ).all()
    if not prev_budgets:
        return {"message": "No previous month budgets to roll over", "rolled_over_count": 0}

    prev_merged = _merge_canonical_budgets(prev_budgets)
    prev_spent_map = _sql_spent_by_category(db, current_user.id, pm, py)
    created_count = 0

    for canon_cat, info in prev_merged.items():
        matching = _find_canonical_budget_rows(db, current_user.id, month, year, canon_cat)
        unused = max(info["monthly_limit"] - prev_spent_map.get(canon_cat, 0.0), 0.0)
        carry = round(unused, 2) if info["rollover_enabled"] else 0.0
        if not matching:
            db.add(CategoryBudget(
                user_id=current_user.id,
                category=canon_cat,
                monthly_limit=info["monthly_limit"],
                month=month,
                year=year,
                rollover_enabled=info["rollover_enabled"],
                rollover_amount=carry,
            ))
            created_count += 1
        elif info["rollover_enabled"]:
            existing = _pick_primary_budget_row(matching, canon_cat)
            existing.category = canon_cat
            existing.rollover_enabled = True
            existing.rollover_amount = carry
            for dup in matching:
                if dup is not existing:
                    db.delete(dup)
            created_count += 1

    db.commit()
    return {
        "message": f"Rolled over {created_count} budget(s) from {py}-{pm:02d} to {year}-{month:02d}",
        "rolled_over_count": created_count
    }


@router.post('/', response_model=CategoryBudgetOut)
def upsert_budget(
    budget_in: CategoryBudgetCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    return _replace_canonical_budget(db, current_user.id, budget_in)


@router.put('/', response_model=CategoryBudgetOut)
def replace_budget(
    budget_in: CategoryBudgetCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    return _replace_canonical_budget(db, current_user.id, budget_in)


@router.patch('/', response_model=CategoryBudgetOut)
def patch_budget(
    budget_in: CategoryBudgetCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    return _replace_canonical_budget(db, current_user.id, budget_in)


@router.get('/', response_model=List[CategoryBudgetOut])
def list_budgets(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return db.query(CategoryBudget).filter(CategoryBudget.user_id == current_user.id).all()


@router.get('/adaptive-plan')
def get_adaptive_budget_plan(
    month: Optional[int] = Query(default=None, ge=1, le=12),
    year: Optional[int] = Query(default=None, ge=2020, le=2100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Pure-Python Adaptive Next-Month Budget Draft + 3-scale 50/30/20 benchmark + periodic warnings.
    Reads legacy rows non-destructively (never mutates category_budgets or transactions).
    """
    today = date.today()
    t_year = year or (today.year + (1 if today.month == 12 else 0))
    t_month = month or (1 if today.month == 12 else today.month + 1)

    txs = db.query(Transaction).filter(Transaction.user_id == current_user.id).all()
    existing = db.query(CategoryBudget).filter(
        CategoryBudget.user_id == current_user.id,
        CategoryBudget.month == t_month,
        CategoryBudget.year == t_year,
    ).all()
    existing_map = {b.category: b.monthly_limit for b in existing}
    manual_events = db.query(ExpectedPeriodicEvent).filter(
        ExpectedPeriodicEvent.user_id == current_user.id,
        ExpectedPeriodicEvent.is_active == True,
    ).all()
    dismissed = db.query(AdaptiveBudgetDismissal).filter(
        AdaptiveBudgetDismissal.user_id == current_user.id,
        AdaptiveBudgetDismissal.month == t_month,
        AdaptiveBudgetDismissal.year == t_year,
    ).first() is not None
    needs_review_count = db.query(func.count(Transaction.id)).filter(
        Transaction.user_id == current_user.id,
        Transaction.review_status == "needs_review",
    ).scalar() or 0

    plan = compute_adaptive_budget_plan(
        transactions=txs,
        monthly_base_income_hint=getattr(current_user, "monthly_base_income_hint", None),
        target_month=t_month,
        target_year=t_year,
        existing_user_budgets=existing_map,
        manual_events=manual_events,
        ref_date=today,
    )
    plan["dismissed"] = dismissed
    plan["monthly_base_income_hint"] = getattr(current_user, "monthly_base_income_hint", None)
    plan["needs_review_count"] = int(needs_review_count)
    return plan


@router.post('/adaptive-plan/apply')
def apply_adaptive_budget_plan(
    payload: AdaptiveBudgetApplyRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Apply adaptive draft amounts into category_budgets ONLY on explicit user click."""
    txs = db.query(Transaction).filter(Transaction.user_id == current_user.id).all()
    existing_rows = db.query(CategoryBudget).filter(
        CategoryBudget.user_id == current_user.id,
        CategoryBudget.month == payload.month,
        CategoryBudget.year == payload.year,
    ).all()
    existing_map = {b.category: b for b in existing_rows}
    manual_events = db.query(ExpectedPeriodicEvent).filter(
        ExpectedPeriodicEvent.user_id == current_user.id,
        ExpectedPeriodicEvent.is_active == True,
    ).all()

    plan = compute_adaptive_budget_plan(
        transactions=txs,
        monthly_base_income_hint=getattr(current_user, "monthly_base_income_hint", None),
        target_month=payload.month,
        target_year=payload.year,
        existing_user_budgets={k: v.monthly_limit for k, v in existing_map.items()},
        manual_events=manual_events,
    )

    selected_set = (
        {normalize_category(c) for c in payload.selected_categories}
        if payload.selected_categories
        else None
    )
    # Group existing rows by canonical category so legacy alias duplicates are cleaned up on overwrite
    existing_canon_groups: dict = {}
    for b in existing_rows:
        existing_canon_groups.setdefault(normalize_category(b.category), []).append(b)

    # Merge any duplicate canonical draft sectors before applying
    merged_draft: dict = {}
    for item in plan["adaptive_draft"]:
        canon = normalize_category(item["category"])
        rec = float(item["recommended_amount"] or 0.0)
        if rec <= 0:
            continue
        merged_draft[canon] = round(merged_draft.get(canon, 0.0) + rec, 2)

    applied_count = 0
    skipped_locked: List[str] = []

    for cat, rec in merged_draft.items():
        if selected_set is not None and cat not in selected_set:
            continue
        group = existing_canon_groups.get(cat, [])
        if group and not payload.overwrite_existing:
            skipped_locked.append(cat)
            continue
        if group:
            existing = _pick_primary_budget_row(group, cat)
            existing.category = cat
            existing.monthly_limit = rec
            for dup in group:
                if dup is not existing:
                    db.delete(dup)
        else:
            db.add(CategoryBudget(
                user_id=current_user.id,
                category=cat,
                monthly_limit=rec,
                month=payload.month,
                year=payload.year,
                rollover_enabled=False,
                rollover_amount=0.0,
            ))
        applied_count += 1

    db.commit()
    return {
        "applied_count": applied_count,
        "skipped_locked": skipped_locked,
        "message": f"Applied {applied_count} adaptive budget sector(s)"
        + (f" ({len(skipped_locked)} user-set sector(s) kept intact)." if skipped_locked else "."),
    }


@router.post('/adaptive-plan/dismiss')
def dismiss_adaptive_budget_plan(
    payload: AdaptiveBudgetDismissRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    existing = db.query(AdaptiveBudgetDismissal).filter(
        AdaptiveBudgetDismissal.user_id == current_user.id,
        AdaptiveBudgetDismissal.month == payload.month,
        AdaptiveBudgetDismissal.year == payload.year,
    ).first()
    if not existing:
        db.add(AdaptiveBudgetDismissal(
            user_id=current_user.id,
            month=payload.month,
            year=payload.year,
        ))
        db.commit()
    return {"dismissed": True, "month": payload.month, "year": payload.year}


@router.get('/expected-events', response_model=List[ExpectedPeriodicEventOut])
def list_expected_events(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return (
        db.query(ExpectedPeriodicEvent)
        .filter(ExpectedPeriodicEvent.user_id == current_user.id)
        .order_by(ExpectedPeriodicEvent.created_at.desc())
        .all()
    )


@router.post('/expected-events', response_model=ExpectedPeriodicEventOut, status_code=201)
def create_expected_event(
    payload: ExpectedPeriodicEventCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    valid_months = sorted({
        int(tok.strip())
        for tok in payload.due_months.split(",")
        if tok.strip().isdigit() and 1 <= int(tok.strip()) <= 12
    })
    if not valid_months:
        raise HTTPException(status_code=422, detail="Provide at least one valid month number (1–12), e.g. '1,5,9'.")
    ev = ExpectedPeriodicEvent(
        user_id=current_user.id,
        title=payload.title.strip(),
        keyword=(payload.keyword or "").strip() or None,
        category=normalize_category(payload.category or "Education"),
        expected_amount_min=float(payload.expected_amount_min),
        expected_amount_max=max(float(payload.expected_amount_max), float(payload.expected_amount_min)),
        due_months=",".join(str(m) for m in valid_months),
        is_active=True,
    )
    db.add(ev)
    db.commit()
    db.refresh(ev)
    return ev


@router.delete('/expected-events/{event_id}', status_code=204)
def delete_expected_event(
    event_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ev = db.query(ExpectedPeriodicEvent).filter(
        ExpectedPeriodicEvent.id == event_id,
        ExpectedPeriodicEvent.user_id == current_user.id,
    ).first()
    if not ev:
        raise HTTPException(status_code=404, detail="Expected event not found")
    db.delete(ev)
    db.commit()


@router.delete('/by-category', status_code=204)
def delete_budget_by_category(
    category: str = Query(..., min_length=1),
    month: int = Query(..., ge=1, le=12),
    year: int = Query(..., ge=2020, le=2100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete all budget rows (including legacy aliases) matching the canonical category for (month, year)."""
    canon_cat = normalize_category(category)
    matching = _find_canonical_budget_rows(db, current_user.id, month, year, canon_cat)
    if not matching:
        raise HTTPException(status_code=404, detail='Budget not found')
    for row in matching:
        db.delete(row)
    db.commit()


@router.delete('/{budget_id}', status_code=204)
def delete_budget(budget_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    budget = db.query(CategoryBudget).filter(CategoryBudget.id == budget_id, CategoryBudget.user_id == current_user.id).first()
    if not budget:
        raise HTTPException(status_code=404, detail='Budget not found')
    canon_cat = normalize_category(budget.category)
    matching = _find_canonical_budget_rows(db, current_user.id, budget.month, budget.year, canon_cat)
    for row in matching:
        db.delete(row)
    db.commit()
