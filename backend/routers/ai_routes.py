"""
ai_routes.py — Google Gemini AI integration for Money Manager AI.
Provides:
  - POST /api/ai/chat
  - POST /api/ai/parse-transaction
All endpoints require JWT authentication via `get_current_user` and strictly
scope SQLAlchemy queries to `current_user.id`.
"""

from datetime import date, datetime, timedelta, timezone
import base64
import json
import os
from pathlib import Path
import re
import time
from typing import Any, Dict, List, Literal, Optional, Tuple
import uuid

from dotenv import load_dotenv
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from google import genai
from google.genai import errors as genai_errors
from pydantic import BaseModel, Field
from sqlalchemy import case, func
from sqlalchemy.orm import Session

from auth import get_current_user
from database import get_db
from ml.entry_parser import (
    apply_nagod_ambiguity_guard,
    is_ambiguous_nagod,
    normalize_bangla_digits,
    resolve_reference_date,
    resolve_wallet_from_text,
    try_fast_parse_single_entry,
)
from models import Bill, Budget, CategoryBudget, CustomCategory, Goal, LoanEntry, Transaction, User, Wallet, WalletTransfer
from routers.categories_routes import DEFAULT_CATEGORIES

# Load backend/.env even when uvicorn is launched from repository root
_BACKEND_ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
load_dotenv(dotenv_path=_BACKEND_ENV_PATH, override=False)

router = APIRouter(prefix="/api/ai", tags=["Gemini AI"])

_PLACEHOLDER_KEYS = {"", "PASTE_MY_KEY_HERE", "YOUR_GEMINI_API_KEY", "your-api-key-here"}
_FAST_SAFETY_FALLBACK_MODELS = ("gemini-3.5-flash-lite", "gemini-3.1-flash-lite")
_MODEL_COOLDOWN_UNTIL: Dict[str, float] = {}

_CATEGORY_SYNONYMS: Dict[str, str] = {
    "food": "Food/Dining",
    "dining": "Food/Dining",
    "restaurant": "Food/Dining",
    "meal": "Food/Dining",
    "snack": "Food/Dining",
    "coffee": "Food/Dining",
    "grocery": "Food/Dining",
    "groceries": "Food/Dining",
    "rent": "Housing/Rent",
    "housing": "Housing/Rent",
    "home": "Housing/Rent",
    "apartment": "Housing/Rent",
    "transport": "Transport",
    "travel": "Transport",
    "uber": "Transport",
    "pathao": "Transport",
    "rickshaw": "Transport",
    "bus": "Transport",
    "cng": "Transport",
    "fuel": "Transport",
    "entertainment": "Entertainment",
    "movie": "Entertainment",
    "game": "Entertainment",
    "gaming": "Entertainment",
    "utilities": "Utilities",
    "utility": "Utilities",
    "wifi": "Utilities",
    "internet": "Utilities",
    "electricity": "Utilities",
    "gas": "Utilities",
    "water": "Utilities",
    "recharge": "Utilities",
    "mobile": "Utilities",
    "bill": "Utilities",
    "health": "Healthcare",
    "healthcare": "Healthcare",
    "medicine": "Healthcare",
    "doctor": "Healthcare",
    "pharmacy": "Healthcare",
    "medical": "Healthcare",
    "shopping": "Shopping",
    "clothes": "Shopping",
    "daraz": "Shopping",
    "other": "Other",
    "salary": "Other",
    "income": "Other",
}


# ── Pydantic Request & Response Models ────────────────────────────────────────

class AIChatHistoryItem(BaseModel):
    """Single historical chat turn supplied by the client."""
    role: str = Field(default="user")
    text: Optional[str] = None
    content: Optional[str] = None


class AIChatRequest(BaseModel):
    """Request body for POST /api/ai/chat."""
    message: str = Field(..., min_length=1, max_length=4000)
    history: Optional[List[AIChatHistoryItem]] = None


class AIChatResponse(BaseModel):
    """Response body for POST /api/ai/chat."""
    reply: str
    model_used: str


class AIParseTransactionRequest(BaseModel):
    """Request body for POST /api/ai/parse-transaction."""
    text: str = Field(..., min_length=1, max_length=1000)


class GeminiTransactionExtraction(BaseModel):
    """Constrained JSON schema passed to Gemini Interactions structured output."""
    amount: float = Field(description="Positive numeric transaction amount in BDT.")
    type: Literal["expense", "income"] = Field(description="Either 'expense' or 'income'.")
    category: str = Field(description="Best matching category name from the user's allowed category list.")
    description: str = Field(description="Concise clean description/note for the transaction.")
    date: str = Field(description="Transaction date formatted strictly as YYYY-MM-DD.")


class AIParseTransactionResponse(BaseModel):
    """Response body returned by POST /api/ai/parse-transaction."""
    amount: float
    type: Literal["expense", "income"]
    category: str
    description: str
    date: str
    model_used: str


class AIParseEntriesRequest(BaseModel):
    """Request body for POST /api/ai/parse-entries (read-only preview parser)."""
    text: str = Field(..., min_length=1, max_length=2000)
    client_date: Optional[str] = None
    timezone: str = Field(default="Asia/Dhaka")


class ParsedEntryPreview(BaseModel):
    """Single editable preview entry returned by Stage A or Stage B parser."""
    temp_id: str
    entry_kind: Literal["expense", "income", "transfer", "loan"]
    amount: float = Field(gt=0)
    category: str = "Other"
    wallet_id: Optional[int] = None
    wallet_label: Optional[str] = None
    to_wallet_id: Optional[int] = None
    person_name: Optional[str] = None
    loan_direction: Optional[Literal["lent", "borrowed"]] = None
    date: str
    note: Optional[str] = None
    confidence: Literal["high", "medium", "low"] = "high"
    needs_review_fields: List[str] = Field(default_factory=list)
    possible_duplicate: bool = False


