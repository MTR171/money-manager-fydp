"""
ai_fast_path.py — Layer 1 Deterministic Instant Fast-Path Router for Money Manager AI.

Runs BEFORE any LLM API call for clear add/log commands in Bangla, Banglish, and English:
  - Single & multi-item expenses/income (e.g., "cha 20", "চা ২০, রিকশা ৫০", "aj cha 25, bus 30, dupure khawa 120")
  - Mixed expense + loan commands in ONE message (e.g., "aj cha 25, bus 30, dupure khawa 120 r friend theke 500 dhar nilam")
  - Earmarked/pass-through tagging via ml.adaptive_budget.classify_transaction
  - Zero DB writes, zero LLM calls, zero circular imports (no auth/database/router imports).
"""
from __future__ import annotations

from datetime import date
import re
from typing import Any, Dict, List, Optional, Tuple
import uuid

from ml.adaptive_budget import classify_transaction
from ml.entry_parser import (
    _INCOME_KEYWORDS,
    _LOAN_BORROW_KEYWORDS,
    _LOAN_GENERIC_KEYWORDS,
    _LOAN_LENT_KEYWORDS,
    _TRANSFER_KEYWORDS,
    _build_clean_note,
    _extract_amounts,
    _match_category,
    extract_relative_date,
    is_ambiguous_nagod,
    normalize_bangla_digits,
    resolve_wallet_from_text,
    try_fast_parse_single_entry,
)

# Clauses indicating analytical, planning, or question intents MUST fall through to Layer 2.
_NON_LOG_INTENT_RE = re.compile(
    r"(?:\?|kmne|kemne|kivabe|কিভাবে|কেমনে|cholbo|চলব|চলবো|plan\b|budget\b|বাজেট|"
    r"afford|kinbo|কিনব|কিনবো|can i|should i|advice|suggest|forecast|analy[sz]|"
    r"status|summary|how much|koto\b|কত\b|kothay|কোথায়|কোথায়|review|untagged|"
    r"pending|alert|risk|insight|report|explain|tell me|show|list|dekhaw|দেখাও|"
    r"compare|50/30/20|amar kache|আমার কাছে|help|hi\b|hello|hey\b|joke|code|python|"
    r"ignore (?:all |previous )?instructions?|what if|kemon|কেমন)",
    re.IGNORECASE,
)

# Split multi-entry clauses on comma, semicolon, newline, Bangla danda, or Banglish/Bangla conjunctions
_FAST_MULTI_SPLIT_RE = re.compile(
    r"[,;\n।]+|\s+(?:এবং|আর|and|plus|r)\s+",
    re.IGNORECASE,
)

_PAYBACK_KEYWORDS = (
    "payback", "paid back", "repay", "repaid", "ferot", "ফেরত", "শোধ", "shodh",
)

# Extract person name from common Bangla/Banglish/English loan phrases
_LOAN_PERSON_PATTERNS = (
    re.compile(r"(?P<person>[A-Za-z\u0980-\u09FF][A-Za-z\u0980-\u09FF .'-]{0,28}?)\s+(?:theke|থেকে|er kach theke|কাছ থেকে)", re.IGNORECASE),
    re.compile(r"(?P<person>[A-Za-z\u0980-\u09FF][A-Za-z\u0980-\u09FF .'-]{0,28}?)(?:ke|কে)\s+\d", re.IGNORECASE),
    re.compile(r"(?:from|to)\s+(?P<person>[A-Za-z\u0980-\u09FF][A-Za-z\u0980-\u09FF .'-]{0,28}?)(?:\s+\d|\s*$)", re.IGNORECASE),
    re.compile(r"(?P<person>friend|bondhu|বন্ধু|vai|ভাই|bhaiya|apu|আপু|sir|স্যার|roommate|mama|মামা|chacha|চাচা)", re.IGNORECASE),
)

_LOAN_STOP_WORDS = {
    "aj", "ajke", "kal", "gotokal", "today", "yesterday", "taka", "tk", "bdt",
    "r", "and", "ar", "ami", "amar", "i", "me", "my", "dhar", "nilam", "dilam",
    "loan", "lent", "borrowed", "payback", "ferot", "tk.", "theke",
}

