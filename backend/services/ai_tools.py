"""
ai_tools.py — Native Tool-Calling Definitions & User-Scoped Handlers for Money Manager AI.

Safety invariants:
- Read tools strictly filter by `current_user.id` and use pure-Python `Decimal` math via
  `services.insights_service` and `ml.adaptive_budget` (zero LLM arithmetic).
- Proposal tools NEVER write to the database; they only construct `pending_actions`
  preview objects that require explicit 1-tap `POST /api/ai/actions/confirm`.
- Legacy rows with `wallet_id IS NULL` are handled cleanly across all tools.
"""
from __future__ import annotations

import calendar
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any, Dict, List, Optional, Tuple
import uuid

from sqlalchemy.orm import Session

from ml.adaptive_budget import classify_transaction, compute_adaptive_budget_plan
from models import Bill, CategoryBudget, ExpectedPeriodicEvent, Goal, LoanEntry, Transaction, User, Wallet
from services.insights_service import compute_insights

TWO_DP = Decimal("0.01")
ZERO = Decimal("0.00")


def _d(val: Any) -> Decimal:
    if isinstance(val, Decimal):
        return val if val.is_finite() else ZERO
    try:
        dec = Decimal(str(val if val is not None else "0"))
        return dec if dec.is_finite() else ZERO
    except (InvalidOperation, ValueError, TypeError):
        return ZERO


def _q(val: Decimal) -> Decimal:
    return val.quantize(TWO_DP, rounding=ROUND_HALF_UP)


def _period_parts(period: Optional[str], ref_date: date) -> Tuple[int, int, str]:
    if period and len(str(period).strip()) >= 7 and str(period).strip()[4] == "-":
        try:
            y = int(str(period).strip()[:4])
            m = int(str(period).strip()[5:7])
            if 2000 <= y <= 2100 and 1 <= m <= 12:
                return y, m, f"{y:04d}-{m:02d}"
        except ValueError:
            pass
    return ref_date.year, ref_date.month, f"{ref_date.year:04d}-{ref_date.month:02d}"


