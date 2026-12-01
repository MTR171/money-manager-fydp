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


def _extract_amount(text: str) -> Optional[float]:
    patterns = [
        r"(?:amount[:\s]*(?:tk\.?|bdt|৳)?|total[:\s]*(?:tk\.?|bdt|৳)?|net\s+payable[:\s]*|grand\s+total[:\s]*|paid[:\s]*(?:tk\.?|bdt|৳)?|tk\.?|bdt|৳|rs\.?)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)",
        r"([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:tk\.?|bdt|৳|taka)",
    ]
    for pat in patterns:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            try:
                val = float(m.group(1).replace(",", ""))
                if val > 0:
                    return val
            except ValueError:
                pass
    return None


def _extract_date_iso(text: str) -> str:
    m_iso = re.search(r"\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b", text)
    if m_iso:
        y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        try:
            return datetime(y, mo, d, 12, 0).strftime("%Y-%m-%dT12:00:00.000Z")
        except ValueError:
            pass
    m_dmy = re.search(r"\b(\d{1,2})[-/](\d{1,2})[-/](20\d{2})\b", text)
    if m_dmy:
        d, mo, y = int(m_dmy.group(1)), int(m_dmy.group(2)), int(m_dmy.group(3))
        try:
            return datetime(y, mo, d, 12, 0).strftime("%Y-%m-%dT12:00:00.000Z")
        except ValueError:
            pass
    return datetime.utcnow().strftime("%Y-%m-%dT12:00:00.000Z")


def parse_sms_or_receipt(raw_text: str, user_id: Optional[int] = None, db: Any = None) -> List[Dict[str, Any]]:
    """
    Parse Bangladeshi MFS/Bank SMS messages (bKash, Nagad, Rocket, DBBL, Bank)
    or receipt OCR text into structured transaction drafts.
    """
    if not raw_text or not raw_text.strip():
        return []

    text = raw_text.strip()
    chunks = [c.strip() for c in re.split(r"\n\s*\n+", text) if c.strip()]
    if len(chunks) == 1:
        lines = [l.strip() for l in text.splitlines() if l.strip()]
        sms_like_lines = [
            l for l in lines
            if re.search(r"\b(bkash|nagad|rocket|received|cash in|cash out|send money|payment|debited|credited|recharge)\b", l, re.IGNORECASE)
            and _extract_amount(l)
        ]
        if len(sms_like_lines) > 1:
            chunks = sms_like_lines

    parsed: List[Dict[str, Any]] = []
    for chunk in chunks:
        amt = _extract_amount(chunk)
        if amt is None:
            total_line = re.search(r"(?:total|payable|amount|net|bill)\D{0,15}([0-9][0-9,]*(?:\.[0-9]{1,2})?)", chunk, re.IGNORECASE)
            if total_line:
                try:
                    amt = float(total_line.group(1).replace(",", ""))
                except ValueError:
                    amt = None
        if amt is None or amt <= 0:
            continue

        low = chunk.lower()
        provider = "Receipt/SMS"
        if "bkash" in low or "b-kash" in low:
            provider = "bKash"
        elif "nagad" in low:
            provider = "Nagad"
        elif "rocket" in low or "dbbl" in low:
            provider = "Rocket/DBBL"
        elif "credited" in low or "debited" in low or "a/c" in low or "card" in low:
            provider = "Bank"

        income_signals = [
            "you have received", "money received", "cash in", "cash-in",
            "credited", "received tk", "received bdt", "deposit", "refund"
        ]
        expense_signals = [
            "cash out", "cash-out", "send money", "payment", "paid",
            "debited", "purchase", "recharge", "bill pay", "total", "payable"
        ]
        tx_type = "expense"
        if any(sig in low for sig in income_signals) and not any(
            es in low for es in ["cash out", "payment", "send money", "debited", "purchase", "recharge"]
        ):
            tx_type = "income"
        elif any(sig in low for sig in expense_signals):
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
            if "recharge" in low or "bill" in low:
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