class GeminiMultiEntryItem(BaseModel):
    entry_kind: Literal["expense", "income", "transfer", "loan"] = Field(description="One of expense, income, transfer, loan.")
    amount: float = Field(description="Positive numeric amount in BDT.")
    category: str = Field(default="Other", description="Best category from the allowed list.")
    wallet_id: Optional[int] = Field(default=None, description="Matching wallet id from user's wallet list, or null.")
    wallet_label: Optional[str] = Field(default=None, description="Short wallet name/hint mentioned by user.")
    to_wallet_id: Optional[int] = Field(default=None, description="Destination wallet id for transfer entries, or null.")
    person_name: Optional[str] = Field(default=None, description="Counterparty person name for loan entries.")
    loan_direction: Optional[Literal["lent", "borrowed"]] = Field(default=None, description="'lent' if user gave money, 'borrowed' if user took money.")
    date: str = Field(description="Date strictly in YYYY-MM-DD format.")
    note: str = Field(default="", description="Concise clean note.")
    confidence: Literal["high", "medium", "low"] = Field(default="high")
    needs_review_fields: List[str] = Field(default_factory=list)


class GeminiMultiEntryResponse(BaseModel):
    items: List[GeminiMultiEntryItem] = Field(default_factory=list)


class AIParseEntriesResponse(BaseModel):
    """Response body for POST /api/ai/parse-entries and POST /api/ai/parse-voice."""
    items: List[ParsedEntryPreview]
    parser_source: Literal["fast_rule", "gemini"]
    model_used: Optional[str] = None
    latency_ms: int
    reference_date: str
    transcript: Optional[str] = None


# ── Configuration & Client Helpers ────────────────────────────────────────────

def get_gemini_config() -> Tuple[str, str, str]:
    """Read Gemini API key and primary/fallback model names from environment."""
    # Re-read backend/.env if runtime keys were edited without restarting process
    if not (os.getenv("GEMINI_API_KEY") or "").strip():
        load_dotenv(dotenv_path=_BACKEND_ENV_PATH, override=False)

    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    primary_model = (os.getenv("GEMINI_MODEL") or "gemini-4-hydrogen").strip() or "gemini-4-hydrogen"
    fallback_model = (os.getenv("GEMINI_FALLBACK_MODEL") or "gemini-3.8-flash").strip() or "gemini-3.8-flash"
    return api_key, primary_model, fallback_model


def create_gemini_client(api_key: Optional[str] = None) -> genai.Client:
    """Create a configured google-genai Client or raise a clean 503 if key is unset."""
    resolved_key = (api_key if api_key is not None else get_gemini_config()[0]).strip()
    if resolved_key in _PLACEHOLDER_KEYS:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Gemini AI API key is not configured yet. Please set GEMINI_API_KEY in backend/.env.",
        )
    # Keep attempts=1 so our explicit primary -> fallback logic executes fast without 5x hidden SDK backoff hangs
    return genai.Client(
        api_key=resolved_key,
        http_options={
            "timeout": 18_000,
            "retry_options": {"attempts": 1},
        },
    )


def _extract_interaction_text(interaction: Any) -> str:
    """Extract output text reliably from a Gemini Interaction object."""
    text = (getattr(interaction, "output_text", None) or "").strip()
    if text:
        return text

    parts: List[str] = []
    for step in getattr(interaction, "steps", None) or []:
        if getattr(step, "type", None) != "model_output":
            continue
        for item in getattr(step, "content", None) or []:
            if getattr(item, "type", None) == "text" and getattr(item, "text", None):
                parts.append(str(item.text))
    return "\n".join(parts).strip()


def _map_gemini_exception(exc: Exception) -> HTTPException:
    """Translate Gemini SDK / HTTP errors into safe, user-friendly JSON HTTPExceptions."""
    msg = str(exc) or exc.__class__.__name__
    lower = msg.lower()
    status_code = getattr(exc, "status_code", None)

    if status_code == 429 or "429" in lower or "resource_exhausted" in lower or "rate limit" in lower or "quota" in lower:
        return HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="AI service is busy or quota limit reached. Please wait a few seconds and try again.",
        )
    if status_code in (401, 403) or "api_key_invalid" in lower or "api key not valid" in lower or "permission_denied" in lower or "unauthenticated" in lower:
        # Never return HTTP 401 here because the frontend treats 401 as expired user JWT.
        return HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Gemini API key was rejected or lacks permission. Please verify GEMINI_API_KEY in backend/.env.",
        )
    if "timeout" in lower or "timed out" in lower:
        return HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Gemini AI took too long to respond. Please try again in a few seconds.",
        )
    if isinstance(exc, genai_errors.APIError):
        return HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Gemini AI service temporarily failed ({status_code or 'upstream error'}). Please try again shortly.",
        )
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Unable to reach Gemini AI service right now. Please try again in a moment.",
    )


def _preferred_thinking_level(model_name: str) -> Optional[str]:
    """Select fastest supported thinking level per Gemini model generation."""
    low = (model_name or "").strip().lower()
    if "flash-lite" in low:
        return None
    if low.startswith("gemini-4"):
        return "minimal"
    if low.startswith("gemini-3.6") or low.startswith("gemini-3.7") or low.startswith("gemini-3.8") or low.startswith("gemini-3-"):
        # gemini-3.8-flash rejects 'minimal'; 'low' keeps reasoning crisp & 2x faster than default
        return "low"
    return None


def _build_candidate_models(primary_model: str, fallback_model: str) -> List[str]:
    ordered: List[str] = []
    for m in (primary_model, fallback_model, *_FAST_SAFETY_FALLBACK_MODELS):
        if m and m not in ordered:
            ordered.append(m)

    now_ts = time.monotonic()
    active = [m for m in ordered if _MODEL_COOLDOWN_UNTIL.get(m, 0.0) <= now_ts]
    # Keep at least the fastest fallback available even if all hit temporary cooldown
    return active if active else [ordered[-1]]


