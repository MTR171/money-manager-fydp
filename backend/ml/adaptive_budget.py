"""
Pure-Python Zero-Friction Adaptive Budget & Student Forecast Engine (v2.0).

Design goals:
- Zero circular imports (no imports from auth, database, models, or routers).
- Non-destructive read-time classification for legacy transactions (e.g. Neon rows
  with wallet_id=NULL or edu fees stored under 'Utilities' / 'Other').
- All calculations stay deterministic in Python; Gemini receives only compact output JSON.
"""
from __future__ import annotations

import calendar
import math
import re
from collections import defaultdict
from datetime import date, datetime
from statistics import median
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from ml.category_normalizer import is_periodic_education_note, normalize_category

# ── Sector Taxonomies (v2.0 Spec, Canonical Names + Education Sector) ────────

EXPENSE_INLINE_CHIPS: List[str] = [
    "Food/Dining",
    "Tea/Snacks",
    "Transport",
    "Housing/Rent",
    "Utilities",
    "Education",
    "Entertainment",
    "Shopping",
]

EXPENSE_MORE_CHIPS: List[str] = [
    "Groceries",
    "Healthcare",
    "Personal Care",
    "Gaming/Subs",
    "Trips/Gifts",
    "Semester/Exam Fees",
    "Academic",
    "Savings",
]

INCOME_CHIPS: List[str] = [
    "Home Allowance",
    "Tuition/Part-time",
    "Edu Fee (Separate)",
    "Gift/Salami",
    "Cashback/Refund",
    "Other",
]

LEGACY_CATEGORIES: List[str] = [
    "Food/Dining",
    "Housing/Rent",
    "Transport",
    "Entertainment",
    "Utilities",
    "Healthcare",
    "Shopping",
    "Other",
]

ALL_VALID_FLOW_CLASSES = {
    "base_recurring",
    "irregular_one_off",
    "earmarked_pass_through",
    "debt_or_transfer",
}

ALL_VALID_BUCKETS = {
    "needs",
    "wants",
    "savings",
    "pass_through",
    "debt_transfer",
    "income_base",
    "income_irregular",
}

# Maps canonical categories + legacy aliases to core 50/30/20 buckets
CATEGORY_DEFAULT_BUCKET: Dict[str, str] = {
    # Needs
    "Food/Dining": "needs",
    "Meals/Canteen": "needs",
    "Housing/Rent": "needs",
    "Mess/Rent": "needs",
    "Transport": "needs",
    "Utilities": "needs",
    "Net/Recharge": "needs",
    "Education": "needs",
    "Academic": "needs",
    "Groceries": "needs",
    "Healthcare": "needs",
    # Wants
    "Tea/Snacks": "wants",
    "Entertainment": "wants",
    "Hangout": "wants",
    "Shopping": "wants",
    "Personal Care": "wants",
    "Gaming/Subs": "wants",
    "Trips/Gifts": "wants",
    # Savings
    "Savings": "savings",
    "Savings/Goal Contribution": "savings",
    # Separate / Pass-through
    "Semester/Exam Fees": "pass_through",
    "Edu Fee (Separate)": "pass_through",
    # Income
    "Home Allowance": "income_base",
    "Tuition/Part-time": "income_base",
    "Gift/Salami": "income_irregular",
    "Cashback/Refund": "income_irregular",
    # Legacy fallback
    "Other": "wants",
}

# Student starter template shares (excluding buffer & savings reserve)
# Total = 0.72 of core_income_base -> leaves 0.08 buffer + 0.20 savings target
# Periodic Education/Semester fees stay excluded in Expected Periodic Events.
STARTER_TEMPLATE_SHARES: Dict[str, float] = {
    "Housing/Rent": 0.26,
    "Food/Dining": 0.16,
    "Transport": 0.08,
    "Utilities": 0.04,
    "Education": 0.03,
    "Tea/Snacks": 0.05,
    "Entertainment": 0.05,
    "Shopping": 0.05,
}

# Canonical sector mapping now delegates to shared category_normalizer
_CANONICAL_SECTOR_MAP: Dict[str, str] = {
    "Meals/Canteen": "Food/Dining",
    "Mess/Rent": "Housing/Rent",
    "Hangout": "Entertainment",
    "Net/Recharge": "Utilities",
    "Academic": "Education",
    "Semester/Exam Fees": "Education",
}

NEEDS_CORE_SECTORS = {
    "Housing/Rent",
    "Food/Dining",
    "Transport",
    "Utilities",
    "Education",
    "Groceries",
    "Healthcare",
    "Mess/Rent",
    "Meals/Canteen",
    "Net/Recharge",
    "Academic",
}

# ── Keyword Rules (English + Banglish + Bangla) ───────────────────────────────

_EARMARKED_KEYWORDS_RE = re.compile(
    r"(?:\bedu\b|education|semester|exam|registration|\breg\b|retake|tuition\s*fee|"
    r"admission|\bfee\b|\bfees\b|\bmeem\b|held[\s-]*for|form\s*fill|improvement|"
    r"সেমিস্টার|পরীক্ষা|রেজিস্ট্রেশন|রিটেক|এডমিশন|ভর্তি|টিউশন\s*ফি|ফর্ম\s*ফিলাপ|শিক্ষা\s*ফি)",
    re.IGNORECASE,
)

