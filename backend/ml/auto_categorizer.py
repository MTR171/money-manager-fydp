"""
Auto-categorization & Bangladesh MFS/Bank SMS + Receipt Text Parser.
Combines user-history matching (personal data) with an expanded keyword dictionary.
"""

import re
from datetime import datetime
from typing import Optional, List, Dict, Any

# keyword -> category mapping (case-insensitive)
KEYWORD_MAP = {
    # Food/Dining
    "food": "Food/Dining", "lunch": "Food/Dining", "dinner": "Food/Dining",
    "breakfast": "Food/Dining", "burger": "Food/Dining", "pizza": "Food/Dining",
    "rice": "Food/Dining", "dal": "Food/Dining", "biriyani": "Food/Dining",
    "biryani": "Food/Dining", "kacchi": "Food/Dining", "tehari": "Food/Dining",
    "chicken": "Food/Dining", "fish": "Food/Dining", "chai": "Food/Dining",
    "tea": "Food/Dining", "coffee": "Food/Dining", "snack": "Food/Dining",
    "restaurant": "Food/Dining", "cafe": "Food/Dining", "meal": "Food/Dining",
    "iftar": "Food/Dining", "sehri": "Food/Dining", "kfc": "Food/Dining",
    "pizza hut": "Food/Dining", "subway": "Food/Dining", "shawarma": "Food/Dining",
    "kebab": "Food/Dining", "foodpanda": "Food/Dining", "chaldal": "Food/Dining",
    "shwapno": "Food/Dining", "grocery": "Food/Dining", "groceries": "Food/Dining",
    "bazar": "Food/Dining", "khabaar": "Food/Dining", "nasta": "Food/Dining",
    "khana": "Food/Dining", "canteen": "Food/Dining", "mess meal": "Food/Dining",
    "খাবার": "Food/Dining", "নাস্তা": "Food/Dining", "বাজার": "Food/Dining",
    # Transport
    "rickshaw": "Transport", "cng": "Transport", "uber": "Transport",
    "pathao": "Transport", "shohoz": "Transport", "bus": "Transport",
    "train": "Transport", "ticket": "Transport", "fuel": "Transport",
    "petrol": "Transport", "octane": "Transport", "travel": "Transport",
    "taxi": "Transport", "ride": "Transport", "fare": "Transport",
    "biman": "Transport", "launch": "Transport", "ferry": "Transport",
    "metro": "Transport", "mrt": "Transport", "varha": "Transport",
    "ভাড়া": "Transport", "রিকশা": "Transport", "যাতায়াত": "Transport",
    # Utilities
    "wifi": "Utilities", "internet": "Utilities", "electricity": "Utilities",
    "bill": "Utilities", "recharge": "Utilities", "mobile": "Utilities",
    "gas": "Utilities", "water": "Utilities", "bkash": "Utilities",
    "nagad": "Utilities", "rocket": "Utilities", "sim": "Utilities",
    "registration": "Utilities", "fee": "Utilities", "charge": "Utilities",
    "desco": "Utilities", "dpdc": "Utilities", "nesco": "Utilities",
    "wasa": "Utilities", "titas": "Utilities", "link3": "Utilities",
    "amberit": "Utilities", "grameenphone": "Utilities", "robi": "Utilities",
    "banglalink": "Utilities", "teletalk": "Utilities", "flexiload": "Utilities",
    "বিদ্যুৎ": "Utilities", "বিল": "Utilities", "রিচার্জ": "Utilities",
    # Housing/Rent
    "rent": "Housing/Rent", "house": "Housing/Rent", "apartment": "Housing/Rent",
    "bari": "Housing/Rent", "mess": "Housing/Rent", "room": "Housing/Rent",
    "basha": "Housing/Rent", "flat": "Housing/Rent", "hostel": "Housing/Rent",
    "বাসা": "Housing/Rent", "ভাড়া বাসা": "Housing/Rent", "মেস": "Housing/Rent",
    # Entertainment
    "mlbb": "Entertainment", "game": "Entertainment", "gaming": "Entertainment",
    "movie": "Entertainment", "cinema": "Entertainment", "cineplex": "Entertainment",
    "netflix": "Entertainment", "spotify": "Entertainment", "youtube": "Entertainment",
    "party": "Entertainment", "concert": "Entertainment", "guitar": "Entertainment",
    "music": "Entertainment", "book": "Entertainment", "fun": "Entertainment",
    "tour": "Entertainment", "hangout": "Entertainment", "billiard": "Entertainment",
    # Healthcare
    "doctor": "Healthcare", "medicine": "Healthcare", "pharmacy": "Healthcare",
    "hospital": "Healthcare", "clinic": "Healthcare", "health": "Healthcare",
    "lazz pharma": "Healthcare", "diagnostic": "Healthcare", "test": "Healthcare",
    "ওষুধ": "Healthcare", "ডাক্তার": "Healthcare", "চিকিৎসা": "Healthcare",
    # Shopping
    "shopping": "Shopping", "clothes": "Shopping", "shirt": "Shopping",
    "pant": "Shopping", "shoes": "Shopping", "bag": "Shopping",
    "market": "Shopping", "daraz": "Shopping", "amazon": "Shopping",
    "aarong": "Shopping", "ecstasy": "Shopping", "yellow": "Shopping",
    "buy": "Shopping", "purchase": "Shopping", "কেনাকাটা": "Shopping",
}