def _record_rate_limit_cooldown(model_name: str, exc: Exception) -> None:
    msg = (str(exc) or "").lower()
    status_code = getattr(exc, "status_code", None)
    if status_code == 429 or "429" in msg or "rate limit" in msg or "resource_exhausted" in msg or "quota" in msg:
        ttl = 300.0 if ("per day" in msg or "daily" in msg) else 50.0
        _MODEL_COOLDOWN_UNTIL[model_name] = time.monotonic() + ttl


def _call_gemini_with_fallback(
    *,
    input_data: Any,
    system_instruction: Optional[str] = None,
    response_format: Optional[Dict[str, Any]] = None,
    max_output_tokens: int = 550,
) -> Tuple[str, str]:
    """Call GEMINI_MODEL via Interactions API and fall back cleanly to GEMINI_FALLBACK_MODEL / flash-lite."""
    api_key, primary_model, fallback_model = get_gemini_config()
    client = create_gemini_client(api_key)

    models_to_try = _build_candidate_models(primary_model, fallback_model)

    last_error: Optional[Exception] = None
    for idx, model_name in enumerate(models_to_try):
        try:
            gen_cfg: Dict[str, Any] = {"max_output_tokens": max_output_tokens}
            t_level = _preferred_thinking_level(model_name)
            if t_level:
                gen_cfg["thinking_level"] = t_level

            call_timeout = 10.0 if "flash-lite" in model_name.lower() else 16.0
            kwargs: Dict[str, Any] = {
                "model": model_name,
                "input": input_data,
                "store": False,
                "timeout": call_timeout,
                "automatic_continuation": False,
                "generation_config": gen_cfg,
            }
            if system_instruction:
                kwargs["system_instruction"] = system_instruction
            if response_format:
                kwargs["response_format"] = response_format

            try:
                interaction = client.interactions.create(**kwargs)
            except Exception as inner_exc:
                # If a model rejects thinking_level, retry first with 'low', then without thinking_level
                err_low = str(inner_exc).lower()
                if "thinking_level" in gen_cfg and "thinking" in err_low:
                    if gen_cfg["thinking_level"] != "low":
                        try:
                            kwargs["generation_config"] = {"max_output_tokens": max_output_tokens, "thinking_level": "low"}
                            interaction = client.interactions.create(**kwargs)
                        except Exception:
                            kwargs["generation_config"] = {"max_output_tokens": max_output_tokens}
                            interaction = client.interactions.create(**kwargs)
                    else:
                        kwargs["generation_config"] = {"max_output_tokens": max_output_tokens}
                        interaction = client.interactions.create(**kwargs)
                else:
                    raise

            if getattr(interaction, "status", None) == "failed":
                err_obj = getattr(interaction, "error", None)
                raise RuntimeError(f"Interaction failed on {model_name}: {err_obj}")

            output_text = _extract_interaction_text(interaction)
            if not output_text:
                raise RuntimeError(f"Empty response returned by {model_name}")
            return output_text, model_name
        except Exception as exc:
            last_error = exc
            _record_rate_limit_cooldown(model_name, exc)
            if idx + 1 < len(models_to_try):
                print(f"[Gemini AI] Model '{model_name}' failed ({exc}); retrying with '{models_to_try[idx + 1]}'.")
                continue
            print(f"[Gemini AI] Model '{model_name}' failed cleanly: {exc}")

    assert last_error is not None
    raise _map_gemini_exception(last_error)


# ── Financial Context Builder (SQLAlchemy, User-Scoped) ───────────────────────

def _bd_today() -> date:
    """Return current date in Bangladesh Standard Time (UTC+6)."""
    return (datetime.now(timezone.utc) + timedelta(hours=6)).date()


def _month_bounds(year: int, month: int) -> Tuple[datetime, datetime]:
    start = datetime(year, month, 1)
    end = datetime(year + 1, 1, 1) if month == 12 else datetime(year, month + 1, 1)
    return start, end


def _prev_month(year: int, month: int) -> Tuple[int, int]:
    return (year - 1, 12) if month == 1 else (year, month - 1)


def _get_user_categories(db: Session, user_id: int) -> List[str]:
    """Return built-in categories merged with user's custom categories."""
    names = [c["name"] for c in DEFAULT_CATEGORIES]
    customs = (
        db.query(CustomCategory)
        .filter(CustomCategory.user_id == user_id)
        .order_by(CustomCategory.created_at.asc())
        .all()
    )
    for item in customs:
        if item.name and item.name not in names:
            names.append(item.name)
    return names


