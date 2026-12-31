"""
Deterministic Stage-A parser for Bangla, Banglish, and English voice/text finance entries.
Zero FastAPI or auth imports (safe against circular imports).
"""

from datetime import date, datetime, timedelta, timezone
import re
from typing import Any, Dict, List, Optional, Tuple
try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore

_BANGLA_TO_ENGLISH_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")

_CURRENCY_TOKEN_RE = re.compile(
    r"(?:৳|\btk\.?\b|\btaka\b|\bbdt\b|টাকার|টাকা)",
    re.IGNORECASE,
)

# Multi-item separators that should delegate to Stage B Gemini
_MULTI_SPLIT_RE = re.compile(r"[,;\n।]|\s+(?:এবং|আর|and|plus)\s+", re.IGNORECASE)

_INCOME_KEYWORDS = (
    "বেতন", "স্যালারি", "পেলাম", "পেয়েছি", "পেয়েছি", "ঢুকেছে", "ইনকাম", "আয়", "আয়",
    "বোনাস", "রিফান্ড", "উপহার পেলাম", "salary", "income", "received", "pelam",
    "peyechi", "bonus", "refund", "earned", "allowance", "freelance", "deposited",
)

_LOAN_LENT_KEYWORDS = ("ধার দিলাম", "ধার দিয়েছি", "ধার দিয়েছি", "পাওনা", "dhar dilam", "lent")
_LOAN_BORROW_KEYWORDS = ("ধার নিলাম", "ধার নিয়েছি", "ধার নিয়েছি", "দেনা", "dhar nilam", "borrowed")
_LOAN_GENERIC_KEYWORDS = ("ধার", "লোন", "loan", "dhar")

_TRANSFER_KEYWORDS = (
    "ট্রান্সফার", "স্থানান্তর", "ক্যাশ আউট", "ক্যাশআউট", "ক্যাশ ইন", "ক্যাশইন",
    "transfer", "cash out", "cashout", "cash in", "cashin", "send to wallet",
    "withdraw", "উত্তোলন",
)

# Ordered carefully so specific Housing/Rent matches before generic Transport "ভাড়া"
_CATEGORY_RULES: List[Tuple[str, Tuple[str, ...]]] = [
    ("Housing/Rent", ("বাসা ভাড়া", "বাসা ভাড়া", "মেস ভাড়া", "মেস ভাড়া", "রুম ভাড়া", "রুম ভাড়া", "হোস্টেল", "rent", "hostel", "housing", "flat", "apartment")),
    ("Utilities", ("বিল", "ওয়াইফাই", "ওয়াইফাই", "ইন্টারনেট", "বিদ্যুৎ", "কারেন্ট", "গ্যাস", "পানি", "রিচার্জ", "ফ্লেক্সিলোড", "মিনিট", "এমবি", "ডাটা", "wifi", "internet", "electricity", "gas", "water", "recharge", "mobile", "bill", "utility")),
    ("Healthcare", ("ওষুধ", "ঔষধ", "ডাক্তার", "হাসপাতাল", "মেডিসিন", "ফার্মেসি", "টেস্ট", "medicine", "doctor", "hospital", "pharmacy", "medical", "health", "clinic")),
    ("Transport", ("রিকশা", "রিক্সা", "অটো", "বাস", "সিএনজি", "উবার", "পাঠাও", "বাইক", "মেট্রো", "ট্রেন", "ভাড়া", "ভাড়া", "তেল", "পেট্রোল", "ফুয়েল", "ফুয়েল", "rickshaw", "riksa", "bus", "cng", "uber", "pathao", "metro", "train", "fuel", "petrol", "vara", "bhara", "transport")),
    ("Food/Dining", ("নাস্তা", "সকালের নাস্তা", "খাবার", "দুপুরের খাবার", "রাতের খাবার", "ভাত", "বিরিয়ানি", "বিরিয়ানি", "চা", "কফি", "বার্গার", "পিৎজা", "ফাস্টফুড", "হোটেল", "রেস্টুরেন্ট", "বাজার", "সবজি", "ফল", "মাছ", "মাংস", "ডিম", "দুধ", "nasta", "food", "meal", "lunch", "dinner", "breakfast", "snack", "burger", "pizza", "biryani", "cha", "tea", "coffee", "bazar", "grocery", "groceries", "khelam")),
    ("Shopping", ("কেনাকাটা", "শপিং", "জামা", "শার্ট", "প্যান্ট", "জুতা", "পাঞ্জাবি", "কাপড়", "কাপড়", "দারাজ", "গিফট", "shopping", "clothes", "shirt", "pant", "shoes", "daraz", "dress", "gadget", "gift")),
    ("Entertainment", ("সিনেমা", "মুভি", "গেম", "টিকিট", "আড্ডা", "ট্যুর", "ঘুরতে", "কনসার্ট", "movie", "cinema", "game", "gaming", "ticket", "netflix", "spotify", "tour", "hangout", "entertainment")),
]