_DEBT_TRANSFER_KEYWORDS_RE = re.compile(
    r"(?:\bdhar\b|\bloan\b|bkash\s*loan|nagad\s*loan|payback|repay|\blend\b|\blent\b|"
    r"borrow|borrowed|\bowed\b|\bowe\b|transfer|cash[\s-]*out\s*to\s*self|"
    r"ধার|লোন|পাওনা|দেনা|শোধ|ট্রান্সফার|হাওলাত)",
    re.IGNORECASE,
)

_IRREGULAR_INCOME_RE = re.compile(
    r"(?:\beid\b|salami|bonus|\bgift\b|refund|cashback|prize|birthday|from\s*fd|\bfd\b|"
    r"সালামি|বোনাস|উপহার|রিফান্ড|ক্যাশব্যাক|ঈদ)",
    re.IGNORECASE,
)

_BASE_INCOME_RE = re.compile(
    r"(?:allowance|salary|stipend|pocket\s*money|home\s*allowance|monthly\s*income|"
    r"part[\s-]*time|freelance|mom\s*gave|dad\s*gave|baba|ma\b|"
    r"tuition(?!\s*fee)|বেতন|খরচপাতি|বাসা\s*থেকে|টিউশন(?!\s*ফি))",
    re.IGNORECASE,
)

_CATEGORY_SUGGESTION_RULES: List[Tuple[re.Pattern, str]] = [
    (re.compile(r"(?:tea|cha|চা|coffee|snack|নাস্তা|cigarette|biscuit|fuchka|chop)", re.IGNORECASE), "Tea/Snacks"),
    (re.compile(r"(?:rice|lunch|dinner|breakfast|canteen|meal|kacchi|biryani|food|খাবার|ভাত|লাঞ্চ|ডিনার)", re.IGNORECASE), "Meals/Canteen"),
    (re.compile(r"(?:rickshaw|রিকশা|bus|বাস|cng|uber|pathao|train|fare|ভাড়া|fuel|petrol|travel)", re.IGNORECASE), "Transport"),
    (re.compile(r"(?:rent|mess|মেস|বাসা|seat\s*rent|hostel|hall)", re.IGNORECASE), "Mess/Rent"),
    (re.compile(r"(?:wifi|internet|recharge|flexi|mb|data|gp|robi|banglalink|airtel|teletalk|রিচার্জ|নেট)", re.IGNORECASE), "Net/Recharge"),
    (re.compile(r"(?:book|pen|print|photocopy|lab|notebook|academic|stationery|খাতা|বই|প্রিন্ট)", re.IGNORECASE), "Academic"),
    (re.compile(r"(?:semester|exam|registration|retake|edu\s*fee|tuition\s*fee|সেমিস্টার|পরীক্ষা|রেজিস্ট্রেশন)", re.IGNORECASE), "Semester/Exam Fees"),
    (re.compile(r"(?:hangout|movie|add?a|friends|party|আড্ডা|পার্টি|সিনেমা)", re.IGNORECASE), "Hangout"),
    (re.compile(r"(?:game|mlbb|pubg|netflix|spotify|sub|subscription|গেম|পাস)", re.IGNORECASE), "Gaming/Subs"),
    (re.compile(r"(?:shirt|pant|shoe|shop|daraz|cloth|bag|কেনাকাটা|জুতা|শার্ট)", re.IGNORECASE), "Shopping"),
    (re.compile(r"(?:medicine|doctor|hospital|clinic|pharmacy|health|ওষুধ|ডাক্তার)", re.IGNORECASE), "Healthcare"),
    (re.compile(r"(?:bazar|grocery|groceries|চাল|ডাল|সবজি|বাজার)", re.IGNORECASE), "Groceries"),
    (re.compile(r"(?:electric|electricity|gas|water|utility|bill|বিদ্যুৎ|গ্যাস|পানি)", re.IGNORECASE), "Utilities"),
    (re.compile(r"(?:salon|haircut|soap|shampoo|skin|personal)", re.IGNORECASE), "Personal Care"),
    (re.compile(r"(?:trip|tour|gift|birthday|উপহার|ট্যুর)", re.IGNORECASE), "Trips/Gifts"),
    (re.compile(r"(?:save|saving|dps|fdr|সঞ্চয়)", re.IGNORECASE), "Savings"),
]

_INCOME_SUGGESTION_RULES: List[Tuple[re.Pattern, str]] = [
    (re.compile(r"(?:allowance|home|mom|dad|family|বাসা|খরচপাতি|salary|বেতন)", re.IGNORECASE), "Home Allowance"),
    (re.compile(r"(?:edu\s*fee|semester|registration|exam|meem|tuition\s*fee)", re.IGNORECASE), "Edu Fee (Separate)"),
    (re.compile(r"(?:tuition|student|part[\s-]*time|freelance|টিউশন)", re.IGNORECASE), "Tuition/Part-time"),
    (re.compile(r"(?:eid|salami|gift|bonus|সালামি|উপহার|বোনাস)", re.IGNORECASE), "Gift/Salami"),
    (re.compile(r"(?:refund|cashback|রিফান্ড|ক্যাশব্যাক)", re.IGNORECASE), "Cashback/Refund"),
]