def predict_category(
    note: str,
    amount: float = 0.0,
    user_id: Optional[int] = None,
    db: Any = None,
) -> Dict[str, Any]:
    """
    Predict transaction category from note text.
    Checks user's personal transaction history first, then global keyword map.
    Returns {"category": str, "confidence": float, "source": str}.
    """
    if not note or not note.strip():
        return {"category": "Other", "confidence": 0.0, "source": "default"}

    note_clean = note.strip()
    note_lower = note_clean.lower()

    # 1. Personalized match from user's own historical transactions
    if user_id is not None and db is not None:
        try:
            from models import Transaction
            past_txs = (
                db.query(Transaction.note, Transaction.category)
                .filter(
                    Transaction.user_id == user_id,
                    Transaction.note.isnot(None),
                    Transaction.note != "",
                )
                .order_by(Transaction.date.desc())
                .limit(300)
                .all()
            )
            cat_votes: Dict[str, int] = {}
            for past_note, past_cat in past_txs:
                pn = (past_note or "").strip().lower()
                if not pn or not past_cat:
                    continue
                if pn == note_lower:
                    return {"category": past_cat, "confidence": 0.96, "source": "personal_exact"}
                if len(pn) >= 3 and (pn in note_lower or note_lower in pn):
                    cat_votes[past_cat] = cat_votes.get(past_cat, 0) + 1
            if cat_votes:
                best_cat = max(cat_votes.items(), key=lambda x: x[1])[0]
                return {"category": best_cat, "confidence": 0.88, "source": "personal_history"}
        except Exception:
            pass

    # 2. Longest-phrase keyword matching
    sorted_keys = sorted(KEYWORD_MAP.keys(), key=len, reverse=True)
    for keyword in sorted_keys:
        if keyword in note_lower:
            conf = 0.90 if note_lower.startswith(keyword) else 0.85
            return {"category": KEYWORD_MAP[keyword], "confidence": conf, "source": "keyword"}

    # 3. Partial token match
    tokens = re.split(r"[\s,.\-/():]+", note_lower)
    for token in tokens:
        if token and token in KEYWORD_MAP:
            return {"category": KEYWORD_MAP[token], "confidence": 0.75, "source": "token"}

    return {"category": "Other", "confidence": 0.0, "source": "default"}


_SECONDARY_AMOUNT_PREFIX_RE = re.compile(
    r"(?:fee|charge|comm(?:ission)?|vat|tax|bal(?:ance)?|new\s+bal(?:ance)?|curr(?:ent)?\s+bal(?:ance)?|"
    r"avbl\.?\s*bal(?:ance)?|available\s+bal(?:ance)?|limit|min(?:imum)?|max(?:imum)?)\s*[:.\-]?\s*$",
    re.IGNORECASE,
)

_OTP_KEYWORDS = (
    "otp", "verification code", "one time password", "one-time password",
    "pin reset", "secret code", "security code", "do not share", "never share",
    "login code", "2fa", "passcode", "verify your",
)

_TX_CONFIRMED_SIGNALS = (
    "trxid", "trx id", "txnid", "txn id", "ref id",
    "cash out", "cash-out", "cashout", "cash in", "cash-in", "cashin",
    "send money", "send-money", "money received", "you have received",
    "received tk", "received bdt", "received ৳", "received from",
    "debited", "credited", "payment tk", "payment bdt", "payment ৳",
    "payment of", "paid tk", "paid bdt", "paid ৳", "bill pay",
    "recharge successful", "mobile recharge", "purchase of",
)