# Weekdays (Monday=0 .. Sunday=6)
_WEEKDAY_ALIASES: Dict[str, int] = {
    "monday": 0, "mon": 0, "সোমবার": 0, "সোম": 0, "sombar": 0,
    "tuesday": 1, "tue": 1, "মঙ্গলবার": 1, "মঙ্গল": 1, "mongolbar": 1,
    "wednesday": 2, "wed": 2, "বুধবার": 2, "বুধ": 2, "budhbar": 2,
    "thursday": 3, "thu": 3, "বৃহস্পতিবার": 3, "বৃহস্পতি": 3, "brihospotibar": 3,
    "friday": 4, "fri": 4, "শুক্রবার": 4, "শুক্র": 4, "shukrobar": 4,
    "saturday": 5, "sat": 5, "শনিবার": 5, "শনি": 5, "shonibar": 5,
    "sunday": 6, "sun": 6, "রবিবার": 6, "রবি": 6, "robibar": 6,
}

# Wallet alias rules (order matters for "নগদ" ambiguity handling)
_CASH_ALIASES = ("নগদ টাকা", "নগদ টাকায়", "নগদ টাকায়", "হাতে", "হাত থেকে", "ক্যাশে", "ক্যাশ", "পকেটে", "cash")
_NAGAD_EXPLICIT_ALIASES = ("নগদে", "নগদ থেকে", "নগদ দিয়ে", "নগদ দিয়ে", "নগদ অ্যাপ", "নগদ একাউন্ট", "নগদ অ্যাকাউন্ট", "nagad", "16167")
_BKASH_ALIASES = ("বিকাশে", "বিকাশ থেকে", "বিকাশ দিয়ে", "বিকাশ দিয়ে", "বিকাশ", "bkash", "b-kash", "b kash", "16247")
_ROCKET_ALIASES = ("রকেটে", "রকেট থেকে", "রকেট দিয়ে", "রকেট দিয়ে", "রকেট", "rocket", "dbbl", "16216", "dutch-bangla", "dutch bangla")
_BANK_ALIASES = ("ব্যাংকে", "ব্যাংক থেকে", "ব্যাংক", "কার্ড", "bank", "card")


def normalize_bangla_digits(text: str) -> str:
    """Convert Bangla numerals (০-৯) to ASCII digits (0-9)."""
    if not text:
        return ""
    return text.translate(_BANGLA_TO_ENGLISH_DIGITS)


def resolve_reference_date(client_date: Optional[str] = None, tz_name: str = "Asia/Dhaka") -> date:
    """Resolve today's reference date in Asia/Dhaka (or provided client_date YYYY-MM-DD)."""
    if client_date:
        cleaned = normalize_bangla_digits(str(client_date).strip())
        m = re.match(r"^(\d{4}-\d{2}-\d{2})", cleaned)
        if m:
            try:
                return datetime.strptime(m.group(1), "%Y-%m-%d").date()
            except ValueError:
                pass
    if ZoneInfo is not None and tz_name:
        try:
            return datetime.now(ZoneInfo(tz_name)).date()
        except Exception:
            pass
    # Safe UTC+6 fallback for Asia/Dhaka when system tzdata is unavailable
    return (datetime.now(timezone.utc) + timedelta(hours=6)).date()


_MONTH_NAME_MAP: Dict[str, int] = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}

