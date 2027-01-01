"""
Centralized Canonical Category Normalization & Alias Mapping helper.

Zero circular imports (no imports from database, auth, models, or routers).
Shared across transaction creation, Smart Quick Add, CSV import, Adaptive Budget
Draft, Budgets spending aggregation, Reports/Analytics, and AI summaries.
"""
from __future__ import annotations

import re
from typing import Dict, List, Optional

CANONICAL_CATEGORIES: List[str] = [
    "Food/Dining",
    "Tea/Snacks",
    "Entertainment",
    "Housing/Rent",
    "Transport",
    "Utilities",
    "Healthcare",
    "Shopping",
    "Education",
    "Other",
]

CATEGORY_ALIASES: Dict[str, List[str]] = {
    "Food/Dining": [
        "food/dining",
        "meals/canteen",
        "meals",
        "canteen",
        "food",
        "dining",
        "lunch",
        "dinner",
        "breakfast",
        "restaurant",
        "mess food",
    ],
    "Tea/Snacks": [
        "tea/snacks",
        "snacks",
        "tea",
        "coffee",
        "cha",
        "tiffin",
        "biscuits",
    ],
    "Entertainment": [
        "entertainment",
        "hangout",
        "adda",
        "party",
        "movies",
        "gaming",
        "gaming/subs",
        "fun",
        "outing",
        "games",
    ],
    "Housing/Rent": [
        "housing/rent",
        "rent",
        "house rent",
        "hostel",
        "mess",
        "mess/rent",
        "seat rent",
        "accommodation",
        "housing",
    ],
    "Transport": [
        "transport",
        "travel",
        "rickshaw",
        "bus",
        "uber",
        "pathao",
        "commute",
        "fare",
        "transport/travel",
    ],
    "Utilities": [
        "utilities",
        "bills",
        "wifi",
        "internet",
        "electricity",
        "recharge",
        "mobile",
        "utility",
        "net/recharge",
    ],
    "Healthcare": [
        "healthcare",
        "medical",
        "medicine",
        "doctor",
        "pharmacy",
        "health",
    ],
    "Shopping": [
        "shopping",
        "clothes",
        "gadgets",
        "market",
        "purchase",
        "groceries",
    ],
    "Education": [
        "education",
        "edu",
        "edu fees",
        "edu fee",
        "edu fee (separate)",
        "semester",
        "semester fee",
        "semester/exam fees",
        "registration",
        "registration fee",
        "registration fees",
        "tuition",
        "tuition fee",
        "exam fee",
        "retake",
        "retake fee",
        "admission",
        "university",
        "books",
        "stationery",
        "photocopy",
        "lab sheet",
        "course fee",
        "academic",
    ],
}

# Flat lowercase alias -> canonical map for O(1) exact lookup
_ALIAS_LOOKUP: Dict[str, str] = {}
for _canonical, _aliases in CATEGORY_ALIASES.items():
    _ALIAS_LOOKUP[_canonical.lower()] = _canonical
    for _alias in _aliases:
        _ALIAS_LOOKUP[_alias.strip().lower()] = _canonical

# Strong education/semester fee keywords that trigger smart note override even
# when raw category was saved as 'Utilities' or 'Other'.
_EDU_FEE_NOTE_RE = re.compile(
    r"(?:\bregistration\s*fees?\b|\bsemester\s*fees?\b|\bsemester\b|\btuition\s*fees?\b|"
    r"\btuition\b|\bretake\s*fees?\b|\bretake\b|\bexam\s*fees?\b|\bedu\s*fees?\b|"
    r"\bcourse\s*fees?\b|\badmission\s*fees?\b|\badmission\b|\bform\s*fill\b|"
    r"সেমিস্টার|পরীক্ষা|রেজিস্ট্রেশন|রিটেক|শিক্ষা\s*ফি|টিউশন\s*ফি|ভর্তি\s*ফি)",
    re.IGNORECASE,
)

# Keywords indicating periodic/large earmarked education fees (vs small stationery/books)
PERIODIC_EDU_FEE_KEYWORDS_RE = _EDU_FEE_NOTE_RE


def is_periodic_education_note(note: Optional[str]) -> bool:
    return bool(_EDU_FEE_NOTE_RE.search((note or "").strip()))


def normalize_category(name: Optional[str], note: Optional[str] = "") -> str:
    """
    Normalize a category name into its canonical sector using alias mapping +
    smart note override for strong Education / Semester fee keywords.

    Unrecognized non-empty custom category names are preserved as-is so user
    custom categories are never lost. Empty values fall back to 'Other'.
    """
    raw = " ".join(str(name or "").split())
    note_str = " ".join(str(note or "").split())
    lower = raw.lower()

    # Smart note override for Education / Semester fees misfiled under Utilities/Other/empty
    if note_str and (not lower or lower in ("utilities", "utility", "bills", "other")):
        if _EDU_FEE_NOTE_RE.search(note_str):
            return "Education"

    if not raw:
        return "Other"

    # Preserve regular Savings/Goal Contribution exact label
    if lower == "savings/goal contribution":
        return "Savings/Goal Contribution"

    # Direct case-insensitive alias match
    mapped = _ALIAS_LOOKUP.get(lower)
    if mapped:
        return mapped

    # Preserve custom user categories cleanly if unrecognized
    return raw