def build_user_financial_summary(db: Session, user: User) -> Dict[str, Any]:
    """
    Fetch a concise, user-scoped financial snapshot in BDT (৳) from SQLAlchemy:
      - Current month income, expenses, net savings & savings rate
      - All-time net balance & wallets summary
      - Category-wise expense breakdown for the current month
      - Active monthly category budgets & overall budget status
      - Saving goals progress
      - Upcoming and overdue unpaid bills
      - Available app categories
    """
    today = _bd_today()
    start_dt, end_dt = _month_bounds(today.year, today.month)

    month_row = db.query(
        func.coalesce(func.sum(case((Transaction.type == "income", Transaction.amount), else_=0.0)), 0.0).label("inc"),
        func.coalesce(func.sum(case((Transaction.type == "expense", Transaction.amount), else_=0.0)), 0.0).label("exp"),
    ).filter(
        Transaction.user_id == user.id,
        Transaction.date >= start_dt,
        Transaction.date < end_dt,
    ).first()

    month_income = float(month_row.inc or 0.0) if month_row else 0.0
    month_expenses = float(month_row.exp or 0.0) if month_row else 0.0
    net_savings = month_income - month_expenses
    savings_rate = (net_savings / month_income * 100.0) if month_income > 0 else 0.0

    all_row = db.query(
        func.coalesce(func.sum(case((Transaction.type == "income", Transaction.amount), else_=0.0)), 0.0).label("inc"),
        func.coalesce(func.sum(case((Transaction.type == "expense", Transaction.amount), else_=0.0)), 0.0).label("exp"),
    ).filter(Transaction.user_id == user.id).first()
    all_time_net_balance = float((all_row.inc or 0.0) - (all_row.exp or 0.0)) if all_row else 0.0

    # Category-wise expense breakdown (current month)
    cat_rows = (
        db.query(
            Transaction.category,
            func.coalesce(func.sum(Transaction.amount), 0.0).label("spent"),
        )
        .filter(
            Transaction.user_id == user.id,
            Transaction.type == "expense",
            Transaction.date >= start_dt,
            Transaction.date < end_dt,
        )
        .group_by(Transaction.category)
        .all()
    )
    spent_map: Dict[str, float] = {r.category: float(r.spent or 0.0) for r in cat_rows if float(r.spent or 0.0) > 0}
    category_breakdown = sorted(
        [
            {
                "category": cat,
                "amount": round(amt, 2),
                "percentage": round((amt / month_expenses * 100.0), 1) if month_expenses > 0 else 0.0,
            }
            for cat, amt in spent_map.items()
        ],
        key=lambda item: item["amount"],
        reverse=True,
    )

    # Active budgets (overall Budget + per-category CategoryBudget with optional rollover)
    overall_budget = db.query(Budget).filter(Budget.user_id == user.id).first()
    cat_budgets = (
        db.query(CategoryBudget)
        .filter(
            CategoryBudget.user_id == user.id,
            CategoryBudget.month == today.month,
            CategoryBudget.year == today.year,
        )
        .all()
    )
    prev_budget_map: Dict[str, float] = {}
    prev_spent_map: Dict[str, float] = {}
    if any(getattr(b, "rollover_enabled", False) for b in cat_budgets):
        py, pm = _prev_month(today.year, today.month)
        p_start, p_end = _month_bounds(py, pm)
        prev_budget_map = {
            b.category: float(b.monthly_limit or 0.0)
            for b in db.query(CategoryBudget).filter(
                CategoryBudget.user_id == user.id,
                CategoryBudget.month == pm,
                CategoryBudget.year == py,
            ).all()
        }
        prev_rows = (
            db.query(Transaction.category, func.coalesce(func.sum(Transaction.amount), 0.0).label("spent"))
            .filter(
                Transaction.user_id == user.id,
                Transaction.type == "expense",
                Transaction.date >= p_start,
                Transaction.date < p_end,
            )
            .group_by(Transaction.category)
            .all()
        )
        prev_spent_map = {r.category: float(r.spent or 0.0) for r in prev_rows}

    active_budgets = []
    for b in cat_budgets:
        limit_val = float(b.monthly_limit or 0.0)
        rollover = 0.0
        if getattr(b, "rollover_enabled", False) and b.category in prev_budget_map:
            rollover = max(0.0, prev_budget_map[b.category] - prev_spent_map.get(b.category, 0.0))
        eff_limit = limit_val + rollover
        spent_val = spent_map.get(b.category, 0.0)
        pct = (spent_val / eff_limit * 100.0) if eff_limit > 0 else 0.0
        b_status = "over" if pct >= 100 else ("warning" if pct >= 80 else "safe")
        active_budgets.append({
            "category": b.category,
            "limit": round(eff_limit, 2),
            "spent": round(spent_val, 2),
            "remaining": round(eff_limit - spent_val, 2),
            "pct": round(pct, 1),
            "status": b_status,
        })

    # Saving goals
    goals_rows = db.query(Goal).filter(Goal.user_id == user.id).order_by(Goal.created_at.desc()).all()
    saving_goals = [
        {
            "title": g.title,
            "current": round(float(g.current_amount or 0.0), 2),
            "target": round(float(g.target_amount or 0.0), 2),
            "pct": round((float(g.current_amount or 0.0) / float(g.target_amount) * 100.0), 1) if g.target_amount else 0.0,
            "deadline": g.deadline.strftime("%Y-%m-%d") if g.deadline else None,
        }
        for g in goals_rows
    ]

    # Upcoming & overdue unpaid bills
    unpaid_bills = (
        db.query(Bill)
        .filter(Bill.user_id == user.id, Bill.is_paid == False)
        .order_by(Bill.due_date.asc())
        .all()
    )
    overdue_bills = []
    upcoming_bills = []
    for bill in unpaid_bills:
        due_d = bill.due_date.date() if bill.due_date else today
        entry = {
            "title": bill.title,
            "amount": round(float(bill.amount or 0.0), 2),
            "due_date": due_d.strftime("%Y-%m-%d"),
            "category": bill.category or "Utilities",
            "frequency": bill.recurring_frequency or "monthly",
        }
        if due_d < today:
            overdue_bills.append(entry)
        else:
            upcoming_bills.append(entry)

    # Wallets snapshot (kept ultra concise)
    wallets = db.query(Wallet).filter(Wallet.user_id == user.id).all()
    wallet_items = [
        {"name": w.name, "type": w.type, "balance": round(float(w.balance or 0.0), 2)}
        for w in wallets
    ]

    return {
        "as_of_date": today.strftime("%Y-%m-%d"),
        "month_label": today.strftime("%B %Y"),
        "user_name": user.full_name or "User",
        "monthly_income_profile": round(float(user.monthly_income or 0.0), 2),
        "target_savings_goal": round(float(user.target_savings_goal or 0.0), 2),
        "current_month": {
            "total_income": round(month_income, 2),
            "total_expenses": round(month_expenses, 2),
            "net_savings": round(net_savings, 2),
            "savings_rate_pct": round(savings_rate, 1),
        },
        "all_time_net_balance": round(all_time_net_balance, 2),
        "overall_monthly_budget_limit": round(float(overall_budget.monthly_limit), 2) if overall_budget and overall_budget.monthly_limit else None,
        "category_breakdown": category_breakdown,
        "active_budgets": active_budgets,
        "saving_goals": saving_goals,
        "overdue_bills": overdue_bills,
        "upcoming_bills": upcoming_bills,
        "wallets": wallet_items,
        "categories": _get_user_categories(db, user.id),
    }