_MONTH_NAMES_PATTERN = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
_TEXT_DMY_RE = re.compile(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+({_MONTH_NAMES_PATTERN})\.?(?:\s*,?\s*(20\d{{2}}))?\b", re.IGNORECASE)
_TEXT_MDY_RE = re.compile(rf"\b({_MONTH_NAMES_PATTERN})\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?(?:\s*,?\s*(20\d{{2}}))?\b", re.IGNORECASE)


def extract_relative_date(text: str, ref_date: date) -> Tuple[str, bool]:
    """
    Extract explicit or relative Bangla/Banglish/English date from text.
    Supports numeric (YYYY-MM-DD, DD/MM/YYYY) and textual dates (e.g. '31 December 2026', 'Dec 31, 2026').
    Returns (YYYY-MM-DD, was_explicitly_mentioned).
    """
    norm = normalize_bangla_digits(text or "")
    low = norm.lower()

    m_iso = re.search(r"\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b", norm)
    if m_iso:
        y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        try:
            return date(y, mo, d).strftime("%Y-%m-%d"), True
        except ValueError:
            pass

    m_dmy = re.search(r"\b(\d{1,2})[-/](\d{1,2})[-/](20\d{2})\b", norm)
    if m_dmy:
        d, mo, y = int(m_dmy.group(1)), int(m_dmy.group(2)), int(m_dmy.group(3))
        try:
            return date(y, mo, d).strftime("%Y-%m-%d"), True
        except ValueError:
            pass

    m_tdmy = _TEXT_DMY_RE.search(norm)
    if m_tdmy:
        d = int(m_tdmy.group(1))
        mo = _MONTH_NAME_MAP.get(m_tdmy.group(2).lower(), 0)
        y = int(m_tdmy.group(3)) if m_tdmy.group(3) else ref_date.year
        if mo:
            try:
                return date(y, mo, d).strftime("%Y-%m-%d"), True
            except ValueError:
                pass

    m_tmdy = _TEXT_MDY_RE.search(norm)
    if m_tmdy:
        mo = _MONTH_NAME_MAP.get(m_tmdy.group(1).lower(), 0)
        d = int(m_tmdy.group(2))
        y = int(m_tmdy.group(3)) if m_tmdy.group(3) else ref_date.year
        if mo:
            try:
                return date(y, mo, d).strftime("%Y-%m-%d"), True
            except ValueError:
                pass

    # Check day before yesterday first so "পরশু" / "গতকাল" don't collide
    if any(k in low for k in ("পরশুদিন", "পরশু", "porshudin", "porshu", "day before yesterday")):
        return (ref_date - timedelta(days=2)).strftime("%Y-%m-%d"), True
    if any(k in low for k in ("গতকাল", "গত কাল", "gotokal", "yesterday")) or re.search(r"\bkal\b", low):
        return (ref_date - timedelta(days=1)).strftime("%Y-%m-%d"), True
    if any(k in low for k in ("আজকে", "আজ", "ajke", "ajk", "today")) or re.search(r"\baj\b", low):
        return ref_date.strftime("%Y-%m-%d"), True

    for alias, weekday_idx in _WEEKDAY_ALIASES.items():
        if alias.isascii():
            if re.search(rf"\b{re.escape(alias)}\b", low):
                delta = (ref_date.weekday() - weekday_idx) % 7
                return (ref_date - timedelta(days=delta)).strftime("%Y-%m-%d"), True
        elif alias in low:
            delta = (ref_date.weekday() - weekday_idx) % 7
            return (ref_date - timedelta(days=delta)).strftime("%Y-%m-%d"), True

    return ref_date.strftime("%Y-%m-%d"), False


def _canonical_wallet_kind(w: Dict[str, Any]) -> str:
    w_type = str(w.get("type") or "other").strip().lower()
    w_name = str(w.get("name") or "").strip().lower()
    if w_type == "other" and "rocket" in w_name:
        return "rocket"
    if w_type in ("bkash", "nagad", "rocket", "cash", "bank"):
        return w_type
    if any(k in w_name for k in ("bkash", "b-kash", "বিকাশ")):
        return "bkash"
    if any(k in w_name for k in ("nagad", "নগদ")):
        return "nagad"
    if any(k in w_name for k in ("rocket", "রকেট", "dbbl")):
        return "rocket"
    if any(k in w_name for k in ("cash", "ক্যাশ")):
        return "cash"
    if any(k in w_name for k in ("bank", "ব্যাংক")):
        return "bank"
    return "other"


def _find_wallet_by_kind(wallets: List[Dict[str, Any]], kind: str) -> Optional[Dict[str, Any]]:
    # Prefer exact type match first, then alias/legacy type='other' name match (e.g. Rocket)
    for w in wallets:
        if str(w.get("type") or "").strip().lower() == kind:
            return w
    for w in wallets:
        if _canonical_wallet_kind(w) == kind:
            return w
    return None


def is_ambiguous_nagod(text: str) -> bool:
    """
    Return True when standalone Bangla 'নগদ' appears WITHOUT disambiguators:
      - Cash disambiguators: 'নগদ টাকা', 'হাতে', 'cash'
      - Nagad disambiguators: 'নগদে', 'নগদ থেকে', 'নগদ দিয়ে', 'নগদ অ্যাপ', 'nagad'
    """
    low = normalize_bangla_digits(text or "").lower()
    if "নগদ" not in low:
        return False
    if any(k in low for k in _CASH_ALIASES):
        return False
    if any(k in low for k in _NAGAD_EXPLICIT_ALIASES):
        return False
    return True


def resolve_wallet_from_text(
    text: str,
    wallets: List[Dict[str, Any]],
) -> Tuple[Optional[int], Optional[str], bool]:
    """
    Resolve wallet from Bangla/Banglish/English text against the user's real DB wallets.
    Returns (wallet_id, wallet_label, is_ambiguous).
    """
    low = normalize_bangla_digits(text or "").lower()
    if not low.strip():
        return None, None, False

    # 1. Explicit Cash phrases first (so "নগদ টাকা" ALWAYS maps to Cash, NOT Nagad)
    if any(k in low for k in _CASH_ALIASES):
        w = _find_wallet_by_kind(wallets, "cash")
        return (w["id"], w["name"], False) if w else (None, "Cash", False)

    # 2. Explicit Nagad phrases ("নগদে", "নগদ থেকে", "nagad")
    if any(k in low for k in _NAGAD_EXPLICIT_ALIASES):
        w = _find_wallet_by_kind(wallets, "nagad")
        return (w["id"], w["name"], False) if w else (None, "Nagad", False)

    # 3. Ambiguous bare "নগদ" -> flag for review instead of guessing
    if "নগদ" in low:
        return None, "Nagad / Cash?", True

    # 4. bKash, Rocket (supports legacy type='other' wallets named 'Rocket'), Bank
    if any(k in low for k in _BKASH_ALIASES):
        w = _find_wallet_by_kind(wallets, "bkash")
        return (w["id"], w["name"], False) if w else (None, "bKash", False)
    if any(k in low for k in _ROCKET_ALIASES):
        w = _find_wallet_by_kind(wallets, "rocket")
        return (w["id"], w["name"], False) if w else (None, "Rocket", False)
    if any(k in low for k in _BANK_ALIASES):
        w = _find_wallet_by_kind(wallets, "bank")
        return (w["id"], w["name"], False) if w else (None, "Bank", False)

    # 5. Match user's custom wallet names directly
    for w in wallets:
        name_low = str(w.get("name") or "").strip().lower()
        if len(name_low) >= 3 and name_low in low:
            return w["id"], w["name"], False

    return None, None, False


def _match_category(text: str, allowed_categories: List[str]) -> str:
    low = normalize_bangla_digits(text or "").lower()
    for cat_name, keywords in _CATEGORY_RULES:
        if cat_name in allowed_categories and any(k in low for k in keywords):
            return cat_name
    for allowed in allowed_categories:
        if allowed.lower() in low:
            return allowed
    return "Other" if "Other" in allowed_categories else (allowed_categories[0] if allowed_categories else "Other")


def _extract_amounts(text: str) -> List[float]:
    norm = normalize_bangla_digits(text or "")
    # Ignore phone-like numbers (8+ consecutive digits) and ISO/DMY dates when counting amounts
    stripped = re.sub(r"\b20\d{2}[-/]\d{1,2}[-/]\d{1,2}\b", " ", norm)
    stripped = re.sub(r"\b\d{1,2}[-/]\d{1,2}[-/]20\d{2}\b", " ", stripped)
    stripped = re.sub(r"\b\d{8,}\b", " ", stripped)
    nums: List[float] = []
    for m in re.finditer(r"(\d[\d,]*(?:\.\d{1,2})?)", stripped):
        try:
            val = float(m.group(1).replace(",", ""))
        except ValueError:
            continue
        if val > 0:
            nums.append(val)
    return nums


def _build_clean_note(text: str, category: str) -> str:
    cleaned = normalize_bangla_digits(text or "")
    cleaned = _CURRENCY_TOKEN_RE.sub(" ", cleaned)
    cleaned = re.sub(r"\b20\d{2}[-/]\d{1,2}[-/]\d{1,2}\b", " ", cleaned)
    cleaned = re.sub(r"\b\d{1,2}[-/]\d{1,2}[-/]20\d{2}\b", " ", cleaned)
    cleaned = re.sub(r"\b\d[\d,]*(?:\.\d{1,2})?\b", " ", cleaned)
    for token in (
        "আজকে", "আজ", "গতকাল", "গত কাল", "পরশুদিন", "পরশু",
        "ajke", "ajk", "today", "yesterday", "gotokal", "porshudin", "porshu",
        "বিকাশে", "বিকাশ থেকে", "বিকাশ দিয়ে", "বিকাশ দিয়ে", "বিকাশ",
        "নগদে", "নগদ থেকে", "নগদ টাকায়", "নগদ টাকায়", "নগদ টাকা", "নগদ",
        "রকেটে", "রকেট থেকে", "রকেট", "ক্যাশে", "ক্যাশ", "হাতে",
        "bkash", "nagad", "rocket", "cash", "দিলাম", "দিয়েছি", "দিয়েছি", "খরচ", "হলো", "হল",
    ):
        cleaned = re.sub(re.escape(token), " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ,.-।:;")
    return (cleaned[:80] or category).strip()


def apply_nagod_ambiguity_guard(item: Dict[str, Any], source_text: str) -> Dict[str, Any]:
    """
    Post-guard applied to both Stage A and Stage B outputs so ambiguous bare 'নগদ'
    never silently commits to Nagad or Cash without user review.
    """
    if not is_ambiguous_nagod(source_text):
        return item
    review_fields = list(item.get("needs_review_fields") or [])
    if "wallet_id" not in review_fields:
        review_fields.append("wallet_id")
    item["needs_review_fields"] = review_fields
    item["confidence"] = "medium"
    item["wallet_id"] = None
    item["wallet_label"] = "Nagad / Cash?"
    return item


def try_fast_parse_single_entry(
    raw_text: str,
    wallets: List[Dict[str, Any]],
    allowed_categories: List[str],
    ref_date: date,
) -> Optional[List[Dict[str, Any]]]:
    """
    Stage A deterministic fast path for obvious single-line expense/income inputs.
    Returns None for multi-item strings, transfers, loans, or ambiguous prose so Stage B Gemini runs.
    """
    text = normalize_bangla_digits((raw_text or "").strip())
    if not text or len(text) > 140:
        return None

    # Delegate multi-item text, transfers, and loans to Stage B Gemini
    if _MULTI_SPLIT_RE.search(text):
        return None

    low = text.lower()
    if any(k in low for k in _TRANSFER_KEYWORDS):
        return None
    if any(k in low for k in (*_LOAN_LENT_KEYWORDS, *_LOAN_BORROW_KEYWORDS, *_LOAN_GENERIC_KEYWORDS)):
        return None

    amounts = _extract_amounts(text)
    if len(amounts) != 1:
        return None
    amount = round(amounts[0], 2)
    if amount <= 0:
        return None

    tx_date, _ = extract_relative_date(text, ref_date)
    wallet_id, wallet_label, ambiguous_wallet = resolve_wallet_from_text(text, wallets)
    entry_kind = "income" if any(k in low for k in _INCOME_KEYWORDS) else "expense"
    category = _match_category(text, allowed_categories)
    if entry_kind == "income" and category == "Food/Dining" and any(k in low for k in ("বেতন", "স্যালারি", "salary", "বোনাস", "bonus")):
        category = "Other"
    note = _build_clean_note(text, category)

    review_fields: List[str] = []
    confidence = "high"
    if ambiguous_wallet:
        review_fields.append("wallet_id")
        confidence = "medium"
    elif wallet_id is None and wallet_label is not None:
        # User mentioned a wallet alias (e.g. bKash) that doesn't exist in DB yet
        review_fields.append("wallet_id")
        confidence = "medium"

    item: Dict[str, Any] = {
        "temp_id": "item-1",
        "entry_kind": entry_kind,
        "amount": amount,
        "category": category,
        "wallet_id": wallet_id,
        "wallet_label": wallet_label,
        "to_wallet_id": None,
        "person_name": None,
        "loan_direction": None,
        "date": tx_date,
        "note": note,
        "confidence": confidence,
        "needs_review_fields": review_fields,
        "possible_duplicate": False,
    }
    return [item]