_PERIODIC_TOPIC_PATTERNS: List[Tuple[str, str, re.Pattern]] = [
    ("semester_exam_fee", "Semester / Exam Fee", re.compile(r"(?:semester|exam|retake|form\s*fill|সেমিস্টার|পরীক্ষা|রিটেক)", re.IGNORECASE)),
    ("registration_edu_fee", "Edu / Registration Fee", re.compile(r"(?:\bedu\b|registration|\breg\b|tuition\s*fee|admission|শিক্ষা\s*ফি|রেজিস্ট্রেশন)", re.IGNORECASE)),
    ("meem_pass_through", "Earmarked (Meem / Held)", re.compile(r"(?:\bmeem\b|held[\s-]*for)", re.IGNORECASE)),
]


def _safe_float(val: Any) -> float:
    try:
        f = float(val or 0.0)
        return f if math.isfinite(f) else 0.0
    except (TypeError, ValueError):
        return 0.0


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


def _get_field(tx: Any, name: str, default: Any = None) -> Any:
    if isinstance(tx, dict):
        return tx.get(name, default)
    return getattr(tx, name, default)


def classify_transaction(
    tx_type: str,
    amount: float,
    category: Optional[str],
    note: Optional[str] = None,
    existing_flow_class: Optional[str] = None,
    existing_bucket: Optional[str] = None,
    existing_review_status: Optional[str] = None,
) -> Dict[str, str]:
    """
    Silently classify a transaction into `flow_class`, `budget_bucket`, and `review_status`.
    Explicit user overrides (`existing_flow_class` in ALL_VALID_FLOW_CLASSES) are always preserved.
    """
    t = (tx_type or "expense").strip().lower()
    cat = (category or "").strip()
    note_str = (note or "").strip()
    combined = f"{cat} {note_str}".strip()
    amt = _safe_float(amount)

    # Preserve explicit user-saved classification override
    if existing_flow_class and existing_flow_class in ALL_VALID_FLOW_CLASSES:
        flow_class = existing_flow_class
        if existing_bucket and existing_bucket in ALL_VALID_BUCKETS:
            budget_bucket = existing_bucket
        elif flow_class == "earmarked_pass_through":
            budget_bucket = "pass_through"
        elif flow_class == "debt_or_transfer":
            budget_bucket = "debt_transfer"
        elif t == "income":
            budget_bucket = "income_base" if flow_class == "base_recurring" else "income_irregular"
        else:
            budget_bucket = CATEGORY_DEFAULT_BUCKET.get(cat, "wants")
        return {
            "flow_class": flow_class,
            "budget_bucket": budget_bucket,
            "review_status": existing_review_status or "ok",
        }

    cat_lower = cat.lower()

    # 1. Explicit sector category checks first
    if cat_lower in ("semester/exam fees", "edu fee (separate)"):
        return {
            "flow_class": "earmarked_pass_through",
            "budget_bucket": "pass_through",
            "review_status": existing_review_status or "ok",
        }

    # Large Education expenses (>= 5,000) or periodic fee keywords stay earmarked
    # so semester/registration/tuition fees never distort regular monthly budgets.
    if cat_lower == "education" and (amt >= 5000.0 or is_periodic_education_note(note_str)):
        return {
            "flow_class": "earmarked_pass_through",
            "budget_bucket": "pass_through",
            "review_status": existing_review_status or "ok",
        }

    # 2. Debt / loan / transfer keywords (both income & expense)
    if _DEBT_TRANSFER_KEYWORDS_RE.search(note_str):
        return {
            "flow_class": "debt_or_transfer",
            "budget_bucket": "debt_transfer",
            "review_status": existing_review_status or "ok",
        }

    # 3. Earmarked pass-through (edu fees, registration, exam, retake, meem / held-for-others)
    # Note: legacy 'Utilities' rows containing 'Registration fees', 'Meem', or huge >= 15k untagged edu inflow
    if _EARMARKED_KEYWORDS_RE.search(combined):
        # Guard: regular "Tuition/Part-time" income is recurring base income, NOT tuition fee pass-through
        if t == "income" and cat_lower == "tuition/part-time" and "fee" not in note_str.lower() and "meem" not in note_str.lower():
            return {
                "flow_class": "base_recurring",
                "budget_bucket": "income_base",
                "review_status": existing_review_status or "ok",
            }
        return {
            "flow_class": "earmarked_pass_through",
            "budget_bucket": "pass_through",
            "review_status": existing_review_status or "ok",
        }

    # Legacy heuristic (read-time safe): large untagged inflow/outflow stored in Utilities (>= 15,000)
    # matches historical Neon edu-fee rows (e.g. Sep 6 Utilities income 35,500 with note=None).
    if cat_lower == "utilities" and amt >= 15000.0:
        return {
            "flow_class": "earmarked_pass_through",
            "budget_bucket": "pass_through",
            "review_status": existing_review_status or "ok",
        }

    # 4. Income classification
    if t == "income":
        if cat_lower in ("home allowance", "tuition/part-time"):
            return {
                "flow_class": "base_recurring",
                "budget_bucket": "income_base",
                "review_status": existing_review_status or "ok",
            }
        if cat_lower in ("gift/salami", "cashback/refund") or _IRREGULAR_INCOME_RE.search(note_str):
            return {
                "flow_class": "irregular_one_off",
                "budget_bucket": "income_irregular",
                "review_status": existing_review_status or "ok",
            }
        if _BASE_INCOME_RE.search(note_str):
            return {
                "flow_class": "base_recurring",
                "budget_bucket": "income_base",
                "review_status": existing_review_status or "ok",
            }
        # Any unlabelled/Other income without recurring cues defaults conservatively to irregular_one_off
        # so one-off windfalls never inflate the core monthly spending plan.
        return {
            "flow_class": "irregular_one_off",
            "budget_bucket": "income_irregular",
            "review_status": existing_review_status or "ok",
        }

    # 5. Expense classification
    if _IRREGULAR_INCOME_RE.search(note_str) and ("gift" in note_str.lower() or "উপহার" in note_str):
        return {
            "flow_class": "irregular_one_off",
            "budget_bucket": "wants",
            "review_status": existing_review_status or "ok",
        }

    bucket = CATEGORY_DEFAULT_BUCKET.get(cat, "wants")
    return {
        "flow_class": "base_recurring",
        "budget_bucket": bucket,
        "review_status": existing_review_status or "ok",
    }