OPENAI_TOOL_SCHEMAS: List[Dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_financial_snapshot",
            "description": "Read exact Decimal-computed snapshot for a month: net balance, core income vs excluded earmarked/debt totals, core expenses, net savings, calendar days_left, active budgets, daily_safe_limit, and wallet summary.",
            "parameters": {
                "type": "object",
                "properties": {
                    "period": {"type": "string", "description": "Optional YYYY-MM period (defaults to current month)."},
                    "scope": {"type": "string", "enum": ["core", "all"], "default": "core"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_open_bills_and_loans",
            "description": "Read all unpaid bills and open lent/borrowed loan entries for the current user.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_adaptive_budget_and_alerts",
            "description": "Read adaptive budget draft, seasonal/earmarked periodic warnings, needs_review_count, and missing_wallet_count.",
            "parameters": {
                "type": "object",
                "properties": {
                    "period": {"type": "string", "description": "Optional YYYY-MM period."},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_pending_review_items",
            "description": "Fetch 3-5 SMS needs_review or untagged (wallet_id NULL / Other) transactions for lazy in-chat cleanup.",
            "parameters": {
                "type": "object",
                "properties": {
                    "limit": {"type": "integer", "minimum": 1, "maximum": 10, "default": 5},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_add_transactions",
            "description": "Create a preview card (NO DB write) to add 1 or more expense/income transactions.",
            "parameters": {
                "type": "object",
                "properties": {
                    "items": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "entry_kind": {"type": "string", "enum": ["expense", "income"]},
                                "amount": {"type": "number"},
                                "category": {"type": "string"},
                                "wallet_id": {"type": ["integer", "null"]},
                                "date": {"type": "string", "description": "YYYY-MM-DD"},
                                "note": {"type": "string"},
                            },
                            "required": ["entry_kind", "amount", "category"],
                        },
                    }
                },
                "required": ["items"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_add_loan",
            "description": "Create a preview card (NO DB write) to record a lent or borrowed loan (dhar).",
            "parameters": {
                "type": "object",
                "properties": {
                    "person": {"type": "string"},
                    "direction": {"type": "string", "enum": ["lent", "borrowed"]},
                    "amount": {"type": "number"},
                    "note": {"type": "string"},
                },
                "required": ["person", "direction", "amount"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_budget_plan",
            "description": (
                "Create a preview card (NO DB write) for a monthly category budget plan. "
                "MUST include non-empty `allocations` array of {category, amount} objects summing <= total_budget - buffer. "
                "Example: allocations=[{\"category\":\"Food\",\"amount\":2250},{\"category\":\"Transport\",\"amount\":900},{\"category\":\"Utilities\",\"amount\":675},{\"category\":\"Personal\",\"amount\":675}] for total_budget=5000, buffer=500."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "month": {"type": "string", "description": "YYYY-MM"},
                    "total_budget": {"type": "number"},
                    "allocations": {
                        "type": "array",
                        "minItems": 1,
                        "description": "REQUIRED non-empty list of category caps, e.g. [{\"category\":\"Food\",\"amount\":2250},{\"category\":\"Transport\",\"amount\":900}].",
                        "items": {
                            "type": "object",
                            "properties": {
                                "category": {"type": "string"},
                                "amount": {"type": "number"},
                            },
                            "required": ["category", "amount"],
                        },
                    },
                    "buffer": {"type": "number"},
                    "daily_safe_limit": {"type": "number"},
                    "notes": {"type": "string"},
                },
                "required": ["month", "total_budget", "allocations", "buffer", "daily_safe_limit"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_mark_bill_paid",
            "description": "Create a preview card (NO DB write) to mark an unpaid bill as paid.",
            "parameters": {
                "type": "object",
                "properties": {
                    "bill_id": {"type": "integer"},
                    "amount": {"type": "number"},
                    "wallet_id": {"type": ["integer", "null"]},
                    "note": {"type": "string"},
                },
                "required": ["bill_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_classify_items",
            "description": "Create a preview card (NO DB write) to reclassify/tag pending review or untagged transactions.",
            "parameters": {
                "type": "object",
                "properties": {
                    "updates": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "tx_id": {"type": "integer"},
                                "category": {"type": "string"},
                                "flow_class": {"type": "string", "enum": ["base_recurring", "irregular_one_off", "earmarked_pass_through", "debt_or_transfer"]},
                                "wallet_id": {"type": ["integer", "null"]},
                                "review_status": {"type": "string", "default": "ok"},
                            },
                            "required": ["tx_id"],
                        },
                    }
                },
                "required": ["updates"],
            },
        },
    },
]


# ── Read Tool Implementations (User-Scoped, Decimal-Exact) ───────────────────

def tool_get_financial_snapshot(
    db: Session,
    user: User,
    ref_date: date,
    period: Optional[str] = None,
    scope: str = "core",
) -> Dict[str, Any]:
    y, m, period_str = _period_parts(period, ref_date)
    norm_scope = "all" if str(scope or "core").lower() == "all" else "core"

    txs = db.query(Transaction).filter(Transaction.user_id == user.id).all()
    budgets = db.query(CategoryBudget).filter(CategoryBudget.user_id == user.id).all()
    bills = db.query(Bill).filter(Bill.user_id == user.id).all()
    loans = db.query(LoanEntry).filter(LoanEntry.user_id == user.id).all()
    goals = db.query(Goal).filter(Goal.user_id == user.id).order_by(Goal.created_at.desc()).all()
    manual_events = db.query(ExpectedPeriodicEvent).filter(
        ExpectedPeriodicEvent.user_id == user.id,
        ExpectedPeriodicEvent.is_active == True,
    ).all()
    wallets = db.query(Wallet).filter(Wallet.user_id == user.id).order_by(Wallet.id.asc()).all()

    ins = compute_insights(
        transactions=txs,
        period=period_str,
        scope=norm_scope,
        ref_date=ref_date,
        category_budgets=budgets,
        bills=bills,
        loans=loans,
        goals=goals,
        manual_events=manual_events,
        monthly_base_income_hint=getattr(user, "monthly_base_income_hint", None),
        user_monthly_income=getattr(user, "monthly_income", None),
        user_target_savings_goal=getattr(user, "target_savings_goal", None),
    )

    total_inc_all = _q(sum((_d(t.amount) for t in txs if t.type == "income"), ZERO))
    total_exp_all = _q(sum((_d(t.amount) for t in txs if t.type == "expense"), ZERO))
    net_balance_all = _q(total_inc_all - total_exp_all)

    days_in_month = calendar.monthrange(y, m)[1]
    if (y, m) == (ref_date.year, ref_date.month):
        days_left = max(1, days_in_month - ref_date.day + 1)
    elif (y, m) < (ref_date.year, ref_date.month):
        days_left = 0
    else:
        days_left = days_in_month

    period_budgets = [
        {"category": b.category, "monthly_limit": float(_q(_d(b.monthly_limit)))}
        for b in budgets
        if b.month == m and b.year == y
    ]
    unpaid_bills_total = _q(sum((_d(b.amount) for b in bills if not b.is_paid), ZERO))

    cat_totals: Dict[str, Decimal] = {}
    for t in txs:
        if t.type != "expense" or not t.date:
            continue
        td = t.date.date() if isinstance(t.date, datetime) else t.date
        if td.year != y or td.month != m:
            continue
        if norm_scope == "core":
            cls = classify_transaction(
                tx_type=t.type,
                amount=float(t.amount or 0.0),
                category=t.category or "Other",
                note=t.note or "",
                existing_flow_class=t.flow_class,
                existing_bucket=t.budget_bucket,
                existing_review_status=t.review_status,
            )
            if cls["flow_class"] in ("earmarked_pass_through", "debt_or_transfer"):
                continue
        ckey = (t.category or "Other").strip() or "Other"
        cat_totals[ckey] = cat_totals.get(ckey, ZERO) + _q(_d(t.amount))
    top_cats = [
        {"category": k, "amount": float(_q(v))}
        for k, v in sorted(cat_totals.items(), key=lambda kv: -kv[1])[:5]
    ]

    return {
        "period": period_str,
        "scope": norm_scope,
        "as_of_date": ref_date.strftime("%Y-%m-%d"),
        "days_in_month": days_in_month,
        "days_left": days_left,
        "net_balance": float(net_balance_all),
        "core_income": ins["core"]["income"],
        "core_expenses": ins["core"]["expense"],
        "core_net_savings": ins["core"]["net_savings"],
        "excluded_in_amount": ins["all_flows"]["excluded_in_amount"],
        "excluded_out_amount": ins["all_flows"]["excluded_out_amount"],
        "all_flows_income": ins["all_flows"]["income"],
        "all_flows_expenses": ins["all_flows"]["expense"],
        "daily_safe_limit": ins["safe_to_spend"]["daily_limit"] if ins["safe_to_spend"]["available"] else 0.0,
        "unpaid_bills_total": float(unpaid_bills_total),
        "active_budgets": period_budgets,
        "top_categories": top_cats,
        "wallets": [{"id": w.id, "name": w.name, "type": w.type, "balance": float(_q(_d(w.balance)))} for w in wallets],
        "missing_wallet_count": ins["data_quality"]["missing_wallet_count"],
        "needs_review_count": ins["data_quality"]["needs_review_count"],
        "seasonal_warnings": ins["seasonal_radar"]["warnings"][:3],
    }


def tool_get_open_bills_and_loans(db: Session, user: User) -> Dict[str, Any]:
    bills = (
        db.query(Bill)
        .filter(Bill.user_id == user.id, Bill.is_paid == False)
        .order_by(Bill.due_date.asc())
        .all()
    )
    loans = (
        db.query(LoanEntry)
        .filter(LoanEntry.user_id == user.id, LoanEntry.is_settled == False)
        .order_by(LoanEntry.date.desc())
        .all()
    )
    lent_total = _q(sum((_d(l.amount) for l in loans if l.type == "lent"), ZERO))
    borrowed_total = _q(sum((_d(l.amount) for l in loans if l.type == "borrowed"), ZERO))
    return {
        "unpaid_bills": [
            {
                "id": b.id,
                "title": b.title,
                "amount": float(_q(_d(b.amount))),
                "due_date": b.due_date.strftime("%Y-%m-%d") if b.due_date else None,
                "category": b.category or "Utilities",
            }
            for b in bills
        ],
        "unpaid_bills_total": float(_q(sum((_d(b.amount) for b in bills), ZERO))),
        "open_loans": [
            {
                "id": l.id,
                "person_name": l.person_name,
                "direction": l.type,
                "amount": float(_q(_d(l.amount))),
                "date": l.date.strftime("%Y-%m-%d") if l.date else None,
                "note": l.note,
            }
            for l in loans
        ],
        "loans_lent_total": float(lent_total),
        "loans_borrowed_total": float(borrowed_total),
        "loans_net": float(_q(lent_total - borrowed_total)),
    }


def tool_get_adaptive_budget_and_alerts(
    db: Session,
    user: User,
    ref_date: date,
    period: Optional[str] = None,
) -> Dict[str, Any]:
    y, m, period_str = _period_parts(period, ref_date)
    txs = db.query(Transaction).filter(Transaction.user_id == user.id).all()
    manual_events = db.query(ExpectedPeriodicEvent).filter(
        ExpectedPeriodicEvent.user_id == user.id,
        ExpectedPeriodicEvent.is_active == True,
    ).all()
    plan = compute_adaptive_budget_plan(
        transactions=txs,
        monthly_base_income_hint=getattr(user, "monthly_base_income_hint", None),
        target_month=m,
        target_year=y,
        manual_events=manual_events,
        ref_date=ref_date,
    )
    needs_review_count = sum(
        1 for t in txs if getattr(t, "review_status", None) == "needs_review"
    )
    missing_wallet_count = sum(1 for t in txs if getattr(t, "wallet_id", None) is None)
    return {
        "period": period_str,
        "core_income_base": plan["core_income_base"],
        "learning_stage": plan["learning_stage"],
        "adaptive_draft": plan["adaptive_draft"][:8],
        "buffer_amount": plan["buffer_amount"],
        "target_savings_amount": plan["target_savings_amount"],
        "periodic_warnings": plan["periodic_warnings"][:4],
        "needs_review_count": needs_review_count,
        "missing_wallet_count": missing_wallet_count,
    }


def tool_get_pending_review_items(
    db: Session,
    user: User,
    limit: int = 5,
) -> Dict[str, Any]:
    lim = max(1, min(int(limit or 5), 10))
    rows = (
        db.query(Transaction)
        .filter(Transaction.user_id == user.id)
        .order_by(Transaction.date.desc())
        .all()
    )
    flagged = [
        t for t in rows
        if (getattr(t, "review_status", None) == "needs_review")
        or (t.wallet_id is None)
        or ((t.category or "").strip().lower() == "other")
    ]
    items = []
    for t in flagged[:lim]:
        cls = classify_transaction(
            tx_type=t.type,
            amount=float(t.amount or 0.0),
            category=t.category or "Other",
            note=t.note or "",
            existing_flow_class=t.flow_class,
            existing_bucket=t.budget_bucket,
            existing_review_status=t.review_status,
        )
        items.append({
            "tx_id": t.id,
            "date": t.date.strftime("%Y-%m-%d") if t.date else "",
            "type": t.type,
            "amount": float(_q(_d(t.amount))),
            "category": t.category or "Other",
            "wallet_id": t.wallet_id,
            "note": (t.note or "")[:80],
            "review_status": t.review_status or "ok",
            "suggested_flow_class": cls["flow_class"],
            "reason": "needs_review" if t.review_status == "needs_review" else ("missing_wallet" if t.wallet_id is None else "category_other"),
        })
    return {"items": items, "total_flagged": len(flagged)}


# ── Pure-Python What-If Math Helper (Used by Mode 3 & Tests) ────────────────

def compute_what_if_impact(
    snapshot: Dict[str, Any],
    purchase_amount: float,
) -> Dict[str, Any]:
    """Compute exact before/after daily_safe_limit in Core scope with Decimal precision."""
    amt = _q(_d(purchase_amount))
    days_left = max(1, int(snapshot.get("days_left") or 1))
    core_income = _q(_d(snapshot.get("core_income", 0)))
    core_expenses = _q(_d(snapshot.get("core_expenses", 0)))
    unpaid_bills = _q(_d(snapshot.get("unpaid_bills_total", 0)))

    remaining_before = _q(core_income - core_expenses - unpaid_bills)
    remaining_after = _q(remaining_before - amt)
    daily_before = _q(max(ZERO, remaining_before) / Decimal(days_left))
    daily_after = _q(max(ZERO, remaining_after) / Decimal(days_left))
    return {
        "purchase_amount": float(amt),
        "days_left": days_left,
        "core_remaining_before": float(remaining_before),
        "core_remaining_after": float(remaining_after),
        "daily_safe_before": float(daily_before),
        "daily_safe_after": float(daily_after),
        "unpaid_bills_total": float(unpaid_bills),
        "seasonal_warnings": snapshot.get("seasonal_warnings", []),
        "affordable": remaining_after >= ZERO,
    }


# ── Tool Dispatcher (Read + Proposal-Only; ZERO DB Writes) ───────────────────

def execute_tool_call(
    name: str,
    args: Dict[str, Any],
    db: Session,
    user: User,
    ref_date: date,
) -> Tuple[Dict[str, Any], Optional[Dict[str, Any]]]:
    """
    Execute one tool call strictly scoped to `user.id`.
    Returns `(tool_result_dict, pending_action_or_None)`.
    """
    args = args or {}

    # Read tools
    if name == "get_financial_snapshot":
        res = tool_get_financial_snapshot(db, user, ref_date, period=args.get("period"), scope=args.get("scope", "core"))
        return res, None
    if name == "get_open_bills_and_loans":
        return tool_get_open_bills_and_loans(db, user), None
    if name == "get_adaptive_budget_and_alerts":
        return tool_get_adaptive_budget_and_alerts(db, user, ref_date, period=args.get("period")), None
    if name == "get_pending_review_items":
        try:
            lim = int(args.get("limit") or 5)
        except (ValueError, TypeError):
            lim = 5
        return tool_get_pending_review_items(db, user, limit=lim), None

    # Proposal-only tools (NO DB writes)
    if name == "propose_add_transactions":
        raw_items = args.get("items") or []
        norm_items: List[Dict[str, Any]] = []
        default_date = ref_date.strftime("%Y-%m-%d")
        for idx, it in enumerate(raw_items, start=1):
            if not isinstance(it, dict):
                continue
            amt = _q(_d(it.get("amount")))
            if amt <= ZERO:
                continue
            kind = "income" if str(it.get("entry_kind") or "expense").lower() == "income" else "expense"
            cat = str(it.get("category") or "Other").strip() or "Other"
            note = str(it.get("note") or "").strip()[:120] or None
            cls = classify_transaction(tx_type=kind, amount=float(amt), category=cat, note=note or "")
            norm_items.append({
                "temp_id": f"txp-{idx}-{uuid.uuid4().hex[:6]}",
                "entry_kind": kind,
                "amount": float(amt),
                "category": cat,
                "wallet_id": int(it["wallet_id"]) if isinstance(it.get("wallet_id"), int) else None,
                "date": str(it.get("date") or default_date)[:10],
                "note": note,
                "flow_class": cls["flow_class"],
                "budget_bucket": cls["budget_bucket"],
            })
        if not norm_items:
            return {"status": "rejected", "reason": "no_valid_positive_items"}, None
        action = {
            "id": f"act_{uuid.uuid4().hex[:10]}",
            "type": "batch_entries",
            "title": "Confirm Transactions",
            "idempotency_key": f"ai-{uuid.uuid4().hex[:16]}",
            "items": norm_items,
        }
        return {"status": "proposed", "count": len(norm_items), "action_id": action["id"]}, action

    if name == "propose_add_loan":
        amt = _q(_d(args.get("amount")))
        person = str(args.get("person") or "").strip()[:60]
        direction = str(args.get("direction") or "").strip().lower()
        if amt <= ZERO or not person or direction not in ("lent", "borrowed"):
            return {"status": "rejected", "reason": "invalid_loan_fields"}, None
        action = {
            "id": f"act_{uuid.uuid4().hex[:10]}",
            "type": "batch_entries",
            "title": "Confirm Loan Entry",
            "idempotency_key": f"ai-{uuid.uuid4().hex[:16]}",
            "items": [{
                "temp_id": f"lnp-1-{uuid.uuid4().hex[:6]}",
                "entry_kind": "loan",
                "amount": float(amt),
                "category": "Loan/Dhar",
                "person_name": person,
                "loan_direction": direction,
                "date": ref_date.strftime("%Y-%m-%d"),
                "note": str(args.get("note") or "").strip()[:120] or None,
                "flow_class": "debt_or_transfer",
                "budget_bucket": "debt_transfer",
            }],
        }
        return {"status": "proposed", "action_id": action["id"]}, action

    if name == "propose_budget_plan":
        y, m, month_str = _period_parts(args.get("month"), ref_date)
        total = _q(_d(args.get("total_budget")))
        buffer_amt = _q(max(ZERO, _d(args.get("buffer"))))
        if total <= ZERO:
            return {"status": "rejected", "reason": "total_budget_must_be_positive"}, None
        if buffer_amt >= total:
            buffer_amt = _q(total * Decimal("0.10"))

        spendable = _q(total - buffer_amt)
        raw_allocs = args.get("allocations")
        allocs: List[Dict[str, Any]] = []
        alloc_sum = ZERO

        # Accept dict format {"Food": 2500} OR list format [{"category": "Food", "amount"|"limit": 2500}]
        if isinstance(raw_allocs, dict):
            for k, v in raw_allocs.items():
                cat = str(k or "").strip()
                a = _q(_d(v))
                if not cat or a <= ZERO:
                    continue
                allocs.append({"category": cat, "amount": float(a)})
                alloc_sum += a
        elif isinstance(raw_allocs, list):
            for row in raw_allocs:
                if not isinstance(row, dict):
                    continue
                cat = str(row.get("category") or row.get("name") or "").strip()
                raw_num = row.get("amount") if row.get("amount") is not None else row.get("limit")
                if raw_num is None:
                    raw_num = row.get("monthly_limit")
                a = _q(_d(raw_num))
                if not cat or a <= ZERO:
                    continue
                allocs.append({"category": cat, "amount": float(a)})
                alloc_sum += a

        # Deterministic student auto-fill fallback when allocations are empty/missing
        auto_filled = False
        if not allocs:
            auto_filled = True
            default_split: List[Tuple[str, Decimal]] = [
                ("Food", Decimal("0.50")),
                ("Transport", Decimal("0.20")),
                ("Utilities", Decimal("0.15")),
                ("Personal", Decimal("0.15")),
            ]
            # Check unpaid bills to prioritize Utilities if present
            unpaid_bills = db.query(Bill).filter(Bill.user_id == user.id, Bill.is_paid == False).all()
            unpaid_total = _q(sum((_d(b.amount) for b in unpaid_bills), ZERO))
            if ZERO < unpaid_total < spendable:
                util_share = min(Decimal("0.40"), (unpaid_total / spendable).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
                rem_share = Decimal("1.00") - util_share
                default_split = [
                    ("Food", (rem_share * Decimal("0.58")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
                    ("Transport", (rem_share * Decimal("0.22")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
                    ("Utilities", util_share),
                    ("Personal", max(Decimal("0.01"), Decimal("1.00") - util_share - (rem_share * Decimal("0.58")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) - (rem_share * Decimal("0.22")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))),
                ]

            running = ZERO
            for idx, (cat, share) in enumerate(default_split):
                if idx == len(default_split) - 1:
                    amt = _q(max(ZERO, spendable - running))
                else:
                    amt = _q(spendable * share)
                if amt > ZERO:
                    allocs.append({"category": cat, "amount": float(amt)})
                    running += amt
            alloc_sum = running

        # Guard invariant: sum(allocations) + buffer <= total_budget
        if alloc_sum > spendable:
            scale = spendable / alloc_sum if alloc_sum > ZERO and spendable > ZERO else ZERO
            if scale <= ZERO:
                return {"status": "rejected", "reason": "allocations_plus_buffer_exceed_total"}, None
            scaled: List[Dict[str, Any]] = []
            running = ZERO
            for idx, row in enumerate(allocs):
                if idx == len(allocs) - 1:
                    sa = _q(max(ZERO, spendable - running))
                else:
                    sa = _q(_d(row["amount"]) * scale)
                if sa > ZERO:
                    scaled.append({"category": row["category"], "amount": float(sa)})
                    running += sa
            allocs = scaled
            alloc_sum = running

        days_in_m = calendar.monthrange(y, m)[1]
        days_left = max(1, days_in_m - ref_date.day + 1) if (y, m) == (ref_date.year, ref_date.month) else days_in_m
        daily_safe = _q(spendable / Decimal(days_left)) if spendable > ZERO else ZERO

        default_note = "Auto-balanced student split across Food, Transport, Utilities & Personal." if auto_filled else ""
        action = {
            "id": f"act_{uuid.uuid4().hex[:10]}",
            "type": "budget_plan",
            "title": f"Budget Plan · {month_str}",
            "idempotency_key": f"ai-{uuid.uuid4().hex[:16]}",
            "month": month_str,
            "year": y,
            "month_num": m,
            "total_budget": float(total),
            "allocations": allocs,
            "allocated_sum": float(_q(alloc_sum)),
            "buffer": float(buffer_amt),
            "daily_safe_limit": float(daily_safe),
            "days_left": days_left,
            "notes": str(args.get("notes") or default_note).strip()[:240],
        }
        return {"status": "proposed", "action_id": action["id"], "daily_safe_limit": float(daily_safe)}, action

    if name == "propose_mark_bill_paid":
        bill_id = args.get("bill_id")
        try:
            bill_id_int = int(bill_id) if bill_id is not None and str(bill_id).strip().isdigit() else None
        except (ValueError, TypeError):
            bill_id_int = None
        if bill_id_int is None:
            return {"status": "rejected", "reason": "invalid_bill_id"}, None
        bill = db.query(Bill).filter(Bill.id == bill_id_int, Bill.user_id == user.id).first()
        if not bill:
            return {"status": "rejected", "reason": "bill_not_found"}, None
        amt = _q(_d(args.get("amount") if args.get("amount") is not None else bill.amount))
        action = {
            "id": f"act_{uuid.uuid4().hex[:10]}",
            "type": "mark_bill_paid",
            "title": f"Mark Bill Paid: {bill.title}",
            "idempotency_key": f"ai-{uuid.uuid4().hex[:16]}",
            "bill_id": bill.id,
            "bill_title": bill.title,
            "amount": float(amt),
            "wallet_id": int(args["wallet_id"]) if isinstance(args.get("wallet_id"), int) else None,
            "note": str(args.get("note") or f"Paid Bill: {bill.title}").strip()[:120],
        }
        return {"status": "proposed", "action_id": action["id"]}, action

    if name == "propose_classify_items":
        updates = []
        for u in (args.get("updates") or []):
            if not isinstance(u, dict) or not isinstance(u.get("tx_id"), int):
                continue
            tx = db.query(Transaction).filter(Transaction.id == u["tx_id"], Transaction.user_id == user.id).first()
            if not tx:
                continue
            updates.append({
                "tx_id": tx.id,
                "current_category": tx.category,
                "amount": float(_q(_d(tx.amount))),
                "note": (tx.note or "")[:60],
                "category": str(u["category"]).strip() if u.get("category") else tx.category,
                "flow_class": u.get("flow_class"),
                "wallet_id": int(u["wallet_id"]) if isinstance(u.get("wallet_id"), int) else None,
                "review_status": "ok",
            })
        if not updates:
            return {"status": "rejected", "reason": "no_matching_owned_transactions"}, None
        action = {
            "id": f"act_{uuid.uuid4().hex[:10]}",
            "type": "classify_items",
            "title": "Confirm Entry Tags",
            "idempotency_key": f"ai-{uuid.uuid4().hex[:16]}",
            "updates": updates,
        }
        return {"status": "proposed", "count": len(updates), "action_id": action["id"]}, action

    return {"status": "error", "reason": f"unknown_tool:{name}"}, None