_BANGLA_TO_ENGLISH_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")


def normalize_bangla_digits(text: str) -> str:
    """Normalize Bangla numerals (০-৯) to ASCII numerals (0-9) before SMS extraction."""
    if not text:
        return ""
    return text.translate(_BANGLA_TO_ENGLISH_DIGITS)


def detect_mfs_provider(text: str, sender: str = "") -> str:
    """Detect Bangladesh MFS / Bank provider case-insensitively from sender and SMS body."""
    combined = normalize_bangla_digits(f"{sender or ''} {text or ''}").lower()
    if any(k in combined for k in ("bkash", "b-kash", "b kash", "16247")):
        return "bKash"
    if any(k in combined for k in ("nagad", "16167")):
        return "Nagad"
    if any(k in combined for k in ("rocket", "dbbl", "16216", "dutch-bangla", "dutch bangla")):
        return "Rocket"
    if any(k in combined for k in ("credited", "debited", "a/c", "account", "card", "citybank", "brac", "ebl", "islami bank", "sonali", "scb", "bank")):
        return "Bank"
    return "Receipt/SMS"


def is_non_transaction_sms(text: str) -> bool:
    """Return True for OTPs, security alerts, or balance-only SMS that should not log transactions."""
    low = normalize_bangla_digits(text).lower()
    if any(k in low for k in _OTP_KEYWORDS) and not any(sig in low for sig in _TX_CONFIRMED_SIGNALS):
        return True
    # Balance-only check SMS with no transaction action verb
    if any(k in low for k in ("your balance is", "current balance", "available balance")) and not any(
        sig in low for sig in _TX_CONFIRMED_SIGNALS
    ):
        return True
    return False


def _extract_amount(text: str) -> Optional[float]:
    """
    Extract primary transaction amount supporting Tk, Tk., Tk:, BDT, ৳, Taka, টাকা, Rs.
    Prefers non-fee/non-balance amounts so 'Fee Tk 0.00' or 'Bal Tk 1,200.00' don't hijack the amount.
    """
    norm = normalize_bangla_digits(text)
    primary_candidates: List[float] = []
    secondary_candidates: List[float] = []

    currency_patterns = [
        r"(?:tk\.?|bdt|৳|rs\.?)\s*[:\-]?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)",
        r"([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:tk\.?\b|bdt\b|৳|taka\b|টাকা)",
    ]
    for pat in currency_patterns:
        for m in re.finditer(pat, norm, re.IGNORECASE):
            try:
                val = float(m.group(1).replace(",", ""))
            except ValueError:
                continue
            if val <= 0:
                continue
            prefix = norm[max(0, m.start() - 22):m.start()]
            if _SECONDARY_AMOUNT_PREFIX_RE.search(prefix):
                secondary_candidates.append(val)
            else:
                primary_candidates.append(val)

    if primary_candidates:
        return primary_candidates[0]

    # Explicit labeled amount fallback (e.g. "Amount: 500.00", "Total: 1,200")
    labeled_pat = r"(?:amount|total|net\s+payable|grand\s+total)\s*[:\-]\s*(?:tk\.?|bdt|৳|rs\.?)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)"
    m_lbl = re.search(labeled_pat, norm, re.IGNORECASE)
    if m_lbl:
        try:
            val = float(m_lbl.group(1).replace(",", ""))
            if val > 0:
                return val
        except ValueError:
            pass

    if secondary_candidates:
        # Never treat a pure "limit"/"balance" SMS without a transaction verb as a transaction
        low = norm.lower()
        if any(sig in low for sig in _TX_CONFIRMED_SIGNALS):
            return secondary_candidates[0]
    return None


def _extract_date_iso(text: str) -> str:
    norm = normalize_bangla_digits(text)
    m_iso = re.search(r"\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b", norm)
    if m_iso:
        y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        try:
            return datetime(y, mo, d, 12, 0).strftime("%Y-%m-%dT12:00:00.000Z")
        except ValueError:
            pass
    m_dmy = re.search(r"\b(\d{1,2})[-/](\d{1,2})[-/](20\d{2})\b", norm)
    if m_dmy:
        d, mo, y = int(m_dmy.group(1)), int(m_dmy.group(2)), int(m_dmy.group(3))
        try:
            return datetime(y, mo, d, 12, 0).strftime("%Y-%m-%dT12:00:00.000Z")
        except ValueError:
            pass
    return datetime.utcnow().strftime("%Y-%m-%dT12:00:00.000Z")


