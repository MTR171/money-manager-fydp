import calendar
import hmac
import json
import logging
import os
import re
import secrets
from datetime import date, datetime, timedelta
from typing import Dict, Any, List, Optional

import joblib
from fastapi import APIRouter, Depends, Query, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, case
from sqlalchemy.orm import Session

from auth import get_current_user
from database import get_db
from ml.auto_categorizer import (
    detect_mfs_provider,
    is_non_transaction_sms,
    parse_sms_or_receipt,
    predict_category,
)
from ml.adaptive_budget import classify_transaction, detect_periodic_warnings
from models import User, Transaction, Budget, CategoryBudget, Wallet, LoanEntry, Goal, Bill, ExpectedPeriodicEvent
from schemas import (
    RuleBasedAnalysis, RecommendationAlert, MLPredictRequest, MLPredictResponse,
    CashflowMonth, BudgetBenchmark, BudgetBenchmarkCategory
)

router = APIRouter(prefix='/api/analytics', tags=['Analytics'])

# ─── ML Model Loading ───────────────────────────────────────────────────────────

_ML_MODEL_CACHE = None
_ML_MODEL_LOADED = False


def load_ml_model():
    """Load ML model once and cache. Returns None gracefully if not found."""
    global _ML_MODEL_CACHE, _ML_MODEL_LOADED
    if _ML_MODEL_LOADED:
        return _ML_MODEL_CACHE
    model_path = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        'ml', 'overspending_model.pkl'
    )
    try:
        if os.path.exists(model_path):
            _ML_MODEL_CACHE = joblib.load(model_path)
            print(f"[ML] Model loaded from {model_path}")
        else:
            print(f"[ML] Model not found at {model_path}. Using rule-based fallback.")
    except Exception as e:
        print(f"[ML] Failed to load model: {e}. Using rule-based fallback.")
    _ML_MODEL_LOADED = True
    return _ML_MODEL_CACHE


# ─── Helpers ────────────────────────────────────────────────────────────────────

def _month_bounds(year: int, month: int):
    start_dt = datetime(year, month, 1)
    if month == 12:
        end_dt = datetime(year + 1, 1, 1)
    else:
        end_dt = datetime(year, month + 1, 1)
    return start_dt, end_dt


def _sql_period_totals(db: Session, user_id: int, start_dt: datetime, end_dt: datetime):
    row = db.query(
        func.coalesce(func.sum(case((Transaction.type == 'income', Transaction.amount), else_=0.0)), 0.0).label("income"),
        func.coalesce(func.sum(case((Transaction.type == 'expense', Transaction.amount), else_=0.0)), 0.0).label("expense"),
    ).filter(
        Transaction.user_id == user_id,
        Transaction.date >= start_dt,
        Transaction.date < end_dt,
    ).first()
    return float(row.income or 0.0), float(row.expense or 0.0)


def _sql_category_spend(db: Session, user_id: int, start_dt: datetime, end_dt: datetime) -> Dict[str, float]:
    rows = db.query(
        Transaction.category,
        func.coalesce(func.sum(Transaction.amount), 0.0).label("total"),
    ).filter(
        Transaction.user_id == user_id,
        Transaction.type == 'expense',
        Transaction.date >= start_dt,
        Transaction.date < end_dt,
    ).group_by(Transaction.category).all()
    return {r.category: float(r.total or 0.0) for r in rows}


# ─── Rule-Based Fallback ────────────────────────────────────────────────────────

def rule_based_predict(features: dict) -> dict:
    """Rule-based risk classification when ML model is unavailable."""
    sv = features.get('spending_velocity', 0)
    sr = features.get('savings_ratio', 0)
    dl = features.get('days_left', 15)
    tcr = features.get('top_category_ratio', 0)

    key_drivers = []

    if sv > 0.9:
        key_drivers.append("Critical spending velocity")
    if sr < 0.05:
        key_drivers.append("Near-zero savings ratio")
    if sv > 0.7 and dl < 10:
        key_drivers.append("High spending with few days left in month")
    if tcr > 0.6:
        key_drivers.append("Single category dominates spending")

    if sv > 0.9 or sr < 0.05 or (sv > 0.7 and dl < 10):
        return {
            "risk_level": "High",
            "confidence_score": 0.85,
            "key_drivers": key_drivers or ["Multiple high-risk financial signals detected"]
        }
    elif sv > 0.6 or sr < 0.20 or (tcr > 0.6 and sv > 0.5):
        return {
            "risk_level": "Medium",
            "confidence_score": 0.72,
            "key_drivers": key_drivers or ["Moderate spending relative to income"]
        }
    else:
        return {
            "risk_level": "Low",
            "confidence_score": 0.88,
            "key_drivers": ["Healthy spending velocity", "Adequate savings ratio"]
        }


# ─── Routes ────────────────────────────────────────────────────────────────────