def format_financial_context_prompt(summary: Dict[str, Any]) -> str:
    """Format the user's financial summary dictionary into a concise BDT (৳) prompt block."""
    cm = summary["current_month"]
    lines = [
        f"User: {summary['user_name']} | Today (BDT): {summary['as_of_date']} | Period: {summary['month_label']}",
        f"Current Month Summary (BDT): Income ৳{cm['total_income']:,.2f} | Expenses ৳{cm['total_expenses']:,.2f} | Net Savings ৳{cm['net_savings']:,.2f} (Savings Rate: {cm['savings_rate_pct']:.1f}%)",
        f"All-Time Net Balance: ৳{summary['all_time_net_balance']:,.2f} | Profile Monthly Income Reference: ৳{summary['monthly_income_profile']:,.2f}",
    ]

    if summary["overall_monthly_budget_limit"]:
        lines.append(f"Overall Monthly Budget Cap: ৳{summary['overall_monthly_budget_limit']:,.2f}")

    if summary["wallets"]:
        w_str = ", ".join(f"{w['name']} (৳{w['balance']:,.0f})" for w in summary["wallets"])
        lines.append(f"Wallets: {w_str}")

    if summary["category_breakdown"]:
        c_str = ", ".join(
            f"{c['category']}: ৳{c['amount']:,.0f} ({c['percentage']:.0f}%)"
            for c in summary["category_breakdown"]
        )
        lines.append(f"This Month Category Spending: {c_str}")
    else:
        lines.append("This Month Category Spending: No expenses recorded this month yet.")

    if summary["active_budgets"]:
        b_str = "; ".join(
            f"{b['category']} ৳{b['spent']:,.0f}/৳{b['limit']:,.0f} ({b['pct']:.0f}%, {b['status'].upper()})"
            for b in summary["active_budgets"]
        )
        lines.append(f"Active Category Budgets: {b_str}")
    else:
        lines.append("Active Category Budgets: None configured for this month.")

    if summary["saving_goals"]:
        g_str = "; ".join(
            f"{g['title']} ৳{g['current']:,.0f}/৳{g['target']:,.0f} ({g['pct']:.0f}%)"
            + (f" due {g['deadline']}" if g["deadline"] else "")
            for g in summary["saving_goals"]
        )
        lines.append(f"Saving Goals: {g_str}")
    else:
        lines.append("Saving Goals: None configured yet.")

    if summary["overdue_bills"]:
        ov_str = "; ".join(f"{b['title']} ৳{b['amount']:,.0f} (was due {b['due_date']})" for b in summary["overdue_bills"])
        lines.append(f"Overdue Unpaid Bills: {ov_str}")
    else:
        lines.append("Overdue Unpaid Bills: None.")

    if summary["upcoming_bills"]:
        up_str = "; ".join(f"{b['title']} ৳{b['amount']:,.0f} (due {b['due_date']})" for b in summary["upcoming_bills"][:8])
        lines.append(f"Upcoming Unpaid Bills: {up_str}")
    else:
        lines.append("Upcoming Unpaid Bills: None.")

    return "\n".join(lines)


def _normalize_category(raw_category: str, allowed_categories: List[str]) -> str:
    """Map Gemini's returned category to an exact category name from the user's app list."""
    candidate = (raw_category or "").strip()
    if not candidate:
        return "Other"

    for allowed in allowed_categories:
        if allowed.lower() == candidate.lower():
            return allowed

    lower = candidate.lower()
    for allowed in allowed_categories:
        if lower in allowed.lower() or allowed.lower() in lower:
            return allowed

    for keyword, mapped in _CATEGORY_SYNONYMS.items():
        if keyword in lower and mapped in allowed_categories:
            return mapped

    return "Other" if "Other" in allowed_categories else allowed_categories[0]


def _normalize_iso_date(raw_date: str, default_date: date) -> str:
    """Validate YYYY-MM-DD output string or normalize cleanly to Bangladesh today's date."""
    text = (raw_date or "").strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}$", text):
        try:
            datetime.strptime(text, "%Y-%m-%d")
            return text
        except ValueError:
            pass
    return default_date.strftime("%Y-%m-%d")


def _build_chat_input(message: str, history: Optional[List[AIChatHistoryItem]]) -> Any:
    """Convert optional chat history + current user message into Interactions API steps or string."""
    cleaned_steps: List[Dict[str, Any]] = []
    for item in (history or [])[-10:]:
        content_text = (item.text if item.text is not None else item.content or "").strip()
        if not content_text:
            continue
        role_norm = (item.role or "user").strip().lower()
        step_type = "model_output" if role_norm in ("assistant", "model", "ai", "bot") else "user_input"
        cleaned_steps.append({
            "type": step_type,
            "content": [{"type": "text", "text": content_text}],
        })

    if not cleaned_steps:
        return message

    cleaned_steps.append({
        "type": "user_input",
        "content": [{"type": "text", "text": message}],
    })
    return cleaned_steps


# ── API Endpoints (JWT-Protected) ─────────────────────────────────────────────