def suggest_categories(
    note: Optional[str] = None,
    amount: float = 0.0,
    tx_type: str = "expense",
) -> List[str]:
    """Return 2–3 smart suggested sector chips when manual creation omits category."""
    text = (note or "").strip()
    t = (tx_type or "expense").strip().lower()
    amt = _safe_float(amount)
    suggestions: List[str] = []

    rules = _INCOME_SUGGESTION_RULES if t == "income" else _CATEGORY_SUGGESTION_RULES
    for pattern, cat in rules:
        if pattern.search(text) and cat not in suggestions:
            suggestions.append(cat)
        if len(suggestions) >= 3:
            return suggestions

    if t == "income":
        defaults = (
            ["Edu Fee (Separate)", "Home Allowance", "Gift/Salami"]
            if amt >= 10000
            else ["Home Allowance", "Tuition/Part-time", "Cashback/Refund"]
        )
    else:
        if 0 < amt <= 80:
            defaults = ["Tea/Snacks", "Transport", "Meals/Canteen"]
        elif amt >= 3000:
            defaults = ["Mess/Rent", "Semester/Exam Fees", "Shopping"]
        else:
            defaults = ["Meals/Canteen", "Transport", "Hangout"]

    for d in defaults:
        if d not in suggestions:
            suggestions.append(d)
        if len(suggestions) >= 3:
            break

    return suggestions[:3]


def is_large_unusual_inflow(
    tx_type: str,
    amount: float,
    flow_class: str,
    core_income_base: float = 0.0,
    has_thin_history: bool = True,
) -> Tuple[bool, float]:
    """
    Determine whether an incoming transaction should trigger the non-blocking
    one-tap classification banner:
      "৳25,000 received — [Regular] [Edu Fee / Separate]"
    Returns (triggered, threshold_used).
    """
    t = (tx_type or "").strip().lower()
    amt = _safe_float(amount)
    if t != "income" or amt <= 0:
        return False, 0.0

    # Trigger when inflow looks non-recurring (or earmarked/untagged) and unusually large
    if flow_class == "base_recurring":
        return False, 0.0

    if not has_thin_history and core_income_base > 0:
        threshold = round(0.5 * core_income_base, 2)
    else:
        threshold = 5000.0

    return (amt >= threshold), threshold


def _canonical_sector(category: Optional[str], note: Optional[str] = "") -> str:
    return normalize_category(category, note)


def _month_key(d: date) -> Tuple[int, int]:
    return (d.year, d.month)


def _shift_month(year: int, month: int, delta: int) -> Tuple[int, int]:
    idx = year * 12 + (month - 1) + delta
    return idx // 12, (idx % 12) + 1


def _smooth_series(values: Sequence[float]) -> List[float]:
    """Winsorize extreme single-month spikes against the median of the history window."""
    if len(values) < 3:
        return list(values)
    pos = [v for v in values if v > 0]
    if not pos:
        return list(values)
    med = median(pos)
    cap = med * 1.6 if med > 0 else max(values)
    return [min(v, cap) if v > cap else v for v in values]


def _classify_rows(transactions: Iterable[Any]) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for tx in transactions:
        d = _to_date(_get_field(tx, "date"))
        if not d:
            continue
        tx_type = str(_get_field(tx, "type", "expense")).lower()
        amt = _safe_float(_get_field(tx, "amount", 0.0))
        cat = str(_get_field(tx, "category", "Other") or "Other")
        note = _get_field(tx, "note")
        cls = classify_transaction(
            tx_type=tx_type,
            amount=amt,
            category=cat,
            note=note,
            existing_flow_class=_get_field(tx, "flow_class"),
            existing_bucket=_get_field(tx, "budget_bucket"),
            existing_review_status=_get_field(tx, "review_status"),
        )
        rows.append({
            "id": _get_field(tx, "id"),
            "date": d,
            "month_key": _month_key(d),
            "type": tx_type,
            "amount": amt,
            "category": cat,
            "sector": _canonical_sector(cat, note),
            "note": (note or "").strip(),
            "flow_class": cls["flow_class"],
            "budget_bucket": cls["budget_bucket"],
            "review_status": cls["review_status"],
        })
    return rows


