"""
insights_service.py — Pure-Python, Decimal-exact Financial Insights & Forecast Engine (v2.0).

Design guarantees:
- Zero circular imports (no imports from auth, database, main, or routers).
- Exact Decimal arithmetic quantized to 2 decimals (paisa) so `income - expense == net_savings`.
- Exact calendar days via `calendar.monthrange(year, month)[1]`; `projected_spend >= actual_spent`
  invariant holds strictly, and past/final days return `is_final=True`.
- Non-destructive read-time `core` vs `all` classification reusing `ml.adaptive_budget`.
- Data-backed student insights only — zero hardcoded generic filler tips.
"""
from __future__ import annotations

import calendar
from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import math
from statistics import median
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from ml.adaptive_budget import (
    CATEGORY_DEFAULT_BUCKET,
    classify_transaction,
    compute_adaptive_budget_plan,
    detect_periodic_warnings,
)

TWO_DP = Decimal("0.01")
ZERO = Decimal("0.00")

_FIXED_BILL_KEYWORDS = (
    "rent", "mess", "housing", "wifi", "internet", "electric", "electricity",
    "gas", "water", "broadband", "utility", "hall fee", "seat rent", "paid bill:",
)

_SEVERITY_ORDER = {"critical": 0, "watch": 1, "info": 2, "win": 3}


def _d(val: Any) -> Decimal:
    """Convert numeric input to Decimal cleanly (never crashes on None/NaN/Inf)."""
    if isinstance(val, Decimal):
        return val if val.is_finite() else ZERO
    if val is None or val == "":
        return ZERO
    try:
        dec = Decimal(str(val))
        return dec if dec.is_finite() else ZERO
    except (InvalidOperation, ValueError, TypeError):
        try:
            f = float(val)
            return Decimal(str(round(f, 6))) if math.isfinite(f) else ZERO
        except Exception:
            return ZERO


def _q(val: Decimal) -> Decimal:
    return val.quantize(TWO_DP, rounding=ROUND_HALF_UP)


def _fmt_bdt(val: Decimal) -> str:
    q = _q(val)
    sign = "-" if q < ZERO else ""
    return f"{sign}৳{abs(q):,.2f}"


def _fmt_bdt_compact(val: Decimal) -> str:
    q = _q(val)
    sign = "-" if q < ZERO else ""
    if q == q.to_integral_value():
        return f"{sign}৳{int(abs(q)):,}"
    return f"{sign}৳{abs(q):,.2f}"


def _get(obj: Any, attr: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(attr, default)
    return getattr(obj, attr, default)


def _to_date(val: Any) -> Optional[date]:
    if isinstance(val, datetime):
        return val.date()
    if isinstance(val, date):
        return val
    if not val:
        return None
    s = str(val).strip()
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).date()
    except ValueError:
        try:
            return datetime.strptime(s[:10], "%Y-%m-%d").date()
        except ValueError:
            return None


def _shift_month(year: int, month: int, delta: int) -> Tuple[int, int]:
    idx = year * 12 + (month - 1) + delta
    return idx // 12, (idx % 12) + 1


def _parse_period(period: Optional[str], ref_date: date) -> Tuple[int, int]:
    if period:
        raw = str(period).strip()
        if len(raw) >= 7 and raw[4] == "-":
            try:
                y = int(raw[:4])
                m = int(raw[5:7])
                if 2000 <= y <= 2100 and 1 <= m <= 12:
                    return y, m
            except ValueError:
                pass
    return ref_date.year, ref_date.month