@router.post("/chat", response_model=AIChatResponse)
def gemini_ai_chat(
    payload: AIChatRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Conversational FinTech AI assistant powered by Google Gemini (`google-genai`).
    Injects the authenticated user's real-time SQLAlchemy monthly financial summary
    in BDT (৳) and automatically matches Bengali, Banglish, or English.
    """
    user_message = (payload.message or "").strip()
    if not user_message:
        raise HTTPException(status_code=400, detail="Message cannot be empty.")

    summary = build_user_financial_summary(db, current_user)
    context_block = format_financial_context_prompt(summary)

    system_instruction = (
        "You are Money Manager AI, a smart, concise personal finance assistant tailored for Bangladesh.\n"
        "Rules:\n"
        "1. Always format currency amounts in Bangladeshi Taka using BDT (৳), e.g., ৳1,250.\n"
        "2. Base every number strictly on the user's real financial summary provided below; never fabricate balances, bills, or transactions.\n"
        "3. Give practical, actionable financial guidance (e.g., category cutbacks, 50/30/20 allocation, overdue bill alerts, saving goal tips).\n"
        "4. Automatically reply in the exact same language and script style the user uses (pure Bengali script if they write in Bangla, Banglish/Romanized Bengali if they write in Banglish, or English if they write in English).\n"
        "5. Keep answers brief (3-5 short sentences or concise bullet points) so they read quickly on mobile.\n\n"
        "--- AUTHENTICATED USER FINANCIAL SUMMARY ---\n"
        f"{context_block}\n"
        "--- END FINANCIAL SUMMARY ---"
    )

    chat_input = _build_chat_input(user_message, payload.history)
    reply_text, model_used = _call_gemini_with_fallback(
        input_data=chat_input,
        system_instruction=system_instruction,
    )
    return AIChatResponse(reply=reply_text, model_used=model_used)


@router.post("/parse-transaction", response_model=AIParseTransactionResponse)
def gemini_parse_transaction(
    payload: AIParseTransactionRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Parse natural-language Bengali, Banglish, or English expense/income text
    into structured transaction JSON using Gemini Structured Output without saving.
    """
    raw_text = (payload.text or "").strip()
    if not raw_text:
        raise HTTPException(status_code=400, detail="Transaction text cannot be empty.")

    bd_today = _bd_today()
    allowed_categories = _get_user_categories(db, current_user.id)
    cats_str = ", ".join(allowed_categories)

    system_instruction = (
        "You are a precise transaction extractor for Money Manager AI in Bangladesh. "
        f"Today's date in Bangladesh is {bd_today.strftime('%Y-%m-%d')}. "
        "Parse Bengali, Banglish, or English financial text into clean structured JSON. "
        f"You MUST choose `category` strictly from this list: [{cats_str}]. "
        "Interpret relative dates naturally (e.g., 'ajke'/'today' -> today's YYYY-MM-DD, 'gotokal'/'yesterday' -> yesterday's YYYY-MM-DD). "
        "If no date is mentioned, use today's YYYY-MM-DD. "
        "Set `type` to 'income' for salary/earned/received/taka pelam/bonuses/refunds, otherwise 'expense'."
    )

    prompt = (
        f"Extract the transaction fields from this user note:\n"
        f"Text: {raw_text}\n"
        f"Allowed categories: {cats_str}"
    )

    raw_json, model_used = _call_gemini_with_fallback(
        input_data=prompt,
        system_instruction=system_instruction,
        response_format={
            "type": "text",
            "mime_type": "application/json",
            "schema": GeminiTransactionExtraction.model_json_schema(),
        },
        max_output_tokens=300,
    )

    # Strip accidental markdown code fences if any model returned wrapped JSON
    cleaned_json = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_json.strip(), flags=re.IGNORECASE).strip()
    try:
        parsed = GeminiTransactionExtraction.model_validate_json(cleaned_json)
    except Exception:
        try:
            obj = json.loads(cleaned_json)
            parsed = GeminiTransactionExtraction.model_validate(obj)
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Could not parse transaction details reliably. Please include an amount and short note. ({exc})",
            )

    if parsed.amount is None or float(parsed.amount) <= 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Could not detect a valid positive amount in that message.",
        )

    normalized_category = _normalize_category(parsed.category, allowed_categories)
    normalized_date = _normalize_iso_date(parsed.date, bd_today)
    clean_desc = (parsed.description or "").strip() or raw_text[:120]

    return AIParseTransactionResponse(
        amount=round(float(parsed.amount), 2),
        type=parsed.type,
        category=normalized_category,
        description=clean_desc,
        date=normalized_date,
        model_used=model_used,
    )


# ── Multi-Entry Bangla / Banglish Voice & Text Parser (READ-ONLY) ────────────

_MAX_AUDIO_BYTES = 2 * 1024 * 1024  # 2 MB cap (~20s voice note)
_ALLOWED_AUDIO_MIMES = {
    "audio/webm", "audio/mp4", "audio/m4a", "audio/x-m4a",
    "audio/ogg", "audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp3", "audio/aac",
}