def detect_periodic_warnings(
    transactions: Iterable[Any],
    manual_events: Optional[Iterable[Any]] = None,
    ref_date: Optional[date] = None,
    lookahead_days: int = 21,
) -> List[Dict[str, Any]]:
    """
    Detect recurring earmarked pass-through / large outlier expenses (auto + manual)
    and surface 1-line warnings within `lookahead_days` (~21 days) ahead.
    """
    today = ref_date or date.today()
    rows = _classify_rows(transactions)
    warnings: List[Dict[str, Any]] = []

    # Group earmarked / large outlier expense events by topic key
    topic_events: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for r in rows:
        if r["type"] != "expense":
            continue
        is_earmarked = r["flow_class"] == "earmarked_pass_through"
        is_large_outlier = r["amount"] >= 10000.0 and r["flow_class"] != "debt_or_transfer"
        if not (is_earmarked or is_large_outlier):
            continue
        topic_key = None
        topic_label = None
        combined = f"{r['category']} {r['note']}"
        for key, label, pattern in _PERIODIC_TOPIC_PATTERNS:
            if pattern.search(combined):
                topic_key = key
                topic_label = label
                break
        if not topic_key:
            topic_key = f"cat_{r['category'].lower().replace('/', '_').replace(' ', '_')}"
            topic_label = r["category"]
        topic_events[topic_key].append({"date": r["date"], "amount": r["amount"], "label": topic_label})

    for topic_key, evs in topic_events.items():
        # Consolidate per month (sum amounts inside the same month, earliest day as anchor)
        by_month: Dict[Tuple[int, int], Dict[str, Any]] = {}
        for ev in evs:
            mk = _month_key(ev["date"])
            if mk not in by_month:
                by_month[mk] = {"date": ev["date"], "amount": ev["amount"], "label": ev["label"]}
            else:
                by_month[mk]["amount"] += ev["amount"]
                if ev["date"] < by_month[mk]["date"]:
                    by_month[mk]["date"] = ev["date"]

        if len(by_month) < 2:
            continue

        ordered_keys = sorted(by_month.keys())
        month_indices = [y * 12 + (m - 1) for (y, m) in ordered_keys]
        gaps = [month_indices[i] - month_indices[i - 1] for i in range(1, len(month_indices))]
        valid_gaps = [g for g in gaps if 2 <= g <= 12]
        if not valid_gaps:
            continue

        cadence_months = int(round(median(valid_gaps)))
        last_entry = by_month[ordered_keys[-1]]
        last_date = last_entry["date"]
        exp_y, exp_m = _shift_month(last_date.year, last_date.month, cadence_months)
        exp_day = min(last_date.day, calendar.monthrange(exp_y, exp_m)[1])
        expected_date = date(exp_y, exp_m, exp_day)

        # If just passed more than lookahead ago, roll forward once
        while (expected_date - today).days < -3:
            exp_y, exp_m = _shift_month(exp_y, exp_m, cadence_months)
            exp_day = min(last_date.day, calendar.monthrange(exp_y, exp_m)[1])
            expected_date = date(exp_y, exp_m, exp_day)

        days_until = (expected_date - today).days
        if days_until <= lookahead_days:
            amounts = [v["amount"] for v in by_month.values()]
            warnings.append({
                "id": f"auto:{topic_key}",
                "title": last_entry["label"],
                "expected_date": expected_date.isoformat(),
                "days_until": days_until,
                "cadence_months": cadence_months,
                "expected_min": round(min(amounts), 2),
                "expected_max": round(max(amounts), 2),
                "occurrences": len(by_month),
                "source": "auto",
                "tag": "Separate / Earmarked",
            })

    # Manual expected periodic events (user-configured under Budgets)
    for ev in (manual_events or []):
        is_active = bool(_get_field(ev, "is_active", True))
        if not is_active:
            continue
        due_months_raw = str(_get_field(ev, "due_months", "") or "")
        due_months = sorted({
            int(tok.strip())
            for tok in due_months_raw.split(",")
            if tok.strip().isdigit() and 1 <= int(tok.strip()) <= 12
        })
        if not due_months:
            continue
        title = str(_get_field(ev, "title", "Expected Fee") or "Expected Fee").strip()
        amt_min = round(_safe_float(_get_field(ev, "expected_amount_min", 0.0)), 2)
        amt_max = round(_safe_float(_get_field(ev, "expected_amount_max", amt_min)), 2)
        if amt_max < amt_min:
            amt_max = amt_min
        ev_id = _get_field(ev, "id", title)

        # Find nearest upcoming occurrence on the 1st of the due month (or current month if within 3 days)
        best_date: Optional[date] = None
        for year_offset in (0, 1):
            yr = today.year + year_offset
            for dm in due_months:
                cand = date(yr, dm, 1)
                diff = (cand - today).days
                if diff >= -15 and (best_date is None or cand < best_date):
                    best_date = cand
        if not best_date:
            continue
        days_until = (best_date - today).days
        if days_until <= lookahead_days:
            warnings.append({
                "id": f"manual:{ev_id}",
                "title": title,
                "expected_date": best_date.isoformat(),
                "days_until": max(days_until, 0),
                "cadence_months": None,
                "expected_min": amt_min,
                "expected_max": amt_max,
                "occurrences": 0,
                "source": "manual",
                "tag": "Separate / Earmarked",
            })

    warnings.sort(key=lambda w: (w["days_until"], -w["expected_max"]))
    return warnings


