"""
insights_routes.py — Dedicated deterministic Financial Insights API & on-demand AI explanation.
Mounted at /api/insights via main.py.
"""
from __future__ import annotations

import json
from typing import Any, Dict, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from auth import get_current_user
from database import get_db
from models import Bill, CategoryBudget, ExpectedPeriodicEvent, Goal, LoanEntry, Transaction, User
from routers.ai_routes import STRICT_FINANCE_SYSTEM_PROMPT, _call_gemini_with_fallback
from services.insights_service import compute_insights

router = APIRouter(prefix="/api/insights", tags=["Insights"])


class ExplainInsightRequest(BaseModel):
    insight_id: str = Field(..., min_length=1, max_length=120)
    title: str = Field(..., min_length=1, max_length=200)
    message: str = Field(default="", max_length=600)
    why: Optional[str] = Field(default=None, max_length=400)
    payload: Optional[Dict[str, Any]] = None
    period: Optional[str] = Field(default=None, max_length=16)
    scope: Literal["core", "all"] = "core"
    lang: Literal["en", "bn", "banglish"] = "en"


class ExplainInsightResponse(BaseModel):
    insight_id: str
    explanation: str
    model_used: str
    fallback_used: bool = False


def _deterministic_fallback_explanation(req: ExplainInsightRequest) -> str:
    if req.lang == "bn":
        base = f"{req.title}। {req.message}".strip()
        return f"{base} পরবর্তী পদক্ষেপ: এই খাতের বড় খরচগুলো দেখে পরের সপ্তাহের জন্য একটি ছোট সীমা ঠিক করুন।"
    if req.lang == "banglish":
        base = f"{req.title}. {req.message}".strip()
        return f"{base} Next step: ei khat er boro khoroch dekhe ei shoptaher jonno ekta limit set korun."
    base = f"{req.title}. {req.message}".strip()
    return f"{base} Next step: review the top entries behind this signal and tighten that sector's limit for the rest of the month."


@router.get("")
def get_insights(
    period: Optional[str] = Query(default=None, description="YYYY-MM period selector"),
    scope: Literal["core", "all"] = Query(default="core"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Deterministic, Decimal-exact Financial Insights & Forecast endpoint.
    Never calls Gemini automatically — fast pure-Python computation.
    """
    txs = db.query(Transaction).filter(Transaction.user_id == current_user.id).all()
    budgets = db.query(CategoryBudget).filter(CategoryBudget.user_id == current_user.id).all()
    bills = db.query(Bill).filter(Bill.user_id == current_user.id).all()
    loans = db.query(LoanEntry).filter(LoanEntry.user_id == current_user.id).all()
    goals = db.query(Goal).filter(Goal.user_id == current_user.id).order_by(Goal.created_at.desc()).all()
    manual_events = db.query(ExpectedPeriodicEvent).filter(
        ExpectedPeriodicEvent.user_id == current_user.id,
        ExpectedPeriodicEvent.is_active == True,
    ).all()

    return compute_insights(
        transactions=txs,
        period=period,
        scope=scope,
        category_budgets=budgets,
        bills=bills,
        loans=loans,
        goals=goals,
        manual_events=manual_events,
        monthly_base_income_hint=getattr(current_user, "monthly_base_income_hint", None),
        user_monthly_income=getattr(current_user, "monthly_income", None),
        user_target_savings_goal=getattr(current_user, "target_savings_goal", None),
    )


@router.post("/explain", response_model=ExplainInsightResponse)
def explain_insight(
    req: ExplainInsightRequest,
    current_user: User = Depends(get_current_user),
):
    """
    On-demand concise Gemini explanation (2–4 crisp lines) for a single insight card.
    Gracefully falls back to a deterministic explanation on timeout or missing API key.
    """
    lang_hint = (
        "Respond strictly in natural Bangla (using ৳)."
        if req.lang == "bn"
        else "Respond in Banglish (using ৳)."
        if req.lang == "banglish"
        else "Respond in concise English (using ৳)."
    )
    compact_card = {
        "id": req.insight_id,
        "period": req.period,
        "scope": req.scope,
        "title": req.title,
        "message": req.message,
        "why": req.why,
        "metrics": req.payload or {},
    }
    prompt = (
        f"Explain this personal finance insight card in 2 to 4 short lines: "
        f"(1) why it matters right now, and (2) one concrete next step. {lang_hint}\n"
        f"INSIGHT_JSON:{json.dumps(compact_card, ensure_ascii=False, separators=(',', ':'))}"
    )

    try:
        reply_text, model_used = _call_gemini_with_fallback(
            input_data=prompt,
            system_instruction=STRICT_FINANCE_SYSTEM_PROMPT,
            max_output_tokens=200,
            timeout_s=8.0,
        )
        clean_reply = (reply_text or "").strip()
        if not clean_reply:
            raise ValueError("Empty Gemini explanation")
        return ExplainInsightResponse(
            insight_id=req.insight_id,
            explanation=clean_reply,
            model_used=model_used or "gemini",
            fallback_used=False,
        )
    except (HTTPException, Exception):
        return ExplainInsightResponse(
            insight_id=req.insight_id,
            explanation=_deterministic_fallback_explanation(req),
            model_used="deterministic_fallback",
            fallback_used=True,
        )