def _flag_possible_duplicates(db: Session, user_id: int, items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Read-only duplicate check against recent existing records matching user_id, date, amount, and kind."""
    if not items:
        return items

    cutoff = datetime.utcnow() - timedelta(days=90)
    tx_rows = (
        db.query(Transaction.date, Transaction.amount, Transaction.type)
        .filter(Transaction.user_id == user_id, Transaction.date >= cutoff)
        .all()
    )
    existing_tx_keys = {
        (r.date.strftime("%Y-%m-%d") if r.date else "", round(float(r.amount or 0.0), 2), str(r.type or "").lower())
        for r in tx_rows
    }

    tr_rows = (
        db.query(WalletTransfer.date, WalletTransfer.amount)
        .filter(WalletTransfer.user_id == user_id, WalletTransfer.date >= cutoff)
        .all()
    )
    existing_tr_keys = {
        (r.date.strftime("%Y-%m-%d") if r.date else "", round(float(r.amount or 0.0), 2))
        for r in tr_rows
    }

    ln_rows = (
        db.query(LoanEntry.date, LoanEntry.amount, LoanEntry.type)
        .filter(LoanEntry.user_id == user_id, LoanEntry.date >= cutoff)
        .all()
    )
    existing_ln_keys = {
        (r.date.strftime("%Y-%m-%d") if r.date else "", round(float(r.amount or 0.0), 2), str(r.type or "").lower())
        for r in ln_rows
    }

    for item in items:
        d_key = str(item.get("date") or "")
        amt_key = round(float(item.get("amount") or 0.0), 2)
        kind = str(item.get("entry_kind") or "expense").lower()
        is_dup = False
        if kind in ("expense", "income"):
            is_dup = (d_key, amt_key, kind) in existing_tx_keys
        elif kind == "transfer":
            is_dup = (d_key, amt_key) in existing_tr_keys
        elif kind == "loan":
            direction = str(item.get("loan_direction") or "lent").lower()
            is_dup = (d_key, amt_key, direction) in existing_ln_keys or (
                (d_key, amt_key, "lent") in existing_ln_keys
                or (d_key, amt_key, "borrowed") in existing_ln_keys
            )
        item["possible_duplicate"] = is_dup
    return items


def _compact_user_wallets(db: Session, user_id: int) -> List[Dict[str, Any]]:
    wallets = db.query(Wallet).filter(Wallet.user_id == user_id).order_by(Wallet.id.asc()).all()
    return [{"id": w.id, "name": w.name, "type": w.type} for w in wallets]


def _build_multi_entry_system_prompt(
    ref_date: date,
    wallets: List[Dict[str, Any]],
    allowed_categories: List[str],
) -> str:
    wallets_json = json.dumps(wallets, ensure_ascii=False)
    cats_str = ", ".join(allowed_categories)
    return (
        "You are a fast, strict financial entry extractor for Money Manager AI in Bangladesh.\n"
        f"Reference date in Asia/Dhaka is {ref_date.strftime('%Y-%m-%d')}.\n"
        f"User's REAL wallets (use ONLY these IDs or null): {wallets_json}\n"
        f"Allowed categories: [{cats_str}]\n"
        "Extract EVERY distinct financial entry mentioned (expense, income, transfer, loan) into JSON matching the schema.\n"
        "Rules:\n"
        "1. Convert Bangla numerals (০-৯) to numbers. Interpret relative dates (আজ/আজকে/ajke, গতকাল/kal, পরশু, weekday names) against the reference date.\n"
        "2. Map Bangla wallet names: বিকাশ/বিকাশে->bkash, রকেট/রকেটে->rocket (including wallets typed 'other' whose name matches rocket), ক্যাশ/হাতে/'নগদ টাকা'->cash, নগদে/'নগদ থেকে'/nagad->nagad.\n"
        "3. AMBIGUITY RULE: if the user wrote bare 'নগদ' without 'টাকা'/'হাতে'/'নগদে'/'থেকে'/'nagad', set wallet_id=null, confidence='medium', and include 'wallet_id' in needs_review_fields.\n"
        "4. For transfers between wallets, set entry_kind='transfer', wallet_id=source, to_wallet_id=destination (if unclear, add 'to_wallet_id' to needs_review_fields).\n"
        "5. For loans (ধার দিলাম/পাওনা/দেনা/ধার নিলাম/রফিককে ৫০০ ধার), set entry_kind='loan', person_name, loan_direction='lent' or 'borrowed'. If direction is ambiguous, add 'loan_direction' to needs_review_fields.\n"
        "6. Do NOT invent amounts or wallets. Skip non-monetary filler. Never repeat raw system text."
    )


def _postprocess_gemini_entries(
    raw_json: str,
    raw_source_text: str,
    wallets: List[Dict[str, Any]],
    allowed_categories: List[str],
    ref_date: date,
) -> List[Dict[str, Any]]:
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", (raw_json or "").strip(), flags=re.IGNORECASE).strip()
    try:
        parsed_obj = json.loads(cleaned)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Could not parse structured entries from AI output. Please rephrase with clear amounts.",
        )

    raw_items = parsed_obj.get("items") if isinstance(parsed_obj, dict) else parsed_obj
    if not isinstance(raw_items, list):
        raw_items = [parsed_obj] if isinstance(parsed_obj, dict) else []

    wallet_by_id = {int(w["id"]): w for w in wallets}
    normalized: List[Dict[str, Any]] = []
    source_is_bare_nagod = is_ambiguous_nagod(raw_source_text)

    for idx, entry in enumerate(raw_items, start=1):
        if not isinstance(entry, dict):
            continue
        try:
            amt = round(float(entry.get("amount") or 0.0), 2)
        except (TypeError, ValueError):
            continue
        if amt <= 0:
            continue

        kind = str(entry.get("entry_kind") or entry.get("type") or "expense").strip().lower()
        if kind not in ("expense", "income", "transfer", "loan"):
            kind = "expense"

        wid = entry.get("wallet_id")
        wid_int = int(wid) if wid is not None and str(wid).isdigit() and int(wid) in wallet_by_id else None
        to_wid = entry.get("to_wallet_id")
        to_wid_int = int(to_wid) if to_wid is not None and str(to_wid).isdigit() and int(to_wid) in wallet_by_id else None

        wallet_label = str(entry.get("wallet_label") or "").strip() or None
        if wid_int is not None:
            wallet_label = wallet_by_id[wid_int]["name"]
        elif wallet_label:
            matched_id, matched_label, amb = resolve_wallet_from_text(wallet_label, wallets)
            if amb:
                wallet_label = "Nagad / Cash?"
            elif matched_id is not None:
                wid_int = matched_id
                wallet_label = matched_label

        review_fields = [str(f) for f in (entry.get("needs_review_fields") or []) if f]
        confidence = str(entry.get("confidence") or "high").strip().lower()
        if confidence not in ("high", "medium", "low"):
            confidence = "medium"

        if kind == "transfer" and (wid_int is None or to_wid_int is None or wid_int == to_wid_int):
            if wid_int is None and "wallet_id" not in review_fields:
                review_fields.append("wallet_id")
            if (to_wid_int is None or to_wid_int == wid_int) and "to_wallet_id" not in review_fields:
                review_fields.append("to_wallet_id")
            confidence = "medium"

        loan_dir = None
        person_name = None
        if kind == "loan":
            person_name = str(entry.get("person_name") or "").strip() or None
            raw_dir = str(entry.get("loan_direction") or "").strip().lower()
            if raw_dir in ("lent", "borrowed"):
                loan_dir = raw_dir
            else:
                loan_dir = "lent"
                if "loan_direction" not in review_fields:
                    review_fields.append("loan_direction")
                confidence = "medium"
            if not person_name and "person_name" not in review_fields:
                review_fields.append("person_name")
                confidence = "medium"

        if review_fields and confidence == "high":
            confidence = "medium"

        item_dict: Dict[str, Any] = {
            "temp_id": f"item-{idx}-{uuid.uuid4().hex[:6]}",
            "entry_kind": kind,
            "amount": amt,
            "category": _normalize_category(str(entry.get("category") or "Other"), allowed_categories),
            "wallet_id": wid_int,
            "wallet_label": wallet_label,
            "to_wallet_id": to_wid_int,
            "person_name": person_name,
            "loan_direction": loan_dir,
            "date": _normalize_iso_date(str(entry.get("date") or ""), ref_date),
            "note": str(entry.get("note") or "").strip()[:120] or None,
            "confidence": confidence,
            "needs_review_fields": review_fields,
            "possible_duplicate": False,
        }

        if source_is_bare_nagod and (len(raw_items) == 1 or "নগদ" in str(item_dict.get("note") or "").lower() or "nagad" in str(wallet_label or "").lower()):
            item_dict = apply_nagod_ambiguity_guard(item_dict, raw_source_text)

        normalized.append(item_dict)

    return normalized


@router.post("/parse-entries", response_model=AIParseEntriesResponse)
def parse_entries(
    payload: AIParseEntriesRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Read-only multi-entry Bangla/Banglish/English parser.
    Stage A: deterministic fast-rule engine (no LLM call for obvious single-line inputs).
    Stage B: compact Gemini structured JSON extraction for multi-item, transfers, loans, or complex text.
    Never writes to the database.
    """
    started = time.perf_counter()
    raw_text = (payload.text or "").strip()
    if not raw_text:
        raise HTTPException(status_code=400, detail="Entry text cannot be empty.")

    ref_date = resolve_reference_date(payload.client_date, payload.timezone or "Asia/Dhaka")
    wallets = _compact_user_wallets(db, current_user.id)
    allowed_categories = _get_user_categories(db, current_user.id)

    # Stage A: fast deterministic single-line rule engine
    fast_items = try_fast_parse_single_entry(raw_text, wallets, allowed_categories, ref_date)
    if fast_items is not None:
        checked = _flag_possible_duplicates(db, current_user.id, fast_items)
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        return AIParseEntriesResponse(
            items=[ParsedEntryPreview(**it) for it in checked],
            parser_source="fast_rule",
            model_used=None,
            latency_ms=elapsed_ms,
            reference_date=ref_date.strftime("%Y-%m-%d"),
            transcript=normalize_bangla_digits(raw_text),
        )

    # Stage B: compact Gemini structured output (no transaction history dump)
    system_instruction = _build_multi_entry_system_prompt(ref_date, wallets, allowed_categories)
    prompt = f"Extract all financial entries from:\n{raw_text}"
    raw_json, model_used = _call_gemini_with_fallback(
        input_data=prompt,
        system_instruction=system_instruction,
        response_format={
            "type": "text",
            "mime_type": "application/json",
            "schema": GeminiMultiEntryResponse.model_json_schema(),
        },
        max_output_tokens=650,
    )

    items = _postprocess_gemini_entries(raw_json, raw_text, wallets, allowed_categories, ref_date)
    if not items:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Could not detect any valid financial entry with a positive amount.",
        )

    checked = _flag_possible_duplicates(db, current_user.id, items)
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    return AIParseEntriesResponse(
        items=[ParsedEntryPreview(**it) for it in checked],
        parser_source="gemini",
        model_used=model_used,
        latency_ms=elapsed_ms,
        reference_date=ref_date.strftime("%Y-%m-%d"),
        transcript=normalize_bangla_digits(raw_text),
    )