def compute_adaptive_budget_plan(
    transactions: Iterable[Any],
    monthly_base_income_hint: Optional[float] = None,
    target_month: Optional[int] = None,
    target_year: Optional[int] = None,
    existing_user_budgets: Optional[Dict[str, float]] = None,
    manual_events: Optional[Iterable[Any]] = None,
    ref_date: Optional[date] = None,
) -> Dict[str, Any]:
    """
    Pure-Python Adaptive Next-Month Budget Engine.
    - Separates core personal cashflow from earmarked pass-through & debt/transfers.
    - Scales across 3 learning stages:
        0–1 clean month  -> starter template
        2–3 clean months -> 60% trailing actuals + 40% template
        4+ clean months  -> 0.5 / 0.3 / 0.2 recency-weighted average, outlier-smoothed
    - Protects `needs` floors and flags trims on `wants` / high-variance sectors if over budget.
    - Computes 3 side-by-side 50/30/20 reference scales on `core_income_base`.
    """
    today = ref_date or date.today()
    t_year = target_year or (today.year + (1 if today.month == 12 else 0))
    t_month = target_month or (1 if today.month == 12 else today.month + 1)
    target_mk = (t_year, t_month)
    locked_map: Dict[str, float] = {}
    for k, v in (existing_user_budgets or {}).items():
        val = _safe_float(v)
        if val > 0:
            canon_k = normalize_category(str(k))
            locked_map[canon_k] = round(locked_map.get(canon_k, 0.0) + val, 2)

    rows = _classify_rows(transactions)

    # Bucket historical clean months strictly before target_month
    hist_core_income: Dict[Tuple[int, int], float] = defaultdict(float)
    hist_core_expense_by_sector: Dict[Tuple[int, int], Dict[str, float]] = defaultdict(lambda: defaultdict(float))
    hist_core_needs: Dict[Tuple[int, int], float] = defaultdict(float)
    hist_core_wants: Dict[Tuple[int, int], float] = defaultdict(float)
    hist_core_savings: Dict[Tuple[int, int], float] = defaultdict(float)
    hist_excluded_pass_through: Dict[Tuple[int, int], float] = defaultdict(float)
    hist_excluded_debt: Dict[Tuple[int, int], float] = defaultdict(float)
    hist_total_core_expense: Dict[Tuple[int, int], float] = defaultdict(float)

    for r in rows:
        mk = r["month_key"]
        if mk >= target_mk:
            continue
        if r["flow_class"] == "earmarked_pass_through":
            hist_excluded_pass_through[mk] += r["amount"]
            continue
        if r["flow_class"] == "debt_or_transfer":
            hist_excluded_debt[mk] += r["amount"]
            continue

        if r["type"] == "income":
            if r["flow_class"] == "base_recurring":
                hist_core_income[mk] += r["amount"]
        elif r["type"] == "expense":
            hist_total_core_expense[mk] += r["amount"]
            sector = r["sector"]
            hist_core_expense_by_sector[mk][sector] += r["amount"]
            if r["budget_bucket"] == "needs":
                hist_core_needs[mk] += r["amount"]
            elif r["budget_bucket"] == "savings":
                hist_core_savings[mk] += r["amount"]
            else:
                hist_core_wants[mk] += r["amount"]

    clean_months = sorted([mk for mk, exp in hist_total_core_expense.items() if exp > 0])
    clean_month_count = len(clean_months)

    # Determine core_income_base (NEVER inflated by earmarked pass-through / edu fees)
    hint_val = _safe_float(monthly_base_income_hint)
    base_incomes_recorded = [hist_core_income[mk] for mk in clean_months if hist_core_income[mk] > 0]
    if not base_incomes_recorded:
        base_incomes_recorded = [v for v in hist_core_income.values() if v > 0]

    if hint_val > 0:
        core_income_base = round(hint_val, 2)
        income_source = "user_hint"
    elif base_incomes_recorded:
        core_income_base = round(float(median(base_incomes_recorded)), 2)
        income_source = "detected_base_recurring"
    else:
        core_income_base = 0.0
        income_source = "unset"

    template_ref_income = core_income_base if core_income_base > 0 else 15000.0
    template_map = {sec: round(template_ref_income * share, 2) for sec, share in STARTER_TEMPLATE_SHARES.items()}

    # Choose learning stage & compute raw draft estimates per canonical sector
    active_sectors = set()
    for s in template_map.keys():
        active_sectors.add(normalize_category(s))
    for mk in clean_months[-3:]:
        for s in hist_core_expense_by_sector[mk].keys():
            active_sectors.add(normalize_category(s))
    active_sectors.discard("Semester/Exam Fees")

    raw_estimates: Dict[str, float] = {}
    if clean_month_count <= 1:
        learning_stage = "starter_template"
        learning_label = "Starter Template (0–1 clean month)"
        for sec in active_sectors:
            raw_estimates[sec] = template_map.get(sec, 0.0)
        # Keep starter template tidy: drop 0-value non-template sectors
        raw_estimates = {k: v for k, v in raw_estimates.items() if v > 0}
    elif clean_month_count <= 3:
        learning_stage = "blended_60_40"
        learning_label = f"Blended 60/40 Plan ({clean_month_count} clean months)"
        trailing = clean_months[-clean_month_count:]
        for sec in active_sectors:
            vals = [hist_core_expense_by_sector[mk].get(sec, 0.0) for mk in trailing]
            avg_actual = sum(vals) / len(vals) if vals else 0.0
            tmpl = template_map.get(sec, 0.0)
            blended = (0.60 * avg_actual) + (0.40 * tmpl)
            if blended >= 1.0:
                raw_estimates[sec] = round(blended, 2)
    else:
        learning_stage = "weighted_3m"
        learning_label = f"Recency-Weighted 3M ({clean_month_count} clean months)"
        last3 = clean_months[-3:]  # chronological oldest -> newest
        weights = [0.20, 0.30, 0.50]
        for sec in active_sectors:
            vals = [hist_core_expense_by_sector[mk].get(sec, 0.0) for mk in last3]
            smoothed = _smooth_series(vals)
            weighted = sum(w * v for w, v in zip(weights, smoothed))
            if weighted >= 1.0:
                raw_estimates[sec] = round(weighted, 2)

    # Merge any duplicate canonical sector names (defensive invariant)
    merged_raw: Dict[str, float] = {}
    for sec, val in raw_estimates.items():
        canon = normalize_category(sec)
        merged_raw[canon] = round(merged_raw.get(canon, 0.0) + val, 2)
    raw_estimates = merged_raw

    # Buffer (8% inside 5-10% spec) + achievable savings rebalancing
    buffer_pct = 0.08
    buffer_amount = round(template_ref_income * buffer_pct, 2)
    target_savings_floor = round(template_ref_income * 0.12, 2)
    total_raw = sum(raw_estimates.values())
    max_spend_envelope = max(0.0, template_ref_income - buffer_amount)

    overage_total = max(0.0, round(total_raw - max_spend_envelope, 2))
    needs_sectors = [s for s in raw_estimates if s in NEEDS_CORE_SECTORS]
    wants_sectors = [s for s in raw_estimates if s not in NEEDS_CORE_SECTORS]

    # Floor for needs: 85% of raw needs estimate (protected during rebalancing)
    recommended: Dict[str, float] = dict(raw_estimates)
    trimmed_flags: Dict[str, float] = {}

    if overage_total > 0 and template_ref_income > 0:
        remaining_cut = overage_total
        # Step 1: Trim wants proportionally first (up to 40% reduction per want sector)
        wants_cut_cap = sum(raw_estimates[s] * 0.45 for s in wants_sectors)
        if wants_cut_cap > 0 and remaining_cut > 0:
            actual_wants_cut = min(remaining_cut, wants_cut_cap)
            for s in wants_sectors:
                share = (raw_estimates[s] * 0.45) / wants_cut_cap
                cut = round(actual_wants_cut * share, 2)
                recommended[s] = round(max(0.0, raw_estimates[s] - cut), 2)
                if cut >= 1.0:
                    trimmed_flags[s] = cut
            remaining_cut = round(max(0.0, remaining_cut - actual_wants_cut), 2)

        # Step 2: If still above envelope, gently trim excess wants down to 35% of raw
        if remaining_cut > 0 and wants_sectors:
            extra_cap = sum(max(0.0, recommended[s] - raw_estimates[s] * 0.35) for s in wants_sectors)
            if extra_cap > 0:
                actual_extra = min(remaining_cut, extra_cap)
                for s in wants_sectors:
                    room = max(0.0, recommended[s] - raw_estimates[s] * 0.35)
                    cut = round(actual_extra * (room / extra_cap), 2)
                    recommended[s] = round(max(0.0, recommended[s] - cut), 2)
                    if cut >= 1.0:
                        trimmed_flags[s] = round(trimmed_flags.get(s, 0.0) + cut, 2)
                remaining_cut = round(max(0.0, remaining_cut - actual_extra), 2)

        # Step 3: Needs remain protected above 85% floor; flag overage if still exceeding income
        if remaining_cut > 0 and needs_sectors:
            needs_headroom = sum(raw_estimates[s] * 0.15 for s in needs_sectors)
            if needs_headroom > 0:
                actual_n_cut = min(remaining_cut, needs_headroom)
                for s in needs_sectors:
                    share = (raw_estimates[s] * 0.15) / needs_headroom
                    cut = round(actual_n_cut * share, 2)
                    recommended[s] = round(max(0.0, raw_estimates[s] - cut), 2)
                    if cut >= 1.0:
                        trimmed_flags[s] = cut

    draft_items: List[Dict[str, Any]] = []
    for sec in sorted(recommended.keys(), key=lambda k: (-recommended[k], k)):
        rec = round(recommended[sec], 2)
        orig = round(raw_estimates[sec], 2)
        trim_amt = round(trimmed_flags.get(sec, 0.0), 2)
        bucket = "needs" if sec in NEEDS_CORE_SECTORS else ("savings" if sec == "Savings" else "wants")
        is_locked = sec in locked_map
        status = "trimmed" if trim_amt >= 1.0 else ("protected" if (overage_total > 0 and bucket == "needs") else "ok")
        draft_items.append({
            "category": sec,
            "bucket": bucket,
            "baseline_amount": orig,
            "recommended_amount": rec,
            "trim_amount": trim_amt,
            "status": status,
            "user_locked": is_locked,
            "existing_user_limit": round(locked_map[sec], 2) if is_locked else None,
        })

    planned_needs = round(sum(i["recommended_amount"] for i in draft_items if i["bucket"] == "needs"), 2)
    planned_wants = round(sum(i["recommended_amount"] for i in draft_items if i["bucket"] == "wants"), 2)
    planned_total_spend = round(planned_needs + planned_wants, 2)
    achievable_savings = round(max(0.0, template_ref_income - planned_total_spend - buffer_amount), 2)
    achievable_savings_total = round(achievable_savings + buffer_amount, 2)

    # ── Side-by-Side 50/30/20 Reference Scales (on core_income_base ONLY) ─────
    ref_base = template_ref_income
    standard_scale = {
        "label": "Standard Scale",
        "needs_pct": 50.0,
        "wants_pct": 30.0,
        "savings_pct": 20.0,
        "needs_amount": round(ref_base * 0.50, 2),
        "wants_amount": round(ref_base * 0.30, 2),
        "savings_amount": round(ref_base * 0.20, 2),
    }

    last_mk = clean_months[-1] if clean_months else None
    if last_mk:
        lm_needs = round(hist_core_needs[last_mk], 2)
        lm_wants = round(hist_core_wants[last_mk], 2)
        lm_total_core = lm_needs + lm_wants
        lm_income_used = ref_base if ref_base > 0 else max(lm_total_core, 1.0)
        lm_savings = round(lm_income_used - lm_total_core, 2)
        last_month_actual = {
            "label": "Last Month Actual",
            "month": last_mk[1],
            "year": last_mk[0],
            "needs_pct": round(lm_needs / lm_income_used * 100.0, 1) if lm_income_used > 0 else 0.0,
            "wants_pct": round(lm_wants / lm_income_used * 100.0, 1) if lm_income_used > 0 else 0.0,
            "savings_pct": round(lm_savings / lm_income_used * 100.0, 1) if lm_income_used > 0 else 0.0,
            "needs_amount": lm_needs,
            "wants_amount": lm_wants,
            "savings_amount": lm_savings,
            "excluded_pass_through": round(hist_excluded_pass_through[last_mk], 2),
            "excluded_debt_transfer": round(hist_excluded_debt[last_mk], 2),
        }
    else:
        last_month_actual = {
            "label": "Last Month Actual",
            "month": None,
            "year": None,
            "needs_pct": 0.0,
            "wants_pct": 0.0,
            "savings_pct": 0.0,
            "needs_amount": 0.0,
            "wants_amount": 0.0,
            "savings_amount": 0.0,
            "excluded_pass_through": 0.0,
            "excluded_debt_transfer": 0.0,
        }

    adaptive_plan_ratio = {
        "label": "Your Adaptive Plan",
        "needs_pct": round(planned_needs / ref_base * 100.0, 1) if ref_base > 0 else 0.0,
        "wants_pct": round(planned_wants / ref_base * 100.0, 1) if ref_base > 0 else 0.0,
        "savings_pct": round(achievable_savings_total / ref_base * 100.0, 1) if ref_base > 0 else 0.0,
        "needs_amount": planned_needs,
        "wants_amount": planned_wants,
        "savings_amount": achievable_savings_total,
    }

    periodic_warnings = detect_periodic_warnings(transactions, manual_events=manual_events, ref_date=today)

    return {
        "target_month": t_month,
        "target_year": t_year,
        "core_income_base": round(core_income_base, 2),
        "reference_income_used": round(ref_base, 2),
        "income_source": income_source,
        "needs_income_hint": core_income_base <= 0,
        "clean_months_count": clean_month_count,
        "learning_stage": learning_stage,
        "learning_label": learning_label,
        "buffer_pct": round(buffer_pct * 100.0, 1),
        "buffer_amount": buffer_amount,
        "target_savings_amount": achievable_savings,
        "target_savings_floor": target_savings_floor,
        "planned_total_spend": planned_total_spend,
        "overage_before_trim": overage_total,
        "rebalanced": overage_total > 0,
        "adaptive_draft": draft_items,
        "benchmark_50_30_20": {
            "core_income_base": round(ref_base, 2),
            "standard_scale": standard_scale,
            "last_month_actual": last_month_actual,
            "adaptive_plan": adaptive_plan_ratio,
        },
        "periodic_warnings": periodic_warnings,
    }