def parse_sms_or_receipt(
    raw_text: str,
    user_id: Optional[int] = None,
    db: Any = None,
    sender: str = "",
    single_message: bool = False,
) -> List[Dict[str, Any]]:
    """
    Parse Bangladeshi MFS/Bank SMS messages (bKash, Nagad, Rocket, 16216, DBBL, Bank)
    or receipt OCR text into structured transaction drafts.
    """
    if not raw_text or not raw_text.strip():
        return []

    text = normalize_bangla_digits(raw_text.strip())
    norm_sender = normalize_bangla_digits(sender)
    if single_message:
        chunks = [text]
    else:
        chunks = [c.strip() for c in re.split(r"\n\s*\n+", text) if c.strip()]
        if len(chunks) == 1:
            lines = [l.strip() for l in text.splitlines() if l.strip()]
            sms_like_lines = [
                l for l in lines
                if re.search(r"\b(bkash|b-kash|nagad|rocket|dbbl|16216|received|cash[\s-]?in|cash[\s-]?out|send[\s-]?money|payment|debited|credited|recharge)\b", l, re.IGNORECASE)
                and _extract_amount(l)
            ]
            if len(sms_like_lines) > 1:
                chunks = sms_like_lines

    parsed: List[Dict[str, Any]] = []
    for chunk in chunks:
        if is_non_transaction_sms(chunk):
            continue

        amt = _extract_amount(chunk)
        if amt is None:
            total_line = re.search(r"(?:total|payable|grand\s+total|net\s+payable)\D{0,15}([0-9][0-9,]*(?:\.[0-9]{1,2})?)", chunk, re.IGNORECASE)
            if total_line:
                try:
                    amt = float(total_line.group(1).replace(",", ""))
                except ValueError:
                    amt = None
        if amt is None or amt <= 0:
            continue

        low = chunk.lower()
        provider = detect_mfs_provider(chunk, sender=norm_sender)

        income_signals = (
            "you have received", "money received", "received from",
            "received tk", "received bdt", "received ৳", "cash in", "cash-in",
            "cashin", "add money", "credited", "deposit", "refund", "remittance",
            "salary", "bonus", "পেয়েছেন",
        )
        expense_signals = (
            "cash out", "cash-out", "cashout", "send money", "send-money",
            "sent tk", "sent bdt", "sent ৳", "sent to", "payment", "paid",
            "pay bill", "bill pay", "debited", "debit", "purchase", "recharge",
            "airtime", "transfer to", "withdrawn", "total", "payable",
        )
        has_income = any(sig in low for sig in income_signals) or bool(re.search(r"\breceived\b", low))
        has_expense = any(sig in low for sig in expense_signals)
        tx_type = "expense"
        if has_income and not any(
            es in low for es in (
                "cash out", "cash-out", "cashout", "payment", "send money", "send-money",
                "sent to", "sent tk", "sent bdt", "sent ৳", "debited", "purchase",
                "recharge", "bill pay", "pay bill", "withdrawn",
            )
        ):
            tx_type = "income"
        elif has_expense:
            tx_type = "expense"

        merchant_match = re.search(r"(?:to|at|from|merchant|ref)[:\s]+([A-Za-z0-9 ._\-&]{2,40})", chunk, re.IGNORECASE)
        if merchant_match:
            merchant = merchant_match.group(1).strip(" .,-")
            note = f"{provider}: {merchant}"
        else:
            first_line = chunk.splitlines()[0][:65].strip()
            note = f"{provider} - {first_line}" if provider != "Receipt/SMS" else first_line

        cat_pred = predict_category(chunk, amt, user_id=user_id, db=db)
        if cat_pred["category"] == "Other":
            if "recharge" in low or "bill" in low or "airtime" in low:
                cat_pred["category"] = "Utilities"

        parsed.append({
            "amount": round(amt, 2),
            "type": tx_type,
            "category": cat_pred["category"],
            "confidence": cat_pred["confidence"],
            "date": _extract_date_iso(chunk),
            "note": note[:120],
            "provider": provider,
        })

    return parsed
