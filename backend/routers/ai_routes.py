"""
ai_routes.py — Google Gemini AI integration for Money Manager AI.
Provides:
  - POST /api/ai/chat
  - POST /api/ai/parse-transaction
All endpoints require JWT authentication via `get_current_user` and strictly
scope SQLAlchemy queries to `current_user.id`.
"""

from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import time
from typing import Any, Dict, List, Literal, Optional, Tuple

from dotenv import load_dotenv
from fastapi import APIRouter, Depends, HTTPException, status
from google import genai
from google.genai import errors as genai_errors
from pydantic import BaseModel, Field
from sqlalchemy import case, func
from sqlalchemy.orm import Session

from auth import get_current_user
from database import get_db
from models import Bill, Budget, CategoryBudget, CustomCategory, Goal, Transaction, User, Wallet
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