def _pct_delta(curr: Decimal, prev: Decimal) -> Optional[float]:
    if prev == ZERO:
        return None
    diff = curr - prev
    pct = (diff / abs(prev)) * Decimal("100")
    return float(pct.quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def _is_fixed_expense_row(row: Dict[str, Any], bill_titles: Sequence[str]) -> bool:
    cat_l = row["category"].lower()
    note_l = row["note"].lower()
    combined = f"{cat_l} {note_l}"
    if cat_l in ("housing/rent", "mess/rent"):
        return True
    if any(k in combined for k in _FIXED_BILL_KEYWORDS):
        return True
    for bt in bill_titles:
        if bt and bt in note_l:
            return True
    return False


def _detect_category_spikes(
    period_cat_totals: Dict[str, Decimal],
    history_cat_months: Dict[str, List[Decimal]],
    min_amount: Decimal = Decimal("300.00"),
) -> List[Dict[str, Any]]:
    """
    Compare each category's period spend against trailing 3-month history using
    Modified Z-score (when MAD > 0) / IQR, or >= 1.35x ratio when < 3 months exist.
    """
    spikes: List[Dict[str, Any]] = []
    for cat, curr in sorted(period_cat_totals.items(), key=lambda kv: -kv[1]):
        if curr < min_amount:
            continue
        hist = [v for v in history_cat_months.get(cat, []) if v > ZERO]
        if not hist:
            continue
        hist_floats = [float(v) for v in hist]
        med_f = float(median(hist_floats))
        med = _q(_d(med_f))
        if med <= ZERO:
            continue

        ratio = float(curr / med)
        delta = _q(curr - med)
        if delta < min_amount:
            continue

        triggered = False
        method = "ratio"
        z_score: Optional[float] = None

        if len(hist_floats) >= 3:
            abs_devs = [abs(x - med_f) for x in hist_floats]
            mad = float(median(abs_devs))
            if mad > 0:
                z_score = round(0.6745 * (float(curr) - med_f) / mad, 2)
                if z_score >= 2.0 and ratio >= 1.25:
                    triggered = True
                    method = "modified_z"
            # IQR fence check
            sorted_h = sorted(hist_floats)
            q1 = sorted_h[len(sorted_h) // 4]
            q3 = sorted_h[(len(sorted_h) * 3) // 4]
            iqr = q3 - q1
            if not triggered and iqr > 0 and float(curr) > (q3 + 1.5 * iqr):
                triggered = True
                method = "iqr"
            if not triggered and ratio >= 1.45:
                triggered = True
                method = "ratio"
        else:
            if ratio >= 1.35:
                triggered = True
                method = "ratio"

        if triggered:
            spikes.append({
                "category": cat,
                "current_amount": float(_q(curr)),
                "baseline_median": float(med),
                "delta": float(delta),
                "ratio": round(ratio, 2),
                "method": method,
                "modified_z": z_score,
            })
    spikes.sort(key=lambda s: -s["delta"])
    return spikes


def compute_insights(
    transactions: Iterable[Any],
    *,
    period: Optional[str] = None,
    scope: str = "core",
    ref_date: Optional[date] = None,
    category_budgets: Optional[Iterable[Any]] = None,
    bills: Optional[Iterable[Any]] = None,
    loans: Optional[Iterable[Any]] = None,
    goals: Optional[Iterable[Any]] = None,
    manual_events: Optional[Iterable[Any]] = None,
    monthly_base_income_hint: Optional[float] = None,
    user_monthly_income: Optional[float] = None,
    user_target_savings_goal: Optional[float] = None,
) -> Dict[str, Any]:
    """
    Compute exact, honest, data-backed financial insights for `period` (YYYY-MM) and `scope` (`core`|`all`).
    """
    today = ref_date or date.today()
    year, month = _parse_period(period, today)
    period_str = f"{year:04d}-{month:02d}"
    norm_scope = "all" if str(scope or "core").strip().lower() == "all" else "core"

    days_in_month = calendar.monthrange(year, month)[1]
    if (year, month) < (today.year, today.month):
        is_final = True
        elapsed_days = days_in_month
        remaining_days = 0
    elif (year, month) == (today.year, today.month):
        if today.day >= days_in_month:
            is_final = True
            elapsed_days = days_in_month
            remaining_days = 0
        else:
            is_final = False
            elapsed_days = max(today.day, 1)
            remaining_days = days_in_month - today.day
    else:
        is_final = False
        elapsed_days = 0
        remaining_days = days_in_month

    prev_year, prev_month = _shift_month(year, month, -1)
    trail_keys = [_shift_month(year, month, -i) for i in (1, 2, 3)]

    # Classify ALL rows once non-destructively at read time
    classified_rows: List[Dict[str, Any]] = []
    for tx in transactions:
        d = _to_date(_get(tx, "date"))
        if not d:
            continue
        tx_type = str(_get(tx, "type", "expense") or "expense").strip().lower()
        amt = _q(_d(_get(tx, "amount", 0)))
        cat = str(_get(tx, "category", "") or "").strip()
        note = str(_get(tx, "note", "") or "").strip()
        wallet_id = _get(tx, "wallet_id")
        cls = classify_transaction(
            tx_type=tx_type,
            amount=float(amt),
            category=cat or "Other",
            note=note,
            existing_flow_class=_get(tx, "flow_class"),
            existing_bucket=_get(tx, "budget_bucket"),
            existing_review_status=_get(tx, "review_status"),
        )
        classified_rows.append({
            "id": _get(tx, "id"),
            "date": d,
            "ym": (d.year, d.month),
            "type": tx_type,
            "amount": amt,
            "category": cat or "Other",
            "raw_category_missing": not bool(cat),
            "note": note,
            "wallet_id": wallet_id,
            "flow_class": cls["flow_class"],
            "budget_bucket": cls["budget_bucket"],
            "review_status": cls["review_status"],
        })

    def _is_excluded(r: Dict[str, Any]) -> bool:
        return r["flow_class"] in ("earmarked_pass_through", "debt_or_transfer")

    # Separate period, previous month, and trailing 3 months
    period_all_rows = [r for r in classified_rows if r["ym"] == (year, month)]
    prev_all_rows = [r for r in classified_rows if r["ym"] == (prev_year, prev_month)]

    period_core_rows = [r for r in period_all_rows if not _is_excluded(r)]
    period_excl_rows = [r for r in period_all_rows if _is_excluded(r)]
    prev_core_rows = [r for r in prev_all_rows if not _is_excluded(r)]

    # Exact Decimal totals for BOTH scopes
    all_income = _q(sum((r["amount"] for r in period_all_rows if r["type"] == "income"), ZERO))
    all_expense = _q(sum((r["amount"] for r in period_all_rows if r["type"] == "expense"), ZERO))
    all_net = _q(all_income - all_expense)

    core_income = _q(sum((r["amount"] for r in period_core_rows if r["type"] == "income"), ZERO))
    core_expense = _q(sum((r["amount"] for r in period_core_rows if r["type"] == "expense"), ZERO))
    core_net = _q(core_income - core_expense)

    excluded_in = _q(sum((r["amount"] for r in period_excl_rows if r["type"] == "income"), ZERO))
    excluded_out = _q(sum((r["amount"] for r in period_excl_rows if r["type"] == "expense"), ZERO))

    prev_all_inc = _q(sum((r["amount"] for r in prev_all_rows if r["type"] == "income"), ZERO))
    prev_all_exp = _q(sum((r["amount"] for r in prev_all_rows if r["type"] == "expense"), ZERO))
    prev_all_net = _q(prev_all_inc - prev_all_exp)

    prev_core_inc = _q(sum((r["amount"] for r in prev_core_rows if r["type"] == "income"), ZERO))
    prev_core_exp = _q(sum((r["amount"] for r in prev_core_rows if r["type"] == "expense"), ZERO))
    prev_core_net = _q(prev_core_inc - prev_core_exp)

    active_rows = period_all_rows if norm_scope == "all" else period_core_rows
    active_income = all_income if norm_scope == "all" else core_income
    active_expense = all_expense if norm_scope == "all" else core_expense
    active_net = all_net if norm_scope == "all" else core_net
    prev_income = prev_all_inc if norm_scope == "all" else prev_core_inc
    prev_expense = prev_all_exp if norm_scope == "all" else prev_core_exp
    prev_net = prev_all_net if norm_scope == "all" else prev_core_net
    has_prev_data = len(prev_all_rows if norm_scope == "all" else prev_core_rows) > 0

    savings_rate_pct = (
        float(_q((active_net / active_income) * Decimal("100")))
        if active_income > ZERO
        else 0.0
    )

    # Fixed bills remaining unpaid in selected period
    bill_list = list(bills or [])
    bill_titles = [str(_get(b, "title", "") or "").strip().lower() for b in bill_list]
    unpaid_fixed_bills = ZERO
    for b in bill_list:
        if bool(_get(b, "is_paid", False)):
            continue
        due_d = _to_date(_get(b, "due_date"))
        freq = str(_get(b, "recurring_frequency", "monthly") or "monthly").lower()
        in_period = (due_d is not None and (due_d.year, due_d.month) == (year, month)) or (
            freq == "monthly" and due_d is not None and (due_d.year, due_d.month) <= (year, month)
        )
        if in_period:
            unpaid_fixed_bills += _q(_d(_get(b, "amount", 0)))
    unpaid_fixed_bills = _q(unpaid_fixed_bills)

    # Exact PROJECTED SPEND fix (calendar.monthrange + invariant >= actual_spent)
    paid_fixed_spent = _q(sum(
        (r["amount"] for r in active_rows if r["type"] == "expense" and _is_fixed_expense_row(r, bill_titles)),
        ZERO,
    ))
    variable_spent = max(ZERO, _q(active_expense - paid_fixed_spent))

    if is_final:
        projected_spend = active_expense
        daily_variable_burn = _q(variable_spent / Decimal(days_in_month)) if days_in_month > 0 else ZERO
    elif elapsed_days == 0:
        projected_spend = max(active_expense, _q(active_expense + unpaid_fixed_bills))
        daily_variable_burn = ZERO
    else:
        daily_variable_burn = variable_spent / Decimal(elapsed_days)
        raw_proj = active_expense + unpaid_fixed_bills + (daily_variable_burn * Decimal(remaining_days))
        projected_spend = max(active_expense, _q(raw_proj))
        daily_variable_burn = _q(daily_variable_burn)

    # MoM deltas
    mom_deltas = {
        "has_previous_period": has_prev_data,
        "previous_period": f"{prev_year:04d}-{prev_month:02d}",
        "income_pct": _pct_delta(active_income, prev_income) if has_prev_data else None,
        "expense_pct": _pct_delta(active_expense, prev_expense) if has_prev_data else None,
        "net_savings_pct": _pct_delta(active_net, prev_net) if has_prev_data else None,
    }

    # Category totals for active period & trailing 3 months
    period_cat_totals: Dict[str, Decimal] = defaultdict(lambda: ZERO)
    needs_spent = ZERO
    wants_spent = ZERO
    savings_tx_spent = ZERO
    for r in active_rows:
        if r["type"] != "expense":
            continue
        period_cat_totals[r["category"]] = _q(period_cat_totals[r["category"]] + r["amount"])
        if r["budget_bucket"] == "needs":
            needs_spent = _q(needs_spent + r["amount"])
        elif r["budget_bucket"] == "savings":
            savings_tx_spent = _q(savings_tx_spent + r["amount"])
        elif r["budget_bucket"] in ("pass_through", "debt_transfer"):
            # Only present when scope='all'
            pass
        else:
            wants_spent = _q(wants_spent + r["amount"])

    # Build trailing 3-month category spend history (respecting same scope)
    history_cat_months_map: Dict[Tuple[int, int], Dict[str, Decimal]] = defaultdict(lambda: defaultdict(lambda: ZERO))
    for r in classified_rows:
        if r["ym"] not in trail_keys or r["type"] != "expense":
            continue
        if norm_scope == "core" and _is_excluded(r):
            continue
        history_cat_months_map[r["ym"]][r["category"]] += r["amount"]

    history_cat_lists: Dict[str, List[Decimal]] = defaultdict(list)
    for tk in trail_keys:
        if tk in history_cat_months_map:
            for cat, amt in history_cat_months_map[tk].items():
                history_cat_lists[cat].append(_q(amt))

    # Budgets map for selected period
    budget_map: Dict[str, Decimal] = {}
    for cb in (category_budgets or []):
        if int(_get(cb, "month", 0)) == month and int(_get(cb, "year", 0)) == year:
            lim = _d(_get(cb, "monthly_limit", 0))
            if bool(_get(cb, "rollover_enabled", False)):
                lim += _d(_get(cb, "rollover_amount", 0))
            if lim > ZERO:
                budget_map[str(_get(cb, "category", ""))] = _q(lim)

    # Income reference for 50/30/20 & Safe-to-Spend
    base_hint_dec = _q(_d(monthly_base_income_hint))
    profile_inc_dec = _q(_d(user_monthly_income))
    income_ref = active_income if active_income > ZERO else (
        base_hint_dec if base_hint_dec > ZERO else profile_inc_dec
    )

    # Safe-to-Spend Daily Limit (active current month only)
    total_budget_cap = _q(sum(budget_map.values(), ZERO))
    target_savings_reserve = _q(_d(user_target_savings_goal))
    if target_savings_reserve <= ZERO and income_ref > ZERO:
        target_savings_reserve = _q(income_ref * Decimal("0.10"))

    if total_budget_cap > ZERO:
        envelope = total_budget_cap
        envelope_source = "category_budgets"
    elif income_ref > ZERO:
        envelope = max(ZERO, _q(income_ref - unpaid_fixed_bills - target_savings_reserve))
        envelope_source = "core_income"
    else:
        envelope = ZERO
        envelope_source = "unset"

    safe_to_spend_remaining = max(ZERO, _q(envelope - active_expense))
    if not is_final and remaining_days > 0 and envelope > ZERO:
        safe_daily = _q(safe_to_spend_remaining / Decimal(remaining_days))
        safe_to_spend = {
            "available": True,
            "daily_limit": float(safe_daily),
            "remaining_envelope": float(safe_to_spend_remaining),
            "remaining_days": remaining_days,
            "envelope_source": envelope_source,
            "label": f"{_fmt_bdt_compact(safe_daily)} / day",
        }
    else:
        safe_to_spend = {
            "available": False,
            "daily_limit": 0.0,
            "remaining_envelope": float(safe_to_spend_remaining),
            "remaining_days": remaining_days,
            "envelope_source": envelope_source,
            "label": None,
        }

    # Adaptive 50/30/20 reference comparison
    adaptive_plan = compute_adaptive_budget_plan(
        transactions=list(transactions),
        monthly_base_income_hint=monthly_base_income_hint,
        target_month=month,
        target_year=year,
        existing_user_budgets={k: float(v) for k, v in budget_map.items()},
        manual_events=manual_events,
        ref_date=today,
    )

    ref_for_ratio = income_ref if income_ref > ZERO else ZERO
    if ref_for_ratio > ZERO:
        actual_needs_pct = float(_q((needs_spent / ref_for_ratio) * Decimal("100")))
        actual_wants_pct = float(_q((wants_spent / ref_for_ratio) * Decimal("100")))
        actual_savings_pct = float(_q((max(active_net, -ref_for_ratio) / ref_for_ratio) * Decimal("100")))
    else:
        actual_needs_pct = actual_wants_pct = actual_savings_pct = 0.0

    if total_budget_cap > ZERO and ref_for_ratio > ZERO:
        bud_needs = sum((v for k, v in budget_map.items() if CATEGORY_DEFAULT_BUCKET.get(k, "wants") == "needs"), ZERO)
        bud_wants = sum((v for k, v in budget_map.items() if CATEGORY_DEFAULT_BUCKET.get(k, "wants") != "needs"), ZERO)
        bud_sav = max(ZERO, ref_for_ratio - bud_needs - bud_wants)
        adaptive_ratio = {
            "label": "Budgets",
            "needs_pct": float(_q((bud_needs / ref_for_ratio) * Decimal("100"))),
            "wants_pct": float(_q((bud_wants / ref_for_ratio) * Decimal("100"))),
            "savings_pct": float(_q((bud_sav / ref_for_ratio) * Decimal("100"))),
        }
    else:
        ap = adaptive_plan["benchmark_50_30_20"]["adaptive_plan"]
        adaptive_ratio = {
            "label": "Adaptive",
            "needs_pct": ap["needs_pct"],
            "wants_pct": ap["wants_pct"],
            "savings_pct": ap["savings_pct"],
        }

    reference_50_30_20 = {
        "income_ref": float(ref_for_ratio),
        "standard": {"label": "Standard", "needs_pct": 50.0, "wants_pct": 30.0, "savings_pct": 20.0},
        "actual": {
            "label": "This Month",
            "needs_pct": actual_needs_pct,
            "wants_pct": actual_wants_pct,
            "savings_pct": actual_savings_pct,
            "needs_amount": float(needs_spent),
            "wants_amount": float(wants_spent),
            "savings_amount": float(active_net),
        },
        "adaptive": adaptive_ratio,
    }

    # Data quality metrics
    total_period_txs = len(period_all_rows)
    missing_sector_count = sum(1 for r in period_all_rows if r["raw_category_missing"] or r["category"].lower() == "other")
    missing_wallet_count = sum(1 for r in period_all_rows if r["wallet_id"] is None)
    needs_review_count = sum(1 for r in period_all_rows if r["review_status"] == "needs_review")
    excluded_pass_through_count = sum(1 for r in period_all_rows if r["flow_class"] == "earmarked_pass_through")

    # Weighted quality score: sector coverage (40%), wallet tagging (35%), review cleanliness (25%)
    if total_period_txs == 0:
        quality_score = 100
    else:
        sec_ok = (total_period_txs - missing_sector_count) / total_period_txs
        wal_ok = (total_period_txs - missing_wallet_count) / total_period_txs
        rev_ok = (total_period_txs - needs_review_count) / total_period_txs
        quality_score = int(round((sec_ok * 40.0) + (wal_ok * 35.0) + (rev_ok * 25.0)))

    data_quality = {
        "score_pct": quality_score,
        "total_tx_count": total_period_txs,
        "missing_sector_count": missing_sector_count,
        "missing_wallet_count": missing_wallet_count,
        "needs_review_count": needs_review_count,
        "excluded_pass_through_count": excluded_pass_through_count,
    }

    # Loans summary (dhar pressure)
    open_loans = [l for l in (loans or []) if not bool(_get(l, "is_settled", False))]
    total_lent = _q(sum((_d(_get(l, "amount", 0)) for l in open_loans if str(_get(l, "type", "")).lower() == "lent"), ZERO))
    total_borrowed = _q(sum((_d(_get(l, "amount", 0)) for l in open_loans if str(_get(l, "type", "")).lower() == "borrowed"), ZERO))
    net_loan = _q(total_lent - total_borrowed)

    # Active savings goal progress (exact ৳ values)
    goals_list = list(goals or [])
    goal_summary: Optional[Dict[str, Any]] = None
    if goals_list:
        g = goals_list[0]
        g_cur = _q(_d(_get(g, "current_amount", 0)))
        g_tgt = _q(_d(_get(g, "target_amount", 0)))
        g_pct = float(_q(min((g_cur / g_tgt) * Decimal("100"), Decimal("100")))) if g_tgt > ZERO else 0.0
        goal_summary = {
            "title": str(_get(g, "title", "Savings Goal")),
            "current": float(g_cur),
            "target": float(g_tgt),
            "pct": g_pct,
        }
    elif _d(user_target_savings_goal) > ZERO:
        g_tgt = _q(_d(user_target_savings_goal))
        g_cur = max(ZERO, active_net)
        g_pct = float(_q(min((g_cur / g_tgt) * Decimal("100"), Decimal("100")))) if g_tgt > ZERO else 0.0
        goal_summary = {
            "title": "Monthly Savings Goal",
            "current": float(g_cur),
            "target": float(g_tgt),
            "pct": g_pct,
        }

    # Seasonal / Earmarked Radar
    periodic_warnings = detect_periodic_warnings(
        transactions=list(transactions),
        manual_events=manual_events,
        ref_date=today,
        lookahead_days=28,
    )
    earmarked_activity = [
        {
            "id": r["id"],
            "date": r["date"].isoformat(),
            "category": r["category"],
            "note": r["note"] or r["category"],
            "type": r["type"],
            "amount": float(r["amount"]),
        }
        for r in period_excl_rows
        if r["flow_class"] == "earmarked_pass_through"
    ]

    # Single-day unusual spike check (inside active core rows)
    daily_exp: Dict[date, Decimal] = defaultdict(lambda: ZERO)
    single_tx_amts: List[float] = []
    for r in active_rows:
        if r["type"] == "expense":
            daily_exp[r["date"]] += r["amount"]
            single_tx_amts.append(float(r["amount"]))
    unusual_day_spike: Optional[Dict[str, Any]] = None
    if len(single_tx_amts) >= 5:
        med_tx = float(median(single_tx_amts))
        if med_tx > 0:
            peak_day, peak_amt = max(daily_exp.items(), key=lambda kv: kv[1])
            if float(peak_amt) >= max(1000.0, med_tx * 3.0):
                unusual_day_spike = {
                    "date": peak_day.isoformat(),
                    "amount": float(_q(peak_amt)),
                    "median_tx": round(med_tx, 2),
                }

    # Category spikes
    category_spikes = _detect_category_spikes(period_cat_totals, history_cat_lists)

    # ── Build Honest, Data-Backed Insight Cards ───────────────────────────────
    cold_start = len(period_core_rows) < 5
    alerts_pool: List[Dict[str, Any]] = []
    tips_list: List[Dict[str, Any]] = []

    if cold_start:
        alerts_pool.append({
            "id": f"cold_start:{period_str}",
            "severity": "info",
            "title": "Keep logging a few more days to unlock forecasts",
            "message": (
                f"Only {len(period_core_rows)} personal transaction(s) logged in {period_str}. "
                "Percentage alerts stay paused until at least 5 core entries exist."
            ),
            "why": f"Cold-start guard active (< 5 core rows in {period_str}).",
            "action_label": "Add Transaction",
            "action_route": "add_transaction",
            "filter": None,
            "payload": {"core_tx_count": len(period_core_rows), "period": period_str},
        })
    else:
        # 1. Custom budget overages / near-limit watches
        for cat, limit in sorted(budget_map.items(), key=lambda kv: -kv[1]):
            spent = period_cat_totals.get(cat, ZERO)
            pct = float(_q((spent / limit) * Decimal("100"))) if limit > ZERO else 0.0
            if pct >= 100.0:
                over_amt = _q(spent - limit)
                alerts_pool.append({
                    "id": f"budget_over:{period_str}:{cat}",
                    "severity": "critical",
                    "title": f"{cat} budget exceeded",
                    "message": f"Spent {_fmt_bdt(spent)} vs {_fmt_bdt(limit)} limit ({pct:.0f}%, over by {_fmt_bdt(over_amt)}).",
                    "why": f"Core {cat} spending crossed 100% of your active monthly budget cap.",
                    "action_label": "See Top Overspend",
                    "action_route": "transactions",
                    "filter": {"category": cat, "type": "expense"},
                    "payload": {"category": cat, "spent": float(spent), "limit": float(limit), "pct": pct},
                })
            elif pct >= 80.0:
                rem_amt = _q(limit - spent)
                alerts_pool.append({
                    "id": f"budget_watch:{period_str}:{cat}",
                    "severity": "watch",
                    "title": f"{cat} nearing budget limit",
                    "message": f"Used {pct:.0f}% ({_fmt_bdt(spent)} / {_fmt_bdt(limit)}). {_fmt_bdt(rem_amt)} left.",
                    "why": f"{cat} spend reached ≥80% of your monthly limit.",
                    "action_label": "View Spending",
                    "action_route": "transactions",
                    "filter": {"category": cat, "type": "expense"},
                    "payload": {"category": cat, "spent": float(spent), "limit": float(limit), "pct": pct},
                })

        # 2. Projected / Deficit overspend alert
        if active_income > ZERO and active_net < ZERO:
            alerts_pool.append({
                "id": f"deficit:{period_str}:{norm_scope}",
                "severity": "critical",
                "title": "Spending exceeded income this month",
                "message": f"Deficit of {_fmt_bdt(abs(active_net))} ({_fmt_bdt(active_expense)} spent vs {_fmt_bdt(active_income)} income).",
                "why": f"Exact {'Core' if norm_scope == 'core' else 'All Flows'} net balance is negative.",
                "action_label": "Review Expenses",
                "action_route": "transactions",
                "filter": {"type": "expense"},
                "payload": {"income": float(active_income), "expense": float(active_expense), "net": float(active_net)},
            })
        elif not is_final and active_income > ZERO and projected_spend > active_income:
            overshoot = _q(projected_spend - active_income)
            alerts_pool.append({
                "id": f"projected_over:{period_str}:{norm_scope}",
                "severity": "critical",
                "title": "Projected spend exceeds income",
                "message": f"On pace for {_fmt_bdt(projected_spend)} — {_fmt_bdt(overshoot)} above your {_fmt_bdt(active_income)} income.",
                "why": f"Actual ({_fmt_bdt(active_expense)}) + unpaid fixed ({_fmt_bdt(unpaid_fixed_bills)}) + burn ({_fmt_bdt(daily_variable_burn)}/d × {remaining_days}d).",
                "action_label": "Adjust Budget",
                "action_route": "budgets",
                "filter": None,
                "payload": {"projected": float(projected_spend), "income": float(active_income), "overshoot": float(overshoot)},
            })
        elif active_income > ZERO and savings_rate_pct < 10.0:
            alerts_pool.append({
                "id": f"low_savings:{period_str}:{norm_scope}",
                "severity": "watch",
                "title": f"Tight savings margin ({savings_rate_pct:.1f}%)",
                "message": f"Net savings is {_fmt_bdt(active_net)} on {_fmt_bdt(active_income)} income.",
                "why": f"Savings rate fell below 10% across {len(period_core_rows)} {'core' if norm_scope == 'core' else 'total'} entries.",
                "action_label": "Open Budgets",
                "action_route": "budgets",
                "filter": None,
                "payload": {"savings_rate_pct": savings_rate_pct, "net": float(active_net), "income": float(active_income)},
            })
        elif active_income > ZERO and savings_rate_pct >= 20.0:
            alerts_pool.append({
                "id": f"strong_savings:{period_str}:{norm_scope}",
                "severity": "win",
                "title": f"Healthy {savings_rate_pct:.1f}% savings rate",
                "message": f"You saved {_fmt_bdt(active_net)} so far — beating the 20% guideline.",
                "why": f"Net savings ÷ income is {savings_rate_pct:.1f}% on {'Core' if norm_scope == 'core' else 'All Flows'}.",
                "action_label": "Add to Goal",
                "action_route": "goals",
                "filter": None,
                "payload": {"savings_rate_pct": savings_rate_pct, "net": float(active_net)},
            })

        # 3. Category spikes (pure Python stats)
        for sp in category_spikes[:2]:
            alerts_pool.append({
                "id": f"spike:{period_str}:{sp['category']}",
                "severity": "watch",
                "title": f"{sp['category']} spiked {sp['ratio']:.2f}× usual",
                "message": f"{_fmt_bdt(_d(sp['current_amount']))} vs {_fmt_bdt(_d(sp['baseline_median']))} trailing median (+{_fmt_bdt(_d(sp['delta']))}).",
                "why": f"Detected via {sp['method']}" + (f" (z={sp['modified_z']})" if sp["modified_z"] is not None else "") + ".",
                "action_label": "See Top Overspend",
                "action_route": "transactions",
                "filter": {"category": sp["category"], "type": "expense"},
                "payload": sp,
            })

        # 4. Unusual single-day spike
        if unusual_day_spike:
            tips_list.append({
                "id": f"day_spike:{unusual_day_spike['date']}",
                "title": f"Peak spending day: {unusual_day_spike['date']}",
                "message": f"{_fmt_bdt(_d(unusual_day_spike['amount']))} spent in one day (median entry: {_fmt_bdt(_d(unusual_day_spike['median_tx']))}).",
                "action_label": "Review Transactions",
                "action_route": "transactions",
                "filter": None,
            })

    # 5. Debt (dhar) pressure
    if total_borrowed > ZERO or total_lent > ZERO:
        if total_borrowed > total_lent:
            alerts_pool.append({
                "id": f"debt_pressure:{period_str}",
                "severity": "watch",
                "title": f"Open debt pressure: {_fmt_bdt(total_borrowed)} borrowed",
                "message": f"You owe {_fmt_bdt(total_borrowed)} and are owed {_fmt_bdt(total_lent)} (net {_fmt_bdt(net_loan)}).",
                "why": "Unsettled loan entries show more borrowed than lent.",
                "action_label": "Open Loans",
                "action_route": "loans",
                "filter": None,
                "payload": {"lent": float(total_lent), "borrowed": float(total_borrowed), "net": float(net_loan)},
            })
        else:
            tips_list.append({
                "id": f"loans_summary:{period_str}",
                "title": f"Open loans: {_fmt_bdt(total_lent)} lent",
                "message": f"Net loan position is +{_fmt_bdt(net_loan)} ({_fmt_bdt(total_borrowed)} borrowed).",
                "action_label": "Open Loans",
                "action_route": "loans",
                "filter": None,
            })

    # 6. Data quality / review queue nudge (actionable & real)
    if needs_review_count > 0:
        alerts_pool.append({
            "id": f"review_queue:{period_str}",
            "severity": "watch",
            "title": f"{needs_review_count} transaction{'s' if needs_review_count != 1 else ''} need review",
            "message": "Automated SMS entries had uncertain wallets or categories. Confirm them in one tap.",
            "why": f"{needs_review_count} row(s) flagged `needs_review` in {period_str}.",
            "action_label": "Review Now",
            "action_route": "transactions",
            "filter": {"review_only": True},
            "payload": {"needs_review_count": needs_review_count},
        })

    if missing_wallet_count > 0:
        tips_list.append({
            "id": f"missing_wallets:{period_str}",
            "title": f"{missing_wallet_count} entries have no wallet tag",
            "message": "Legacy imported transactions remain counted in totals; wallet balances stay untouched.",
            "action_label": "Open Wallets",
            "action_route": "wallets",
            "filter": None,
        })

    # 7. Goal progress tip (exact ৳ values)
    if goal_summary:
        tips_list.append({
            "id": f"goal_progress:{period_str}",
            "title": goal_summary["title"],
            "message": f"Progress: {_fmt_bdt(_d(goal_summary['current']))} / {_fmt_bdt(_d(goal_summary['target']))} ({goal_summary['pct']:.1f}%).",
            "action_label": "Add to Goal",
            "action_route": "goals",
            "filter": None,
        })

    # Calm all-clear fallback when nothing needs attention
    if not alerts_pool:
        alerts_pool.append({
            "id": f"all_clear:{period_str}:{norm_scope}",
            "severity": "win",
            "title": "All clear this month",
            "message": "No budget breaches, anomalies, or review bottlenecks detected in your data.",
            "why": f"Evaluated {len(active_rows)} transaction(s) for {period_str}.",
            "action_label": "View Budgets",
            "action_route": "budgets",
            "filter": None,
            "payload": {"period": period_str, "tx_count": len(active_rows)},
        })

    alerts_pool.sort(key=lambda a: _SEVERITY_ORDER.get(a["severity"], 9))
    active_alerts = alerts_pool[:3]
    more_alerts = alerts_pool[3:]

    return {
        "period": period_str,
        "scope": norm_scope,
        "days_in_month": days_in_month,
        "elapsed_days": elapsed_days,
        "remaining_days": remaining_days,
        "is_final": is_final,
        "cold_start": cold_start,
        "metrics": {
            "income_ref": float(active_income),
            "total_spent": float(active_expense),
            "net_savings": float(active_net),
            "savings_rate_pct": savings_rate_pct,
            "projected_spend": float(projected_spend),
            "projected_label": "Final Spend" if is_final else "Projected Spend",
            "unpaid_fixed_bills": float(unpaid_fixed_bills),
            "daily_variable_burn": float(daily_variable_burn),
            "custom_budgets_set": len(budget_map),
        },
        "core": {
            "income": float(core_income),
            "expense": float(core_expense),
            "net_savings": float(core_net),
            "tx_count": len(period_core_rows),
        },
        "all_flows": {
            "income": float(all_income),
            "expense": float(all_expense),
            "net_savings": float(all_net),
            "tx_count": len(period_all_rows),
            "excluded_in_amount": float(excluded_in),
            "excluded_out_amount": float(excluded_out),
            "excluded_count": len(period_excl_rows),
        },
        "mom_deltas": mom_deltas,
        "safe_to_spend": safe_to_spend,
        "reference_50_30_20": reference_50_30_20,
        "active_alerts": active_alerts,
        "more_alerts": more_alerts,
        "alert_count": sum(1 for a in alerts_pool if a["severity"] in ("critical", "watch")),
        "tips": tips_list,
        "seasonal_radar": {
            "tag": "Separate / Earmarked",
            "warnings": periodic_warnings[:4],
            "current_period_events": earmarked_activity[:6],
        },
        "loans_pressure": {
            "lent": float(total_lent),
            "borrowed": float(total_borrowed),
            "net": float(net_loan),
            "open_count": len(open_loans),
        },
        "goal_progress": goal_summary,
        "data_quality": data_quality,
    }