_STUDENT_CATEGORY_RULES: List[Tuple[str, Tuple[str, ...]]] = [
    ("Semester/Exam Fees", ("semester", "exam fee", "retake", "registration", "tuition fee", "edu fee", "edu", "সেমিস্টার", "পরীক্ষা ফি", "রেজিস্ট্রেশন", "টিউশন ফি", "meem")),
    ("Tea/Snacks", ("cha", "tea", "coffee", "nasta", "snack", "biscuit", "singara", "samosa", "চা", "কফি", "নাস্তা", "সিঙ্গারা")),
    ("Meals/Canteen", ("dupure", "dupur", "khawa", "lunch", "dinner", "breakfast", "canteen", "meal", "vat", "bhat", "biryani", "burger", "pizza", "ভাত", "দুপুরের খাবার", "রাতের খাবার", "ক্যান্টিন", "খাবার", "বিরিয়ানি", "বিরিয়ানি")),
    ("Net/Recharge", ("recharge", "flexiload", "wifi", "internet", "mb", "data", "net", "রিচার্জ", "ওয়াইফাই", "ওয়াইফাই", "ইন্টারনেট")),
    ("Academic", ("book", "notebook", "print", "photocopy", "pen", "lab", "assignment", "বই", "খাতা", "প্রিন্ট", "ফটোকপি", "কলম")),
]


def _pick_category_smart(clause: str, tx_type: str, allowed_categories: List[str]) -> str:
    low = normalize_bangla_digits(clause or "").lower()
    if tx_type == "income":
        if any(k in low for k in ("edu fee", "tuition fee", "semester fee", "exam fee", "registration", "meem", "সেমিস্টার ফি", "পরীক্ষা ফি")):
            for c in ("Edu Fee (Separate)", "Other"):
                if c in allowed_categories:
                    return c
        if any(k in low for k in ("allowance", "bari theke", "baba", "ma", "home", "বাসা থেকে", "হাতখরচ")):
            for c in ("Home Allowance", "Other"):
                if c in allowed_categories:
                    return c
        if any(k in low for k in ("tuition", "part-time", "part time", "freelance", "salary", "বেতন", "টিউশন")):
            for c in ("Tuition/Part-time", "Other"):
                if c in allowed_categories:
                    return c
        if any(k in low for k in ("salami", "gift", "bonus", "উপহার", "সালামি", "বোনাস")):
            for c in ("Gift/Salami", "Other"):
                if c in allowed_categories:
                    return c
        if any(k in low for k in ("cashback", "refund", "রিফান্ড", "ক্যাশব্যাক")):
            for c in ("Cashback/Refund", "Other"):
                if c in allowed_categories:
                    return c

    # Prefer exact student/app category when present in user's category list
    for cat_name, kws in _STUDENT_CATEGORY_RULES:
        if cat_name in allowed_categories and any(k in low for k in kws):
            return cat_name

    # Fall back to canonical entry_parser rules (Housing/Rent, Utilities, Healthcare, Transport, Food/Dining, ...)
    base = _match_category(clause, allowed_categories)
    if base == "Other":
        # Check Meals/Canteen or Tea/Snacks aliases mapped onto Food/Dining if Food/Dining is allowed
        if "Food/Dining" in allowed_categories:
            if any(k in low for k in ("dupure", "dupur", "khawa", "canteen", "singara", "samosa", "ভাত", "ক্যান্টিন")):
                return "Food/Dining"
        if "Utilities" in allowed_categories and any(k in low for k in ("net ", " net", "data pack", "wifi")):
            return "Utilities"
        if "Other" in allowed_categories and any(k in low for k in ("edu", "semester", "exam", "retake", "registration", "tuition", "meem")):
            return "Other"
    return base


def _extract_person_name(clause: str) -> Optional[str]:
    norm = normalize_bangla_digits(clause or "").strip()
    for pat in _LOAN_PERSON_PATTERNS:
        m = pat.search(norm)
        if not m:
            continue
        raw = m.group("person").strip(" ,.-:;")
        tokens = [tok for tok in raw.split() if tok.lower() not in _LOAN_STOP_WORDS and not tok.isdigit()]
        cleaned = " ".join(tokens).strip()
        if cleaned:
            return cleaned[:40].title() if cleaned.isascii() else cleaned[:40]
    return None