@router.get('/recommendations', response_model=RuleBasedAnalysis)
def get_recommendations(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """
    Returns spending alerts and recommendations evaluated against the user's
    OWN custom CategoryBudget limits using SQL-level aggregation.
    """
    today = date.today()
    start_dt, end_dt = _month_bounds(today.year, today.month)

    total_income_trans, total_expense = _sql_period_totals(db, current_user.id, start_dt, end_dt)
    cat_amounts = _sql_category_spend(db, current_user.id, start_dt, end_dt)

    income = (
        total_income_trans if total_income_trans > 0
        else (current_user.monthly_income if current_user.monthly_income > 0 else 0.0)
    )

    custom_budgets = db.query(CategoryBudget).filter(
        CategoryBudget.user_id == current_user.id,
        CategoryBudget.month == today.month,
        CategoryBudget.year == today.year,
    ).all()
    custom_limit_map: Dict[str, float] = {
        cb.category: cb.monthly_limit + (cb.rollover_amount if getattr(cb, "rollover_enabled", False) else 0.0)
        for cb in custom_budgets
    }

    days_elapsed = max(today.day, 1)
    projected_monthly_spend = (total_expense / days_elapsed) * 30
    actual_savings = income - total_expense

    budget_metrics: Dict[str, Any] = {
        "income_ref": round(income, 2),
        "total_expense": round(total_expense, 2),
        "actual_savings": round(actual_savings, 2),
        "projected_monthly_spend": round(projected_monthly_spend, 2),
        "custom_budgets_set": len(custom_limit_map),
    }

    alerts: List[RecommendationAlert] = []
    recommendations: List[str] = []

    if custom_limit_map:
        for cat, limit in custom_limit_map.items():
            spent = cat_amounts.get(cat, 0)
            pct = (spent / limit * 100) if limit > 0 else 0
            if pct >= 100:
                alerts.append(RecommendationAlert(
                    type="danger",
                    title=f"{cat} Budget Exceeded",
                    message=f"You've spent {spent:.0f} on {cat} vs your custom limit of {limit:.0f} ({pct:.0f}% used). Reduce {cat} spending to stay on track."
                ))
            elif pct >= 80:
                alerts.append(RecommendationAlert(
                    type="warning",
                    title=f"{cat} Near Budget Limit",
                    message=f"You've used {pct:.0f}% of your {cat} budget ({spent:.0f} / {limit:.0f}). Only {limit - spent:.0f} remaining."
                ))
    else:
        recommendations.append(
            "💡 No custom category budgets are set yet. Visit the Budgets page to set your own monthly spending limits per category."
        )

    if projected_monthly_spend > income and income > 0:
        overshoot = projected_monthly_spend - income
        alerts.append(RecommendationAlert(
            type="danger",
            title="Overspending Velocity Alert",
            message=f"At your current daily rate, you'll overspend by {overshoot:.0f} this month. Try to cut back immediately."
        ))

    if income > 0 and actual_savings < 0:
        alerts.append(RecommendationAlert(
            type="danger",
            title="Negative Savings — Deficit Month",
            message=f"You're spending {abs(actual_savings):.0f} more than you earn this month. Review your largest expense categories."
        ))
    elif income > 0 and (actual_savings / income) < 0.10:
        alerts.append(RecommendationAlert(
            type="warning",
            title="Low Savings Rate",
            message=f"Your savings rate is only {(actual_savings/income*100):.1f}% this month. Consider reducing discretionary spending."
        ))

    if income > 0 and actual_savings >= income * 0.20:
        recommendations.append(f"✅ Excellent! You're saving {(actual_savings/income*100):.1f}% of your income this month. Consider investing the surplus.")
    if not alerts:
        recommendations.append("✅ All your custom budgets are healthy this month. Great financial discipline!")

    recommendations.append("💡 Check the 50/30/20 Advisor tab in Budgets to compare your spending against the global benchmark.")
    recommendations.append("💡 Automate bill payments to avoid late fees and reduce financial stress.")

    if current_user.target_savings_goal > 0:
        progress_pct = min((actual_savings / current_user.target_savings_goal) * 100, 100)
        recommendations.append(
            f"🎯 Savings goal progress: {actual_savings:.0f} / {current_user.target_savings_goal:.0f} ({progress_pct:.0f}%)"
        )

    return RuleBasedAnalysis(
        budget_metrics=budget_metrics,
        alerts=alerts,
        recommendations=recommendations
    )


# ── 50/30/20 Financial Health Benchmark (optional advisor) ────────────────────

NEEDS_CATEGORIES = ['Housing/Rent', 'Transport', 'Utilities', 'Healthcare']
WANTS_CATEGORIES = ['Food/Dining', 'Entertainment', 'Shopping']
CATEGORY_50_30_20_PCT = {
    'Food/Dining':    0.15,
    'Housing/Rent':   0.30,
    'Transport':      0.10,
    'Entertainment':  0.05,
    'Utilities':      0.10,
    'Healthcare':     0.05,
    'Shopping':       0.10,
    'Other':          0.15,
}


@router.get('/budget-benchmark', response_model=BudgetBenchmark)
def get_budget_benchmark(
    month: int = Query(default=None, ge=1, le=12),
    year: int = Query(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """50/30/20 Financial Health Benchmark — computed via SQL aggregation."""
    today = date.today()
    m = month or today.month
    y = year or today.year
    start_dt, end_dt = _month_bounds(y, m)

    total_income_trans, total_expense = _sql_period_totals(db, current_user.id, start_dt, end_dt)
    cat_amounts = _sql_category_spend(db, current_user.id, start_dt, end_dt)

    income = (
        total_income_trans if total_income_trans > 0
        else (current_user.monthly_income if current_user.monthly_income > 0 else 0.0)
    )

    needs_spent = sum(cat_amounts.get(c, 0) for c in NEEDS_CATEGORIES)
    wants_spent = sum(cat_amounts.get(c, 0) for c in WANTS_CATEGORIES)
    actual_savings = income - total_expense

    needs_target = income * 0.50
    wants_target = income * 0.30
    savings_target = income * 0.20

    days_elapsed = max(today.day if (y == today.year and m == today.month) else calendar.monthrange(y, m)[1], 1)
    projected = (total_expense / days_elapsed) * 30

    breakdown = []
    for cat, pct in CATEGORY_50_30_20_PCT.items():
        spent = cat_amounts.get(cat, 0)
        limit = income * pct
        pct_used = (spent / limit * 100) if limit > 0 else 0
        breakdown.append(BudgetBenchmarkCategory(
            category=cat,
            spent=round(spent, 2),
            benchmark_limit=round(limit, 2),
            percentage_of_benchmark=round(pct_used, 1),
            status='over' if pct_used >= 100 else ('warning' if pct_used >= 80 else 'safe'),
        ))

    over_count = sum(1 for b in breakdown if b.status == 'over')
    summary = "On Track" if over_count == 0 and actual_savings >= savings_target else \
              "Needs Attention" if over_count <= 2 else "High Risk"

    return BudgetBenchmark(
        income_ref=round(income, 2),
        needs_spent=round(needs_spent, 2),
        needs_target=round(needs_target, 2),
        needs_pct=round((needs_spent / needs_target * 100) if needs_target > 0 else 0, 1),
        wants_spent=round(wants_spent, 2),
        wants_target=round(wants_target, 2),
        wants_pct=round((wants_spent / wants_target * 100) if wants_target > 0 else 0, 1),
        actual_savings=round(actual_savings, 2),
        savings_target=round(savings_target, 2),
        savings_pct=round((actual_savings / income * 100) if income > 0 else 0, 1),
        projected_monthly_spend=round(projected, 2),
        category_breakdown=breakdown,
        summary=summary,
    )


@router.post('/predict-risk', response_model=MLPredictResponse)
def predict_risk(
    request: MLPredictRequest,
    current_user: User = Depends(get_current_user)
):
    """Predict overspending risk using ML model (with rule-based fallback)."""
    model_data = load_ml_model()

    if model_data:
        try:
            import pandas as pd
            model = model_data['model']
            feature_names = model_data.get('feature_names', [
                'daily_avg_spend', 'spending_velocity', 'savings_ratio',
                'days_left', 'top_category_ratio'
            ])
            df = pd.DataFrame([{
                'daily_avg_spend': request.daily_avg_spend,
                'spending_velocity': request.spending_velocity,
                'savings_ratio': request.savings_ratio,
                'days_left': request.days_left,
                'top_category_ratio': request.top_category_ratio
            }])[feature_names]

            pred = model.predict(df)[0]
            proba = model.predict_proba(df)[0]
            classes = list(model.classes_)
            confidence = float(proba[classes.index(pred)])

            importances = model.feature_importances_
            feat_imp = sorted(zip(feature_names, importances), key=lambda x: -x[1])
            raw_map = request.model_dump()
            key_drivers = []
            for name, _ in feat_imp[:3]:
                val = raw_map[name]
                label = name.replace('_', ' ').title()
                if name == 'savings_ratio' and abs(val) < 0.05:
                    key_drivers.append(f"{label}: {val:.4f}")
                else:
                    key_drivers.append(f"{label}: {val:.3f}")

            return MLPredictResponse(
                risk_level=pred,
                confidence_score=round(confidence, 3),
                key_drivers=key_drivers
            )
        except Exception as e:
            print(f"[ML] Inference failed: {e}. Falling back to rule-based.")

    res = rule_based_predict(request.model_dump())
    return MLPredictResponse(**res)


@router.get('/dashboard-summary')
def get_dashboard_summary(
    month: Optional[int] = Query(default=None, ge=1, le=12),
    year: Optional[int] = Query(default=None, ge=2020, le=2100),
    scope: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
) -> Dict[str, Any]:
    """
    Dashboard summary using SQL-level aggregation.
    Supports optional month/year filter or scope='all' for all-time overview.
    """
    today = date.today()
    is_all_time = (scope == 'all')
    target_month = month or today.month
    target_year = year or today.year
    is_filtered = (not is_all_time) and (month is not None or year is not None)
    start_dt, end_dt = _month_bounds(target_year, target_month)

    # All-time net balance via SQL SUM
    all_row = db.query(
        func.coalesce(func.sum(case((Transaction.type == 'income', Transaction.amount), else_=0.0)), 0.0).label("income"),
        func.coalesce(func.sum(case((Transaction.type == 'expense', Transaction.amount), else_=0.0)), 0.0).label("expense"),
    ).filter(Transaction.user_id == current_user.id).first()
    all_income = float(all_row.income or 0.0) if all_row else 0.0
    all_expense = float(all_row.expense or 0.0) if all_row else 0.0
    all_time_net_balance = all_income - all_expense

    latest_tx_row = db.query(Transaction.date).filter(
        Transaction.user_id == current_user.id
    ).order_by(Transaction.date.desc()).first()
    latest_active_month = (
        {"month": latest_tx_row[0].month, "year": latest_tx_row[0].year}
        if latest_tx_row and latest_tx_row[0]
        else None
    )

    if is_all_time:
        total_income = all_income
        total_expense = all_expense
        period_net = all_time_net_balance
        net_balance = all_time_net_balance
        cat_amounts = _sql_category_spend(db, current_user.id, datetime(2000, 1, 1), datetime(2100, 1, 1))
        days_elapsed = 30
        days_left = 1
        anchor_date = latest_tx_row[0].date() if latest_tx_row and latest_tx_row[0] else today
    else:
        total_income, total_expense = _sql_period_totals(db, current_user.id, start_dt, end_dt)
        period_net = total_income - total_expense
        net_balance = period_net if is_filtered else all_time_net_balance
        cat_amounts = _sql_category_spend(db, current_user.id, start_dt, end_dt)
        days_in_target = calendar.monthrange(target_year, target_month)[1]
        if target_year == today.year and target_month == today.month:
            days_elapsed = max(today.day, 1)
            days_left = max(days_in_target - today.day, 1)
        else:
            days_elapsed = days_in_target
            days_left = 1

    savings_rate = ((total_income - total_expense) / total_income * 100.0) if total_income > 0 else 0.0

    # Prefer ACTUAL recorded period income over stale profile monthly_income so
    # Savings Ratio & Spending Velocity never collapse to sentinel -1.000 / 2.000.
    eff_income_ref = (
        total_income if total_income > 0
        else (current_user.monthly_income if current_user.monthly_income > 0 else 0.0)
    )
    income_ref = eff_income_ref

    # Previous month presence check & unassigned-wallet read-only count
    prev_y, prev_m = (target_year - 1, 12) if target_month == 1 else (target_year, target_month - 1)
    p_start_dt, p_end_dt = _month_bounds(prev_y, prev_m)
    prev_tx_count = db.query(func.count(Transaction.id)).filter(
        Transaction.user_id == current_user.id,
        Transaction.date >= p_start_dt,
        Transaction.date < p_end_dt,
    ).scalar() or 0
    unassigned_wallet_count = db.query(func.count(Transaction.id)).filter(
        Transaction.user_id == current_user.id,
        Transaction.wallet_id.is_(None),
    ).scalar() or 0
    needs_review_count = db.query(func.count(Transaction.id)).filter(
        Transaction.user_id == current_user.id,
        Transaction.review_status == "needs_review",
    ).scalar() or 0
    all_txs_for_warnings = db.query(Transaction).filter(Transaction.user_id == current_user.id).all()
    manual_events = db.query(ExpectedPeriodicEvent).filter(
        ExpectedPeriodicEvent.user_id == current_user.id,
        ExpectedPeriodicEvent.is_active == True,
    ).all()
    periodic_warnings = detect_periodic_warnings(
        all_txs_for_warnings,
        manual_events=manual_events,
        ref_date=today,
        lookahead_days=21,
    )

    top_cat_amt = max(cat_amounts.values()) if cat_amounts else 0
    top_category_ratio = (top_cat_amt / total_expense) if total_expense > 0 else 0

    category_breakdown = [
        {
            "category": cat,
            "amount": round(amt, 2),
            "percentage": round((amt / total_expense * 100.0) if total_expense > 0 else 0.0, 1)
        }
        for cat, amt in sorted(cat_amounts.items(), key=lambda x: -x[1])
    ]

    if total_income == 0 and total_expense == 0:
        risk_response = MLPredictResponse(
            risk_level="Low",
            confidence_score=1.0,
            key_drivers=[
                "No transactions in selected period",
            ],
        )
    elif eff_income_ref <= 0:
        risk_response = MLPredictResponse(
            risk_level="Medium",
            confidence_score=0.65,
            key_drivers=[
                "No income recorded in period",
                f"Top Category Ratio: {top_category_ratio:.3f}",
            ],
        )
    else:
        daily_avg = total_expense / max(days_elapsed, 1)
        raw_velocity = (daily_avg * 30) / eff_income_ref
        raw_savings_ratio = (eff_income_ref - total_expense) / eff_income_ref
        # Feed bounded numeric values to ML model, while reporting exact deterministic metrics in drivers
        risk_features = MLPredictRequest(
            daily_avg_spend=round(daily_avg, 2),
            spending_velocity=round(max(0.0, min(raw_velocity, 5.0)), 4),
            savings_ratio=round(max(-1.0, min(raw_savings_ratio, 1.0)), 4),
            days_left=days_left,
            top_category_ratio=round(top_category_ratio, 4)
        )
        risk_response = predict_risk(risk_features, current_user)
        # Ensure displayed drivers show exact un-clamped deterministic math (no bogus -1.000 / 2.000)
        exact_drivers = [
            f"Spending Velocity: {raw_velocity:.3f}",
            f"Savings Ratio: {raw_savings_ratio:.4f}",
            f"Top Category Ratio: {top_category_ratio:.3f}",
        ]
        if prev_tx_count == 0 and not is_all_time:
            exact_drivers.append("No prior-month data")
        risk_response = MLPredictResponse(
            risk_level=risk_response.risk_level,
            confidence_score=risk_response.confidence_score,
            key_drivers=exact_drivers,
        )

    # Weekly trend: strictly aligned with displayed scope so charts always match totals
    weekly_trend = []
    if is_all_time:
        for i in range(3, -1, -1):
            week_end = anchor_date - timedelta(days=anchor_date.weekday()) + timedelta(days=6) - timedelta(weeks=i)
            week_start = week_end - timedelta(days=6)
            w_start_dt = datetime(week_start.year, week_start.month, week_start.day)
            w_end_dt = datetime(week_end.year, week_end.month, week_end.day) + timedelta(days=1)
            w_val = db.query(func.coalesce(func.sum(Transaction.amount), 0.0)).filter(
                Transaction.user_id == current_user.id,
                Transaction.type == 'expense',
                Transaction.date >= w_start_dt,
                Transaction.date < w_end_dt,
            ).scalar()
            weekly_trend.append({"week": f"W{4 - i}", "amount": round(float(w_val or 0.0), 2)})
    else:
        # 4 intra-month buckets: 1-7, 8-14, 15-21, 22-end
        week_ranges = [
            ("W1 (1-7)", 1, 8),
            ("W2 (8-14)", 8, 15),
            ("W3 (15-21)", 15, 22),
            ("W4 (22+)", 22, None),
        ]
        for label, d_start, d_end in week_ranges:
            w_start_dt = datetime(target_year, target_month, d_start)
            w_end_dt = datetime(target_year, target_month, d_end) if d_end else end_dt
            w_val = db.query(func.coalesce(func.sum(Transaction.amount), 0.0)).filter(
                Transaction.user_id == current_user.id,
                Transaction.type == 'expense',
                Transaction.date >= w_start_dt,
                Transaction.date < w_end_dt,
            ).scalar()
            weekly_trend.append({"week": label, "amount": round(float(w_val or 0.0), 2)})

    # Recent transactions (top 10 from SQL LIMIT)
    recent_query = db.query(Transaction).filter(Transaction.user_id == current_user.id)
    if is_filtered:
        recent_query = recent_query.filter(Transaction.date >= start_dt, Transaction.date < end_dt)
    recent_tx = recent_query.order_by(Transaction.date.desc()).limit(10).all()

    budget = db.query(Budget).filter(Budget.user_id == current_user.id).first()
    budget_info = {
        "monthly_limit": budget.monthly_limit if budget else income_ref,
        "has_budget": budget is not None
    }

    return {
        "current_month": {
            "total_income": round(total_income, 2),
            "total_expense": round(total_expense, 2),
            "net_balance": round(net_balance, 2),
            "period_net": round(period_net, 2),
            "all_time_net_balance": round(all_time_net_balance, 2),
            "savings_rate": round(savings_rate, 2),
            "month": target_month,
            "year": target_year,
            "is_filtered": is_filtered,
            "is_all_time": is_all_time,
            "latest_active_month": latest_active_month,
            "has_prior_month_data": bool(prev_tx_count > 0),
            "unassigned_wallet_count": int(unassigned_wallet_count),
            "needs_review_count": int(needs_review_count),
        },
        "risk_prediction": risk_response.model_dump(),
        "periodic_warnings": periodic_warnings,
        "needs_review_count": int(needs_review_count),
        "category_breakdown": category_breakdown,
        "recent_transactions": [
            {
                "id": t.id,
                "amount": t.amount,
                "type": t.type,
                "category": t.category,
                "date": t.date.isoformat(),
                "note": t.note
            }
            for t in recent_tx
        ],
        "weekly_trend": weekly_trend,
        "budget": budget_info,
        "user": {
            "monthly_income": current_user.monthly_income,
            "target_savings_goal": current_user.target_savings_goal,
            "currency": current_user.currency
        }
    }


@router.get('/cashflow-trend', response_model=List[CashflowMonth])
def get_cashflow_trend(
    months: int = 6,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    months = min(max(months, 1), 12)
    today = date.today()
    result = []

    for i in range(months - 1, -1, -1):
        m = today.month - i
        y = today.year
        while m <= 0:
            m += 12
            y -= 1
        start_dt, end_dt = _month_bounds(y, m)
        income, expense = _sql_period_totals(db, current_user.id, start_dt, end_dt)
        month_str = calendar.month_abbr[m]
        result.append(CashflowMonth(month=month_str, income=income, expense=expense))

    return result


# ─── Auto-Category Prediction ─────────────────────────────────────────────────

class PredictCategoryRequest(BaseModel):
    note: str
    amount: Optional[float] = 0.0


@router.post('/predict-category')
def predict_category_endpoint(
    payload: PredictCategoryRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Predict transaction category using user's history + keyword engine."""
    return predict_category(payload.note, payload.amount or 0.0, user_id=current_user.id, db=db)


# ─── bKash / Nagad / Bank SMS & Receipt Parser ────────────────────────────────

class ParseSMSRequest(BaseModel):
    text: str


@router.post('/parse-sms')
def parse_sms_endpoint(
    payload: ParseSMSRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Parse bKash, Nagad, Rocket, Bank SMS or OCR receipt text into transaction drafts."""
    items = parse_sms_or_receipt(payload.text, user_id=current_user.id, db=db)
    return {"items": items, "count": len(items)}


# ─── Spending Forecast (Personal-data-based) ──────────────────────────────────

@router.get('/forecast')
def spending_forecast(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Forecast current-month end-of-month spend per category via SQL aggregation
    using the user's last 90 days (or personal historical average if older).
    """
    today = datetime.utcnow()
    days_in_month = calendar.monthrange(today.year, today.month)[1]
    three_months_ago = today - timedelta(days=90)

    cat_rows = db.query(
        Transaction.category,
        func.coalesce(func.sum(Transaction.amount), 0.0).label("total")
    ).filter(
        Transaction.user_id == current_user.id,
        Transaction.type == 'expense',
        Transaction.date >= three_months_ago
    ).group_by(Transaction.category).all()

    window_days = 90
    if not cat_rows:
        # Fallback to personal historical average across active days if user only has older data
        span = db.query(
            func.min(Transaction.date),
            func.max(Transaction.date)
        ).filter(Transaction.user_id == current_user.id, Transaction.type == 'expense').first()
        if span and span[0] and span[1]:
            window_days = max((span[1] - span[0]).days + 1, 30)
            cat_rows = db.query(
                Transaction.category,
                func.coalesce(func.sum(Transaction.amount), 0.0).label("total")
            ).filter(
                Transaction.user_id == current_user.id,
                Transaction.type == 'expense',
            ).group_by(Transaction.category).all()

    forecast = {
        r.category: round((float(r.total or 0.0) / window_days) * days_in_month, 2)
        for r in cat_rows
    }

    start_dt, end_dt = _month_bounds(today.year, today.month)
    actual = _sql_category_spend(db, current_user.id, start_dt, end_dt)

    result = []
    for cat in set(list(forecast.keys()) + list(actual.keys())):
        projected = forecast.get(cat, 0.0)
        spent_so_far = actual.get(cat, 0.0)
        remaining_projected = max(0.0, projected - spent_so_far)
        result.append({
            "category": cat,
            "projected_total": projected,
            "spent_so_far": round(spent_so_far, 2),
            "remaining_budget_forecast": round(remaining_projected, 2),
            "pct_used": round((spent_so_far / projected * 100) if projected > 0 else 0, 1),
        })
    result.sort(key=lambda x: x["projected_total"], reverse=True)
    return {
        "forecast": result,
        "total_projected": round(sum(r["projected_total"] for r in result), 2),
        "total_spent_so_far": round(sum(r["spent_so_far"] for r in result), 2),
        "forecast_day": today.day,
        "forecast_month": today.strftime("%B %Y")
    }


# ─── Anomaly Detection ────────────────────────────────────────────────────────

@router.get('/anomalies')
def detect_anomalies(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Flag transactions >= 3x the category's 30-day rolling average (SQL AVG + GROUP BY).
    Falls back to overall historical category averages when 30-day window has no expenses.
    """
    today = datetime.utcnow()
    thirty_days_ago = today - timedelta(days=30)

    avg_rows = db.query(
        Transaction.category,
        func.avg(Transaction.amount).label("avg_amt"),
        func.count(Transaction.id).label("cnt")
    ).filter(
        Transaction.user_id == current_user.id,
        Transaction.type == 'expense',
        Transaction.date >= thirty_days_ago
    ).group_by(Transaction.category).all()

    tx_filter_since = thirty_days_ago
    if not avg_rows:
        avg_rows = db.query(
            Transaction.category,
            func.avg(Transaction.amount).label("avg_amt"),
            func.count(Transaction.id).label("cnt")
        ).filter(
            Transaction.user_id == current_user.id,
            Transaction.type == 'expense'
        ).group_by(Transaction.category).all()
        tx_filter_since = None

    cat_avg = {r.category: float(r.avg_amt or 0.0) for r in avg_rows if (r.cnt or 0) >= 2}

    tx_q = db.query(Transaction).filter(
        Transaction.user_id == current_user.id,
        Transaction.type == 'expense'
    )
    if tx_filter_since is not None:
        tx_q = tx_q.filter(Transaction.date >= tx_filter_since)
    candidates = tx_q.order_by(Transaction.date.desc()).limit(200).all()

    anomalies = []
    for t in candidates:
        avg = cat_avg.get(t.category, 0)
        if avg > 0 and t.amount >= avg * 3:
            anomalies.append({
                "id": t.id,
                "amount": t.amount,
                "category": t.category,
                "date": t.date.isoformat(),
                "note": t.note,
                "category_avg": round(avg, 2),
                "multiplier": round(t.amount / avg, 1),
                "severity": "high" if t.amount >= avg * 5 else "medium",
            })
    anomalies.sort(key=lambda x: x["multiplier"], reverse=True)
    return {"anomalies": anomalies, "total_flagged": len(anomalies)}


# ─── Dashboard with Month Filter (alias) ──────────────────────────────────────

@router.get('/dashboard-filtered')
def dashboard_filtered(
    month: Optional[int] = Query(None, ge=1, le=12),
    year: Optional[int] = Query(None, ge=2020, le=2100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Dashboard summary filtered by month/year using SQL aggregation."""
    today = datetime.utcnow()
    filter_month = month or today.month
    filter_year = year or today.year
    start_dt, end_dt = _month_bounds(filter_year, filter_month)

    income, expense = _sql_period_totals(db, current_user.id, start_dt, end_dt)
    by_cat = _sql_category_spend(db, current_user.id, start_dt, end_dt)

    return {
        "month": filter_month,
        "year": filter_year,
        "income": round(income, 2),
        "expense": round(expense, 2),
        "net": round(income - expense, 2),
        "savings_rate": round((income - expense) / income * 100, 1) if income > 0 else 0,
        "by_category": [{"category": k, "amount": round(v, 2)} for k, v in sorted(by_cat.items(), key=lambda x: -x[1])],
    }


# ─── Conversational AI Finance Assistant ──────────────────────────────────────

class ChatRequest(BaseModel):
    message: str


@router.post('/chat')
def conversational_assistant(
    payload: ChatRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Conversational AI Finance Assistant backed by SQL queries over user data.
    Can answer questions (balance, category spending, wallets, loans, bills, forecast)
    and create transactions from natural commands like 'add 250 expense burger'.
    """
    raw_msg = (payload.message or "").strip()
    if not raw_msg:
        return {"reply": "Please type a question or command (e.g. 'What is my balance?' or 'Add 200 expense coffee').", "intent": "empty", "action_taken": None}

    msg = raw_msg.lower()
    sym = {"USD": "$", "EUR": "€", "GBP": "£", "BDT": "৳", "PKR": "₨"}.get(current_user.currency or "BDT", "৳")

    # 1. Quick Add Transaction Intent ("add 250 expense lunch", "spent 500 on pathao", "received 2000 salary")
    add_match = re.search(
        r"\b(add|log|spent|spend|paid|pay|expense|received|earned|income|খরচ|আয়)\b.*?(\d+(?:\.\d{1,2})?)",
        msg
    ) or re.search(
        r"(\d+(?:\.\d{1,2})?)\s*(?:tk|bdt|টাকা)?\s*(?:for|on|expense|income|খরচ|আয়)",
        msg
    )
    if add_match and any(w in msg for w in ["add", "log", "spent", "spend", "paid", "received", "earned", "খরচ", "আয়"]):
        amt_match = re.search(r"(\d+(?:,\d{3})*(?:\.\d{1,2})?)", raw_msg)
        if amt_match:
            amount = float(amt_match.group(1).replace(",", ""))
            if amount > 0:
                tx_type = "income" if any(w in msg for w in ["income", "received", "earned", "salary", "আয়"]) else "expense"
                # Clean note text
                cleaned_note = re.sub(
                    r"\b(add|log|spent|spend|paid|pay|expense|income|received|earned|for|on|tk|bdt)\b",
                    "",
                    raw_msg,
                    flags=re.IGNORECASE
                )
                cleaned_note = re.sub(r"\d+(?:,\d{3})*(?:\.\d{1,2})?", "", cleaned_note).strip(" :-")
                note_val = cleaned_note or ("Chat Income" if tx_type == "income" else "Chat Expense")
                pred = predict_category(note_val, amount, user_id=current_user.id, db=db)

                new_tx = Transaction(
                    user_id=current_user.id,
                    amount=amount,
                    type=tx_type,
                    category=pred["category"],
                    date=datetime.utcnow(),
                    note=note_val,
                )
                db.add(new_tx)
                db.commit()
                db.refresh(new_tx)
                return {
                    "reply": f"Recorded {tx_type}: {sym}{amount:,.2f} under {pred['category']} ({note_val}).",
                    "intent": "create_transaction",
                    "action_taken": "transaction_created",
                    "transaction": {
                        "id": new_tx.id,
                        "amount": new_tx.amount,
                        "type": new_tx.type,
                        "category": new_tx.category,
                        "note": new_tx.note,
                    }
                }

    # 2. Loans / Borrow / Lent query
    if any(w in msg for w in ["loan", "owe", "lent", "borrow", "পাওনা", "দেনা", "ধার"]):
        loans = db.query(LoanEntry).filter(LoanEntry.user_id == current_user.id, LoanEntry.is_settled == False).all()
        lent = sum(l.amount for l in loans if l.type == "lent")
        borrowed = sum(l.amount for l in loans if l.type == "borrowed")
        if not loans:
            return {"reply": "You have no unsettled loans or পাওনা-দেনা entries right now.", "intent": "loans", "action_taken": None}
        top_names = ", ".join(f"{l.person_name} ({sym}{l.amount:,.0f})" for l in loans[:3])
        return {
            "reply": f"Unsettled Loans — People owe you: {sym}{lent:,.2f} | You owe: {sym}{borrowed:,.2f} | Net: {sym}{lent - borrowed:,.2f}. Active entries: {top_names}.",
            "intent": "loans",
            "action_taken": None
        }

    # 3. Wallets query
    if any(w in msg for w in ["wallet", "bkash", "nagad", "bank", "cash", "ওয়ালেট"]):
        wallets = db.query(Wallet).filter(Wallet.user_id == current_user.id).all()
        if not wallets:
            return {"reply": "You haven't added any wallets yet. Open the Wallets tab to add Cash, bKash, Nagad, or Bank accounts.", "intent": "wallets", "action_taken": None}
        total_w = sum(w.balance or 0 for w in wallets)
        breakdown = ", ".join(f"{w.name}: {sym}{w.balance:,.0f}" for w in wallets)
        return {
            "reply": f"Total across {len(wallets)} wallet(s): {sym}{total_w:,.2f} ({breakdown}).",
            "intent": "wallets",
            "action_taken": None
        }

    # 4. Forecast / Anomalies
    if any(w in msg for w in ["forecast", "predict", "anomal", "unusual", "alert", "পূর্বাভাস"]):
        fc = spending_forecast(current_user=current_user, db=db)
        anom = detect_anomalies(current_user=current_user, db=db)
        top_fc = fc["forecast"][0] if fc["forecast"] else None
        fc_text = f"Projected monthly spend is {sym}{fc['total_projected']:,.0f} (top category: {top_fc['category']} at {sym}{top_fc['projected_total']:,.0f})." if top_fc else "Not enough data for forecast yet."
        return {
            "reply": f"{fc_text} Flagged spending anomalies: {anom['total_flagged']}.",
            "intent": "forecast",
            "action_taken": None
        }

    # 5. Category-specific spending query
    categories = ["food", "dining", "rent", "housing", "transport", "entertainment", "utilities", "health", "shopping", "other"]
    matched_cat_kw = next((c for c in categories if c in msg), None)
    if matched_cat_kw:
        cat_map = {
            "food": "Food/Dining", "dining": "Food/Dining",
            "rent": "Housing/Rent", "housing": "Housing/Rent",
            "transport": "Transport", "entertainment": "Entertainment",
            "utilities": "Utilities", "health": "Healthcare",
            "shopping": "Shopping", "other": "Other"
        }
        target_cat = cat_map[matched_cat_kw]
        today = date.today()
        start_dt, end_dt = _month_bounds(today.year, today.month)
        month_amt = db.query(func.coalesce(func.sum(Transaction.amount), 0.0)).filter(
            Transaction.user_id == current_user.id,
            Transaction.type == 'expense',
            Transaction.category == target_cat,
            Transaction.date >= start_dt,
            Transaction.date < end_dt,
        ).scalar() or 0.0
        all_amt = db.query(func.coalesce(func.sum(Transaction.amount), 0.0)).filter(
            Transaction.user_id == current_user.id,
            Transaction.type == 'expense',
            Transaction.category == target_cat,
        ).scalar() or 0.0
        return {
            "reply": f"{target_cat} spending: {sym}{month_amt:,.2f} this month ({sym}{all_amt:,.2f} all-time total).",
            "intent": "category_spend",
            "action_taken": None
        }

    # 6. Bills / Goals
    if any(w in msg for w in ["bill", "due", "goal", "saving goal", "বিল", "লক্ষ্য"]):
        unpaid_bills = db.query(Bill).filter(Bill.user_id == current_user.id, Bill.is_paid == False).all()
        goals = db.query(Goal).filter(Goal.user_id == current_user.id).all()
        bills_sum = sum(b.amount for b in unpaid_bills)
        goals_str = f"{len(goals)} active goal(s)" if goals else "no savings goals yet"
        return {
            "reply": f"You have {len(unpaid_bills)} unpaid bill(s) totaling {sym}{bills_sum:,.2f}, and {goals_str}.",
            "intent": "bills_goals",
            "action_taken": None
        }

    # 7. General Balance / Summary / Advice
    today = date.today()
    start_dt, end_dt = _month_bounds(today.year, today.month)
    all_row = db.query(
        func.coalesce(func.sum(case((Transaction.type == 'income', Transaction.amount), else_=0.0)), 0.0).label("inc"),
        func.coalesce(func.sum(case((Transaction.type == 'expense', Transaction.amount), else_=0.0)), 0.0).label("exp"),
    ).filter(Transaction.user_id == current_user.id).first()
    all_net = float((all_row.inc or 0.0) - (all_row.exp or 0.0)) if all_row else 0.0
    m_inc, m_exp = _sql_period_totals(db, current_user.id, start_dt, end_dt)
    cat_map = _sql_category_spend(db, current_user.id, start_dt, end_dt)
    top_cat = max(cat_map.items(), key=lambda x: x[1]) if cat_map else None

    if any(w in msg for w in ["balance", "income", "spend", "expense", "summary", "how much", "top", "advice", "save", "ব্যালেন্স", "খরচ", "আয়"]):
        top_str = f" Top category this month: {top_cat[0]} ({sym}{top_cat[1]:,.0f})." if top_cat else ""
        return {
            "reply": f"Net Balance: {sym}{all_net:,.2f}. This month: Income {sym}{m_inc:,.2f}, Expenses {sym}{m_exp:,.2f}.{top_str}",
            "intent": "summary",
            "action_taken": None
        }

    return {
        "reply": (
            f"Hi! Your current Net Balance is {sym}{all_net:,.2f}. Try asking me:\n"
            f"• 'What is my balance?'\n"
            f"• 'How much did I spend on Food?'\n"
            f"• 'Who owes me money?'\n"
            f"• 'Show spending forecast'\n"
            f"• 'Add 180 expense coffee'"
        ),
        "intent": "help",
        "action_taken": None
    }


# ─── Automatic MFS / Bank SMS Webhook (bKash, Nagad, Rocket, Bank) ──────────

_sms_logger = logging.getLogger("money_manager.sms_webhook")
if not _sms_logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(name)s %(message)s"))
    _sms_logger.addHandler(_handler)
_sms_logger.setLevel(logging.INFO)
_sms_logger.propagate = False


def _log_sms_event(
    *,
    http_status: int,
    parse_status: str,
    sender: str = "",
    matched_provider: str = "",
    matched_wallet: Optional[str] = None,
    user_id: Optional[int] = None,
    token_present: bool = False,
    reason: str = "",
) -> None:
    """Emit structured log for Render debugging without EVER logging raw secret tokens."""
    _sms_logger.info(
        json.dumps(
            {
                "event": "sms_webhook",
                "http_status": http_status,
                "parse_status": parse_status,
                "sender": (sender or "")[:40],
                "matched_provider": matched_provider or "unknown",
                "matched_wallet": matched_wallet,
                "user_id": user_id,
                "token_present": bool(token_present),
                "reason": reason,
            },
            ensure_ascii=False,
        )
    )


class SmsWebhookRequest(BaseModel):
    token: Optional[str] = None
    sender: Optional[str] = ""
    text: Optional[str] = None
    # Optional legacy aliases kept for backward compatibility with forwarder apps
    from_sender: Optional[str] = Field(default=None, alias="from")
    message: Optional[str] = None
    sms: Optional[str] = None
    body: Optional[str] = None
    content: Optional[str] = None
    wallet_name: Optional[str] = None
    wallet: Optional[str] = None

    model_config = ConfigDict(populate_by_name=True, extra="ignore")


def _first_non_empty(*values: Any) -> str:
    for v in values:
        if v is None:
            continue
        s = str(v).strip()
        if s:
            return s
    return ""


def _ensure_webhook_token(user: User, db: Session) -> str:
    if not user.sms_webhook_token:
        user.sms_webhook_token = secrets.token_urlsafe(24)
        db.commit()
        db.refresh(user)
    return user.sms_webhook_token


def _match_user_wallet(
    db: Session,
    user_id: int,
    provider: str,
    sender: str = "",
    explicit_wallet: str = "",
) -> Optional[Wallet]:
    wallets = db.query(Wallet).filter(Wallet.user_id == user_id).all()
    if not wallets:
        return None

    hints = [explicit_wallet, provider, sender]
    joined = " ".join(h for h in hints if h).lower()
    if not joined:
        return None

    # Priority 1: Exact name match on explicit_wallet
    if explicit_wallet:
        ew = explicit_wallet.strip().lower()
        for w in wallets:
            if w.name and w.name.strip().lower() == ew:
                return w

    # Priority 2: Ordered provider matching (exact subtype first, then name aliases for existing Postgres rows)
    def _find_by(target_types, name_tokens):
        for w in wallets:
            if (w.type or "").strip().lower() in target_types:
                return w
        for w in wallets:
            w_name = (w.name or "").strip().lower()
            if any(tok in w_name for tok in name_tokens):
                return w
        return None

    if any(k in joined for k in ("bkash", "b-kash", "b kash", "16247")):
        match = _find_by({"bkash"}, ("bkash", "b-kash", "b kash"))
        if match:
            return match
    if any(k in joined for k in ("nagad", "16167")):
        match = _find_by({"nagad"}, ("nagad",))
        if match:
            return match
    if any(k in joined for k in ("rocket", "dbbl", "16216", "dutch-bangla", "dutch bangla")):
        # Prefer dedicated Rocket wallet (or wallet named "rocket") over a generic DBBL Bank account
        match = _find_by({"rocket"}, ("rocket",))
        if match:
            return match
        match = _find_by(set(), ("dbbl", "16216", "dutch-bangla", "dutch bangla"))
        if match:
            return match
    if "bank" in joined:
        match = _find_by({"bank"}, ("bank",))
        if match:
            return match
    if "cash" in joined and not re.search(r"cash[\s-]?in|cash[\s-]?out", joined):
        match = _find_by({"cash"}, ("cash",))
        if match:
            return match
    return None


@router.get('/sms-webhook/config')
def get_sms_webhook_config(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get or generate the user's personal SMS auto-sync webhook token and linked wallets."""
    token = _ensure_webhook_token(current_user, db)
    wallets = db.query(Wallet).filter(Wallet.user_id == current_user.id).all()
    return {
        "token": token,
        "webhook_path": "/api/analytics/sms-webhook",
        "wallets": [{"id": w.id, "name": w.name, "type": w.type, "balance": w.balance} for w in wallets],
        "sample_payload": {
            "token": token,
            "sender": "bKash",
            "text": "[sms_body]",
        },
    }


@router.post('/sms-webhook/rotate-token')
def rotate_sms_webhook_token(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Regenerate the personal SMS webhook secret token (invalidates prior phone links)."""
    current_user.sms_webhook_token = secrets.token_urlsafe(24)
    db.commit()
    db.refresh(current_user)
    return {"token": current_user.sms_webhook_token, "message": "Webhook token rotated successfully"}


@router.post('/sms-webhook')
async def receive_sms_webhook(
    request: Request,
    token: Optional[str] = Query(default=None),
    x_webhook_token: Optional[str] = Header(default=None, alias="X-Webhook-Token"),
    db: Session = Depends(get_db),
):
    """
    Receive forwarded bKash / Nagad / Rocket / Bank SMS from Android (MacroDroid, Tasker,
    SMS Forwarder) or iOS Shortcuts, parse amount/type/category, auto-match Wallet & save Transaction.
    Canonical JSON schema: { "token": "...", "sender": "...", "text": "..." }.
    Token can also be supplied via query (?token=...) or header ('X-Webhook-Token').
    """
    raw_dict: Dict[str, Any] = {}
    content_type = (request.headers.get("content-type") or "").lower()
    try:
        if "application/json" in content_type:
            raw_bytes = await request.body()
            raw_str = raw_bytes.decode("utf-8", errors="ignore").strip()
            try:
                parsed_json = json.loads(raw_str)
            except json.JSONDecodeError:
                # Allow unescaped newlines inside JSON string values sent by mobile shortcuts
                parsed_json = json.loads(raw_str, strict=False)
            if not isinstance(parsed_json, dict):
                _log_sms_event(http_status=400, parse_status="bad_request", reason="JSON body must be an object")
                raise HTTPException(status_code=400, detail="JSON body must be an object with { token, sender, text }")
            raw_dict = parsed_json
        elif "application/x-www-form-urlencoded" in content_type or "multipart/form-data" in content_type:
            form = await request.form()
            raw_dict = dict(form)
        else:
            raw_bytes = await request.body()
            raw_str = raw_bytes.decode("utf-8", errors="ignore").strip()
            if raw_str.startswith("{"):
                parsed_json = json.loads(raw_str)
                if isinstance(parsed_json, dict):
                    raw_dict = parsed_json
            elif raw_str:
                raw_dict = {"text": raw_str}
    except HTTPException:
        raise
    except (json.JSONDecodeError, ValueError):
        _log_sms_event(http_status=400, parse_status="bad_request", reason="Malformed JSON body")
        raise HTTPException(status_code=400, detail="Malformed JSON body. Expected { token, sender, text }.")

    try:
        payload = SmsWebhookRequest.model_validate(raw_dict)
    except Exception:
        _log_sms_event(http_status=400, parse_status="bad_request", reason="Invalid request schema")
        raise HTTPException(status_code=400, detail="Invalid payload schema. Expected { token, sender, text }.")

    auth_token = _first_non_empty(x_webhook_token, payload.token, token)
    sender = _first_non_empty(payload.sender, payload.from_sender)
    explicit_wallet = _first_non_empty(payload.wallet_name, payload.wallet)
    raw_text = _first_non_empty(payload.text, payload.message, payload.sms, payload.body, payload.content)
    detected_provider = detect_mfs_provider(raw_text, sender=sender)

    if not auth_token:
        _log_sms_event(
            http_status=401,
            parse_status="auth_error",
            sender=sender,
            matched_provider=detected_provider,
            token_present=False,
            reason="Missing webhook token",
        )
        raise HTTPException(status_code=401, detail="Missing webhook token")

    user = db.query(User).filter(User.sms_webhook_token == auth_token).first()
    if not user or not hmac.compare_digest(str(user.sms_webhook_token or "").strip(), auth_token):
        _log_sms_event(
            http_status=401,
            parse_status="auth_error",
            sender=sender,
            matched_provider=detected_provider,
            token_present=True,
            reason="Invalid webhook token",
        )
        raise HTTPException(status_code=401, detail="Invalid webhook token")

    if not raw_text:
        reason = "Empty SMS body"
        _log_sms_event(
            http_status=200,
            parse_status="ignored",
            sender=sender,
            matched_provider=detected_provider,
            user_id=user.id,
            token_present=True,
            reason=reason,
        )
        return {
            "status": "ignored",
            "reason": reason,
            "matched_wallet": None,
            "matched_provider": detected_provider,
            "imported_count": 0,
            "transactions": [],
            "matched_wallets": [],
            "message": reason,
        }

    items = parse_sms_or_receipt(raw_text, user_id=user.id, db=db, sender=sender, single_message=True)
    if not items:
        reason = (
            "Ignored OTP or security/balance alert SMS"
            if is_non_transaction_sms(raw_text)
            else "No monetary transaction detected in SMS"
        )
        _log_sms_event(
            http_status=200,
            parse_status="ignored",
            sender=sender,
            matched_provider=detected_provider,
            user_id=user.id,
            token_present=True,
            reason=reason,
        )
        return {
            "status": "ignored",
            "reason": reason,
            "matched_wallet": None,
            "matched_provider": detected_provider,
            "imported_count": 0,
            "transactions": [],
            "matched_wallets": [],
            "message": reason,
        }

    created_list = []
    matched_wallets = []
    duplicate_wallet_name = None
    dedup_cutoff = datetime.utcnow() - timedelta(minutes=10)

    for item in items:
        note_val = item["note"]
        item_provider = item.get("provider") or detected_provider
        matched_wallet = _match_user_wallet(
            db,
            user.id,
            provider=item_provider,
            sender=sender,
            explicit_wallet=explicit_wallet,
        )

        # Prevent double-logging if SMS forwarder fires twice for the same message
        duplicate = db.query(Transaction).filter(
            Transaction.user_id == user.id,
            Transaction.amount == item["amount"],
            Transaction.type == item["type"],
            Transaction.note == note_val,
            Transaction.created_at >= dedup_cutoff,
        ).first()
        if duplicate:
            if duplicate_wallet_name is None and matched_wallet:
                duplicate_wallet_name = matched_wallet.name
            continue

        wallet_id = None
        if matched_wallet:
            wallet_id = matched_wallet.id
            delta = item["amount"] if item["type"] == "income" else -item["amount"]
            matched_wallet.balance = round((matched_wallet.balance or 0.0) + delta, 2)
            matched_wallets.append({"id": matched_wallet.id, "name": matched_wallet.name, "new_balance": matched_wallet.balance})

        # Parse ISO date safely to naive UTC datetime
        tx_dt = datetime.utcnow()
        try:
            parsed_dt = datetime.fromisoformat(str(item["date"]).replace("Z", "+00:00"))
            # Use current UTC time on today's date so sorting preserves exact arrival order
            if parsed_dt.date() != datetime.utcnow().date():
                tx_dt = parsed_dt.replace(tzinfo=None)
        except Exception:
            pass

        prov_norm = str(item_provider or "").strip().lower()
        needs_review = (
            matched_wallet is None
            or not prov_norm
            or prov_norm in ("unknown", "other")
            or str(item.get("category") or "Other").strip().lower() == "other"
        )
        cls = classify_transaction(
            tx_type=item["type"],
            amount=item["amount"],
            category=item["category"],
            note=note_val,
            existing_review_status="needs_review" if needs_review else "ok",
        )

        new_tx = Transaction(
            user_id=user.id,
            wallet_id=wallet_id,
            amount=item["amount"],
            type=item["type"],
            category=item["category"],
            date=tx_dt,
            note=note_val,
            flow_class=cls["flow_class"],
            budget_bucket=cls["budget_bucket"],
            review_status=cls["review_status"],
        )
        db.add(new_tx)
        db.flush()
        created_list.append({
            "id": new_tx.id,
            "amount": new_tx.amount,
            "type": new_tx.type,
            "category": new_tx.category,
            "note": new_tx.note,
            "wallet_id": wallet_id,
            "wallet_name": matched_wallet.name if matched_wallet else None,
            "flow_class": cls["flow_class"],
            "budget_bucket": cls["budget_bucket"],
            "review_status": cls["review_status"],
        })

    db.commit()

    if created_list:
        primary_wallet = matched_wallets[0]["name"] if matched_wallets else None
        primary_provider = items[0].get("provider") or detected_provider
        reason = f"Created {len(created_list)} transaction(s)"
        _log_sms_event(
            http_status=200,
            parse_status="created",
            sender=sender,
            matched_provider=primary_provider,
            matched_wallet=primary_wallet,
            user_id=user.id,
            token_present=True,
            reason=reason,
        )
        return {
            "status": "created",
            "reason": reason,
            "matched_wallet": primary_wallet,
            "matched_provider": primary_provider,
            "imported_count": len(created_list),
            "transactions": created_list,
            "matched_wallets": matched_wallets,
            "message": reason,
        }

    reason = "Duplicate SMS suppressed (matching transaction created within the last 10 minutes)"
    _log_sms_event(
        http_status=200,
        parse_status="duplicate",
        sender=sender,
        matched_provider=detected_provider,
        matched_wallet=duplicate_wallet_name,
        user_id=user.id,
        token_present=True,
        reason=reason,
    )
    return {
        "status": "duplicate",
        "reason": reason,
        "matched_wallet": duplicate_wallet_name,
        "matched_provider": detected_provider,
        "imported_count": 0,
        "transactions": [],
        "matched_wallets": [],
        "message": reason,
    }