@router.post("/parse-voice", response_model=AIParseEntriesResponse)
async def parse_voice(
    audio: UploadFile = File(...),
    client_date: Optional[str] = Form(default=None),
    timezone: str = Form(default="Asia/Dhaka"),
    language: str = Form(default="bn-BD"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Read-only short audio fallback (max ~20s / 2MB) for iOS Safari/PWA when Web Speech API is unavailable.
    Never persists audio or parsed entries to the database.
    """
    started = time.perf_counter()
    raw_mime = (audio.content_type or "audio/webm").split(";")[0].strip().lower()
    if raw_mime not in _ALLOWED_AUDIO_MIMES:
        raise HTTPException(status_code=400, detail="Unsupported audio format. Please record a short voice clip.")

    audio_bytes = await audio.read(_MAX_AUDIO_BYTES + 1)
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio clip received.")
    if len(audio_bytes) > _MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Voice clip is too large (keep recordings under 20 seconds).")

    ref_date = resolve_reference_date(client_date, timezone or "Asia/Dhaka")
    wallets = _compact_user_wallets(db, current_user.id)
    allowed_categories = _get_user_categories(db, current_user.id)
    system_instruction = _build_multi_entry_system_prompt(ref_date, wallets, allowed_categories)

    lang_hint = "Bangla/Banglish" if str(language).lower().startswith("bn") else "English/Banglish"
    audio_b64 = base64.b64encode(audio_bytes).decode("ascii")
    input_steps = [
        {
            "type": "user_input",
            "content": [
                {"type": "text", "text": f"Listen to this short {lang_hint} voice note and extract every financial entry as JSON."},
                {"type": "audio", "data": audio_b64, "mime_type": raw_mime},
            ],
        }
    ]

    try:
        raw_json, model_used = _call_gemini_with_fallback(
            input_data=input_steps,
            system_instruction=system_instruction,
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": GeminiMultiEntryResponse.model_json_schema(),
            },
            max_output_tokens=650,
        )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Could not process the voice clip right now. Please type or try again.",
        )

    items = _postprocess_gemini_entries(raw_json, "", wallets, allowed_categories, ref_date)
    if not items:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="No financial entry detected in that voice clip. Try speaking clearly with amounts.",
        )

    checked = _flag_possible_duplicates(db, current_user.id, items)
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    return AIParseEntriesResponse(
        items=[ParsedEntryPreview(**it) for it in checked],
        parser_source="gemini",
        model_used=model_used,
        latency_ms=elapsed_ms,
        reference_date=ref_date.strftime("%Y-%m-%d"),
        transcript=None,
    )