def _parse_single_clause(
    clause: str,
    wallets: List[Dict[str, Any]],
    allowed_categories: List[str],
    inherited_date: str,
    ref_date: date,
    idx: int,
) -> Optional[Dict[str, Any]]:
    text = normalize_bangla_digits(clause or "").strip(" ,.-।:;")
    if not text:
        return None
    low = text.lower()

    # Do not fast-path wallet-to-wallet transfers with unclear destination
    if any(k in low for k in _TRANSFER_KEYWORDS):
        return None

    amounts = _extract_amounts(text)
    if len(amounts) != 1:
        return None
    amount = round(amounts[0], 2)
    if amount <= 0:
        return None

    item_date, explicit_date = extract_relative_date(text, ref_date)
    if not explicit_date:
        item_date = inherited_date

    wallet_id, wallet_label, ambiguous_wallet = resolve_wallet_from_text(text, wallets)
    is_payback = any(k in low for k in _PAYBACK_KEYWORDS)
    has_borrowed = any(k in low for k in _LOAN_BORROW_KEYWORDS) or (
        is_payback and any(k in low for k in ("ferot dilam", "ফেরত দিলাম", "paid back", "repaid"))
    )
    has_lent = any(k in low for k in _LOAN_LENT_KEYWORDS) or (
        is_payback and any(k in low for k in ("ferot nilam", "ferot pelam", "ফেরত নিলাম", "ফেরত পেলাম"))
    )
    has_generic_loan = any(k in low for k in _LOAN_GENERIC_KEYWORDS) or is_payback

    review_fields: List[str] = []
    confidence = "high"

    if has_borrowed or has_lent or has_generic_loan:
        direction: Optional[str]
        if has_borrowed and not has_lent:
            direction = "borrowed"
        elif has_lent and not has_borrowed:
            direction = "lent"
        else:
            direction = "lent"
            review_fields.append("loan_direction")
            confidence = "medium"

        person = _extract_person_name(text) or "Friend"
        if person == "Friend" and not re.search(r"\b(?:friend|bondhu|বন্ধু)\b", low):
            review_fields.append("person_name")
            confidence = "medium"

        note_prefix = "Payback: " if is_payback else ""
        note_val = f"{note_prefix}{text}"[:100]
        return {
            "temp_id": f"fp-{idx}-{uuid.uuid4().hex[:6]}",
            "entry_kind": "loan",
            "amount": amount,
            "category": "Loan/Dhar",
            "wallet_id": wallet_id,
            "wallet_label": wallet_label,
            "to_wallet_id": None,
            "person_name": person,
            "loan_direction": direction,
            "date": item_date,
            "note": note_val,
            "flow_class": "debt_or_transfer",
            "budget_bucket": "debt_transfer",
            "confidence": confidence,
            "needs_review_fields": review_fields,
            "possible_duplicate": False,
            "is_payback": is_payback,
        }

    # Regular expense / income clause
    tx_type = "income" if any(k in low for k in _INCOME_KEYWORDS) else "expense"
    category = _pick_category_smart(text, tx_type, allowed_categories)
    if tx_type == "income" and category in ("Food/Dining", "Tea/Snacks", "Meals/Canteen") and any(
        k in low for k in ("salary", "বেতন", "স্যালারি", "bonus", "বোনাস", "allowance")
    ):
        category = "Home Allowance" if "Home Allowance" in allowed_categories else "Other"

    note = _build_clean_note(text, category)
    if ambiguous_wallet:
        review_fields.append("wallet_id")
        confidence = "medium"
    elif wallet_id is None and wallet_label is not None:
        review_fields.append("wallet_id")
        confidence = "medium"

    cls = classify_transaction(
        tx_type=tx_type,
        amount=amount,
        category=category,
        note=note,
        existing_review_status="ok",
    )

    item: Dict[str, Any] = {
        "temp_id": f"fp-{idx}-{uuid.uuid4().hex[:6]}",
        "entry_kind": tx_type,
        "amount": amount,
        "category": category,
        "wallet_id": wallet_id,
        "wallet_label": wallet_label,
        "to_wallet_id": None,
        "person_name": None,
        "loan_direction": None,
        "date": item_date,
        "note": note,
        "flow_class": cls["flow_class"],
        "budget_bucket": cls["budget_bucket"],
        "confidence": confidence,
        "needs_review_fields": review_fields,
        "possible_duplicate": False,
    }
    if is_ambiguous_nagod(text):
        if "wallet_id" not in item["needs_review_fields"]:
            item["needs_review_fields"].append("wallet_id")
        item["confidence"] = "medium"
        item["wallet_id"] = None
        item["wallet_label"] = "Nagad / Cash?"
    return item


