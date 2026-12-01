from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from sqlalchemy import func
from typing import List
from database import get_db
from schemas import CategoryBudgetCreate, CategoryBudgetOut, BudgetStatusItem
from auth import get_current_user
from models import User, CategoryBudget, Transaction, CustomCategory

router = APIRouter(prefix='/api/budgets', tags=['Budgets'])

CATEGORIES = [
    'Food/Dining',
    'Housing/Rent',
    'Transport',
    'Entertainment',
    'Utilities',
    'Healthcare',
    'Shopping',
    'Other'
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
        func.coalesce(func.sum(Transaction.amount), 0.0).label("spent")
    ).filter(
        Transaction.user_id == user_id,
        Transaction.type == 'expense',
        Transaction.date >= start_dt,
        Transaction.date < end_dt
    ).group_by(Transaction.category).all()
    return {r.category: float(r.spent or 0.0) for r in rows}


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
    budget_obj_map = {b.category: b for b in budgets}

    # SQL-aggregated current month spend
    spent_map = _sql_spent_by_category(db, current_user.id, month, year)

    # Load previous month budgets + spend only if any rollover is enabled
    has_rollover = any(getattr(b, "rollover_enabled", False) for b in budgets)
    prev_budget_map = {}
    prev_spent_map = {}
    if has_rollover:
        pm, py = _prev_month(month, year)
        prev_budgets = db.query(CategoryBudget).filter(
            CategoryBudget.user_id == current_user.id,
            CategoryBudget.month == pm,
            CategoryBudget.year == py
        ).all()
        prev_budget_map = {b.category: b.monthly_limit for b in prev_budgets}
        prev_spent_map = _sql_spent_by_category(db, current_user.id, pm, py)

    # Merge built-in categories + user custom categories + budgeted/spent categories
    custom_cats = db.query(CustomCategory).filter(CustomCategory.user_id == current_user.id).all()
    all_categories = list(CATEGORIES)
    for cc in custom_cats:
        if cc.name and cc.name not in all_categories:
            all_categories.append(cc.name)
    for cat in list(budget_obj_map.keys()) + list(spent_map.keys()):
        if cat and cat not in all_categories:
            all_categories.append(cat)

    result = []
    for cat in all_categories:
        b = budget_obj_map.get(cat)
        limit = b.monthly_limit if b else 0.0
        rollover_enabled = bool(getattr(b, "rollover_enabled", False)) if b else False

        rollover_amount = float(getattr(b, "rollover_amount", 0.0) or 0.0) if b else 0.0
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

    prev_spent_map = _sql_spent_by_category(db, current_user.id, pm, py)
    created_count = 0

    for pb in prev_budgets:
        existing = db.query(CategoryBudget).filter(
            CategoryBudget.user_id == current_user.id,
            CategoryBudget.category == pb.category,
            CategoryBudget.month == month,
            CategoryBudget.year == year
        ).first()
        unused = max(pb.monthly_limit - prev_spent_map.get(pb.category, 0.0), 0.0)
        carry = round(unused, 2) if getattr(pb, "rollover_enabled", False) else 0.0
        if not existing:
            db.add(CategoryBudget(
                user_id=current_user.id,
                category=pb.category,
                monthly_limit=pb.monthly_limit,
                month=month,
                year=year,
                rollover_enabled=bool(getattr(pb, "rollover_enabled", False)),
                rollover_amount=carry,
            ))
            created_count += 1
        elif getattr(pb, "rollover_enabled", False):
            existing.rollover_enabled = True
            existing.rollover_amount = carry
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
    budget = db.query(CategoryBudget).filter(
        CategoryBudget.user_id == current_user.id,
        CategoryBudget.category == budget_in.category,
        CategoryBudget.month == budget_in.month,
        CategoryBudget.year == budget_in.year
    ).first()

    rollover_amt = 0.0
    if budget_in.rollover_enabled:
        pm, py = _prev_month(budget_in.month, budget_in.year)
        prev_b = db.query(CategoryBudget).filter(
            CategoryBudget.user_id == current_user.id,
            CategoryBudget.category == budget_in.category,
            CategoryBudget.month == pm,
            CategoryBudget.year == py
        ).first()
        if prev_b:
            prev_spent = _sql_spent_by_category(db, current_user.id, pm, py).get(budget_in.category, 0.0)
            rollover_amt = round(max(prev_b.monthly_limit - prev_spent, 0.0), 2)

    if budget:
        budget.monthly_limit = budget_in.monthly_limit
        budget.rollover_enabled = budget_in.rollover_enabled
        budget.rollover_amount = rollover_amt if budget_in.rollover_enabled else 0.0
    else:
        budget = CategoryBudget(
            user_id=current_user.id,
            category=budget_in.category,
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


@router.get('/', response_model=List[CategoryBudgetOut])
def list_budgets(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return db.query(CategoryBudget).filter(CategoryBudget.user_id == current_user.id).all()


@router.delete('/{budget_id}', status_code=204)
def delete_budget(budget_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    budget = db.query(CategoryBudget).filter(CategoryBudget.id == budget_id, CategoryBudget.user_id == current_user.id).first()
    if not budget:
        raise HTTPException(status_code=404, detail='Budget not found')
    db.delete(budget)
    db.commit()