def _detect_lang(text: str) -> str:
    if re.search(r"[\u0980-\u09FF]", text or ""):
        return "bn"
    if re.search(r"\b(?:aj|ajke|kal|dupure|khawa|theke|nilam|dilam|taka|khoroch|r)\b", text or "", re.IGNORECASE):
        return "banglish"
    return "en"


def _format_instant_reply(items: List[Dict[str, Any]], lang: str) -> str:
    tx_exp = [it for it in items if it["entry_kind"] == "expense"]
    tx_inc = [it for it in items if it["entry_kind"] == "income"]
    loans = [it for it in items if it["entry_kind"] == "loan"]
    earmarked = [it for it in items if it.get("flow_class") == "earmarked_pass_through"]

    parts: List[str] = []
    if tx_exp:
        tot = sum(float(it["amount"]) for it in tx_exp)
        parts.append(f"{len(tx_exp)} expense{'s' if len(tx_exp) != 1 else ''} (৳{tot:,.0f})")
    if tx_inc:
        tot = sum(float(it["amount"]) for it in tx_inc)
        parts.append(f"{len(tx_inc)} income (৳{tot:,.0f})")
    if loans:
        tot = sum(float(it["amount"]) for it in loans)
        parts.append(f"{len(loans)} loan{'s' if len(loans) != 1 else ''} (৳{tot:,.0f})")

    summary = ", ".join(parts)
    if lang == "bn":
        msg = f"প্রিভিউ তৈরি: {summary}। নিচের কার্ডে দেখে **Confirm All** চাপুন।"
        if earmarked:
            msg += " (Edu/ফি আলাদা `earmarked` হিসেবে চিহ্নিত।)"
        return msg
    if lang == "banglish":
        msg = f"Preview ready: {summary}. Niche card e check kore **Confirm All** tap korun."
        if earmarked:
            msg += " (Edu/fee separate `earmarked` hisebe tag kora hoyeche.)"
        return msg
    msg = f"Ready to log: {summary}. Review the preview card below and tap **Confirm All**."
    if earmarked:
        msg += " (Marked edu/fee items as separate earmarked flows.)"
    return msg


# Shared leading or trailing explicit date phrase (numeric or textual, e.g. "date 31 December 2026")
_SHARED_DATE_ATOM = (
    r"(?:20\d{2}[-/]\d{1,2}[-/]\d{1,2}"
    r"|\d{1,2}[-/]\d{1,2}[-/]20\d{2}"
    r"|\d{1,2}(?:st|nd|rd|th)?\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:\s*,?\s*20\d{2})?"
    r"|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:\s*,?\s*20\d{2})?)"
)
_TRAILING_SHARED_DATE_RE = re.compile(
    rf"[,;\s]*(?:\b(?:date|dated|on)\b|তারিখ)\s*[:=-]?\s*(?P<dt>{_SHARED_DATE_ATOM})\s*$",
    re.IGNORECASE,
)
_TRAILING_BARE_DATE_RE = re.compile(
    rf"[,;\s]+(?P<dt>{_SHARED_DATE_ATOM})\s*$",
    re.IGNORECASE,
)
_LEADING_SHARED_DATE_RE = re.compile(
    rf"^\s*(?:(?:\b(?:date|dated|on)\b|তারিখ)\s*[:=-]?\s*)?(?P<dt>{_SHARED_DATE_ATOM})\s*[,:;।-]?\s*",
    re.IGNORECASE,
)


def _extract_and_strip_shared_date(text: str, ref_date: date) -> Tuple[str, str, bool]:
    """Strip a shared leading/trailing explicit date phrase so clause amount extraction stays exact."""
    working = normalize_bangla_digits((text or "").strip())
    for pat in (_TRAILING_SHARED_DATE_RE, _TRAILING_BARE_DATE_RE, _LEADING_SHARED_DATE_RE):
        m = pat.search(working)
        if not m:
            continue
        parsed_date, found = extract_relative_date(m.group("dt"), ref_date)
        if found:
            stripped = (working[:m.start()] + " " + working[m.end():]).strip(" ,.;:-।")
            if stripped:
                return stripped, parsed_date, True
    return working, ref_date.strftime("%Y-%m-%d"), False


def try_fast_path_chat(
    raw_text: str,
    wallets: List[Dict[str, Any]],
    allowed_categories: List[str],
    ref_date: date,
) -> Optional[Dict[str, Any]]:
    """
    Layer 1 deterministic fast-path router.
    Returns a complete Instant copilot response payload with `pending_actions` when the
    message is unambiguously a single/multi-item log or mixed expense+loan command.
    Returns None when the message should fall through to Layer 2.
    """
    text = normalize_bangla_digits((raw_text or "").strip())
    if not text or len(text) > 360:
        return None
    if _NON_LOG_INTENT_RE.search(text):
        return None

    # Extract and strip shared leading/trailing explicit date (e.g., "... date 31 December 2026")
    body_text, shared_date, has_shared_date = _extract_and_strip_shared_date(text, ref_date)

    # Must contain at least one positive numeric amount
    all_amounts = _extract_amounts(body_text)
    if not all_amounts:
        return None

    # Single-clause shortcut (reuses entry_parser.try_fast_parse_single_entry when applicable)
    clauses = [c.strip() for c in _FAST_MULTI_SPLIT_RE.split(body_text) if c.strip()]
    if len(clauses) == 1:
        single = try_fast_parse_single_entry(body_text, wallets, allowed_categories, ref_date)
        if single is not None:
            it = single[0]
            if has_shared_date:
                it["date"] = shared_date
            cat = _pick_category_smart(body_text, it["entry_kind"], allowed_categories)
            it["category"] = cat
            cls = classify_transaction(
                tx_type=it["entry_kind"],
                amount=it["amount"],
                category=cat,
                note=it.get("note") or "",
                existing_review_status="ok",
            )
            it["flow_class"] = cls["flow_class"]
            it["budget_bucket"] = cls["budget_bucket"]
            it["temp_id"] = f"fp-1-{uuid.uuid4().hex[:6]}"
            items = [it]
        else:
            parsed = _parse_single_clause(body_text, wallets, allowed_categories, shared_date, ref_date, 1)
            if parsed is None:
                return None
            items = [parsed]
    else:
        # Use shared explicit date if present; otherwise inherit leading relative date (e.g. "aj cha 25, bus 30")
        inherited_date = shared_date if has_shared_date else extract_relative_date(clauses[0], ref_date)[0]
        items = []
        for idx, clause in enumerate(clauses, start=1):
            parsed = _parse_single_clause(clause, wallets, allowed_categories, inherited_date, ref_date, idx)
            if parsed is None:
                # If ANY clause cannot be safely parsed deterministically, fall through to Layer 2
                return None
            items.append(parsed)

    if not items or len(items) > 15:
        return None

    lang = _detect_lang(raw_text)
    action_id = f"act_{uuid.uuid4().hex[:10]}"
    action_card: Dict[str, Any] = {
        "id": action_id,
        "type": "batch_entries",
        "title": "Review & Confirm Entries",
        "idempotency_key": f"ai-{uuid.uuid4().hex[:16]}",
        "items": items,
    }

    return {
        "fast_path": True,
        "provider": "instant",
        "model_used": "Instant",
        "reply": _format_instant_reply(items, lang),
        "pending_actions": [action_card],
        "tool_calls": [],
        "status_steps": ["Instant fast-path parsed", "Ready to confirm"],
        "off_topic_blocked": False,
        "fallback_used": False,
    }
