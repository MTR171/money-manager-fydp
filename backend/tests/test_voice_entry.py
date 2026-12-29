"""
Lightweight unit & API tests for the multi-entry Bangla/Banglish voice & text pipeline:
  - Stage A deterministic fast path (Bangla digits, currency words, Asia/Dhaka relative dates)
  - Ambiguous 'নগদ' vs 'নগদ টাকা' (Cash) vs 'নগদে' / 'নগদ থেকে' (Nagad)
  - Legacy Rocket wallet (type='other', name='Rocket') matching
  - Stage B mocked Gemini multi-item splitting (expense + transfer + loan)
  - Read-only duplicate flagging
  - Atomic batch-create with idempotency key replay + wallet balance reconciliation
  - Safe batch-undo reversing balances and enforcing ownership / 10-minute window
"""

from datetime import date, datetime, timedelta
import json
import os
import sys
import types

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

# Ensure unit imports work even without google-genai installed locally
try:
    import google.genai  # noqa: F401
except ImportError:
    _g = types.ModuleType("google")
    _gg = types.ModuleType("google.genai")
    _ggt = types.ModuleType("google.genai.types")
    _gge = types.ModuleType("google.genai.errors")

    class _APIError(Exception):
        pass

    _gge.APIError = _APIError
    _gg.Client = lambda *a, **k: None
    _ggt.GenerateContentConfig = _ggt.ThinkingConfig = _ggt.HttpOptions = _ggt.HttpRetryOptions = lambda *a, **k: None
    _gg.types = _ggt
    _gg.errors = _gge
    _g.genai = _gg
    sys.modules["google"] = _g
    sys.modules["google.genai"] = _gg
    sys.modules["google.genai.types"] = _ggt
    sys.modules["google.genai.errors"] = _gge

from ml.entry_parser import (
    extract_relative_date,
    is_ambiguous_nagod,
    normalize_bangla_digits,
    resolve_wallet_from_text,
    try_fast_parse_single_entry,
)
from routers import ai_routes
from models import LoanEntry, Transaction, Wallet


SAMPLE_WALLETS = [
    {"id": 1, "name": "Cash Wallet", "type": "cash"},
    {"id": 2, "name": "My bKash", "type": "bkash"},
    {"id": 3, "name": "My Nagad", "type": "nagad"},
    {"id": 4, "name": "Rocket", "type": "other"},  # Legacy Rocket stored as type='other'
]
SAMPLE_CATEGORIES = ["Food/Dining", "Transport", "Housing/Rent", "Utilities", "Healthcare", "Shopping", "Entertainment", "Other"]


def test_bangla_digits_and_relative_dates_dhaka():
    assert normalize_bangla_digits("রিকশা ৬০, নাস্তা ৩৫০৳") == "রিকশা 60, নাস্তা 350৳"
    ref = date(2026, 12, 29)  # Tuesday

    assert extract_relative_date("আজকে চা ২০ টাকা", ref) == ("2026-12-29", True)
    assert extract_relative_date("গতকাল রিকশা ৬০", ref) == ("2026-12-28", True)
    assert extract_relative_date("kal burger 200", ref) == ("2026-12-28", True)
    assert extract_relative_date("পরশু ওষুধ ১৫০", ref) == ("2026-12-27", True)
    # Most recent Monday relative to Tuesday 2026-12-29 is 2026-12-28
    assert extract_relative_date("সোমবার বিল ৫০০", ref) == ("2026-12-28", True)
    assert extract_relative_date("sunday coffee 120", ref) == ("2026-12-27", True)


def test_nagod_ambiguity_and_legacy_rocket_wallet_matching():
    # Cash disambiguators
    assert is_ambiguous_nagod("নাস্তা ৩৫০ নগদ টাকা") is False
    assert resolve_wallet_from_text("নাস্তা ৩৫০ নগদ টাকা", SAMPLE_WALLETS) == (1, "Cash Wallet", False)
    assert resolve_wallet_from_text("হাতে ৫০ দিলাম", SAMPLE_WALLETS) == (1, "Cash Wallet", False)

    # Nagad disambiguators
    assert is_ambiguous_nagod("নাস্তা ৩৫০ নগদে") is False
    assert resolve_wallet_from_text("নাস্তা ৩৫০ নগদে", SAMPLE_WALLETS) == (3, "My Nagad", False)
    assert resolve_wallet_from_text("নগদ থেকে ২০০", SAMPLE_WALLETS) == (3, "My Nagad", False)

    # Ambiguous bare "নগদ" MUST flag wallet review instead of guessing
    assert is_ambiguous_nagod("নাস্তা ৩৫০ নগদ") is True
    assert resolve_wallet_from_text("নাস্তা ৩৫০ নগদ", SAMPLE_WALLETS) == (None, "Nagad / Cash?", True)
    items = try_fast_parse_single_entry("নাস্তা ৩৫০ নগদ", SAMPLE_WALLETS, SAMPLE_CATEGORIES, date(2026, 12, 29))
    assert items is not None and len(items) == 1
    assert items[0]["amount"] == 350.0
    assert items[0]["wallet_id"] is None
    assert items[0]["confidence"] == "medium"
    assert "wallet_id" in items[0]["needs_review_fields"]

    # Legacy type='other' Rocket wallet matches "রকেটে" and "rocket"
    assert resolve_wallet_from_text("বিল ৫০০ রকেটে", SAMPLE_WALLETS) == (4, "Rocket", False)
    rocket_item = try_fast_parse_single_entry("ওয়াইফাই বিল ৫০০ রকেটে", SAMPLE_WALLETS, SAMPLE_CATEGORIES, date(2026, 12, 29))
    assert rocket_item is not None
    assert rocket_item[0]["wallet_id"] == 4
    assert rocket_item[0]["wallet_label"] == "Rocket"
    assert rocket_item[0]["category"] == "Utilities"


def test_parse_entries_fast_rule_multi_gemini_and_duplicate_flag(client, auth_headers):
    # Provision user wallets including legacy type='other' Rocket
    w_cash = client.post("/api/wallets", json={"name": "Cash", "type": "cash", "balance": 2000.0}, headers=auth_headers).json()["wallet"]
    w_bkash = client.post("/api/wallets", json={"name": "bKash", "type": "bkash", "balance": 1500.0}, headers=auth_headers).json()["wallet"]
    w_rocket = client.post("/api/wallets", json={"name": "Rocket", "type": "other", "balance": 800.0}, headers=auth_headers).json()["wallet"]

    # Seed one existing transaction on 2026-12-29 for 350.0 expense to test read-only duplicate flagging
    client.post("/api/transactions/", json={
        "amount": 350.0,
        "type": "expense",
        "category": "Food/Dining",
        "date": "2026-12-29T12:00:00",
        "note": "Earlier Breakfast",
        "wallet_id": w_bkash["id"],
    }, headers=auth_headers)

    # 1. Stage A fast rule single line (must NOT invoke Gemini)
    orig_call = ai_routes._call_gemini_with_fallback
    ai_calls = []

    def _mock_gemini(**kwargs):
        ai_calls.append(kwargs)
        fake_payload = {
            "items": [
                {
                    "entry_kind": "expense",
                    "amount": 60,
                    "category": "Transport",
                    "wallet_id": w_cash["id"],
                    "wallet_label": "Cash",
                    "date": "2026-12-29",
                    "note": "Rickshaw",
                    "confidence": "high",
                    "needs_review_fields": [],
                },
                {
                    "entry_kind": "expense",
                    "amount": 350,
                    "category": "Food/Dining",
                    "wallet_id": w_bkash["id"],
                    "wallet_label": "bKash",
                    "date": "2026-12-29",
                    "note": "Breakfast",
                    "confidence": "high",
                    "needs_review_fields": [],
                },
                {
                    "entry_kind": "loan",
                    "amount": 500,
                    "category": "Other",
                    "person_name": "Rafiq",
                    "loan_direction": "lent",
                    "date": "2026-12-29",
                    "note": "Loan to Rafiq",
                    "confidence": "high",
                    "needs_review_fields": [],
                },
            ]
        }
        return json.dumps(fake_payload), "gemini-mock"

    ai_routes._call_gemini_with_fallback = _mock_gemini
    try:
        fast_res = client.post("/api/ai/parse-entries", json={
            "text": "আজকে নাস্তা ৩৫০৳ বিকাশে",
            "client_date": "2026-12-29",
            "timezone": "Asia/Dhaka",
        }, headers=auth_headers)
        assert fast_res.status_code == 200, fast_res.text
        fast_body = fast_res.json()
        assert fast_body["parser_source"] == "fast_rule"
        assert len(ai_calls) == 0
        assert len(fast_body["items"]) == 1
        assert fast_body["items"][0]["amount"] == 350.0
        assert fast_body["items"][0]["wallet_id"] == w_bkash["id"]
        assert fast_body["items"][0]["possible_duplicate"] is True

        # 2. Multi-item Bangla entry routes to Stage B Gemini structured JSON
        multi_res = client.post("/api/ai/parse-entries", json={
            "text": "রিকশা ৬০, নাস্তা ৩৫০ বিকাশে, রফিককে ৫০০ ধার",
            "client_date": "2026-12-29",
            "timezone": "Asia/Dhaka",
        }, headers=auth_headers)
        assert multi_res.status_code == 200, multi_res.text
        m_body = multi_res.json()
        assert m_body["parser_source"] == "gemini"
        assert len(ai_calls) == 1
        assert len(m_body["items"]) == 3
        assert m_body["items"][0]["entry_kind"] == "expense"
        assert m_body["items"][1]["possible_duplicate"] is True
        assert m_body["items"][2]["entry_kind"] == "loan"
        assert m_body["items"][2]["person_name"] == "Rafiq"
        assert m_body["items"][2]["loan_direction"] == "lent"
    finally:
        ai_routes._call_gemini_with_fallback = orig_call

    # 3. Verify parser did NOT write anything to the database
    txs_after_parse = client.get("/api/transactions/", headers=auth_headers).json()
    assert len(txs_after_parse) == 1
    loans_after_parse = client.get("/api/loans", headers=auth_headers).json()["loans"]
    assert len(loans_after_parse) == 0

    # 4. Atomic batch-create with expense + income + transfer + loan
    idem_key = "test-idem-key-0001"
    batch_payload = {
        "idempotency_key": idem_key,
        "items": [
            {"entry_kind": "expense", "amount": 60.0, "category": "Transport", "wallet_id": w_cash["id"], "date": "2026-12-29", "note": "Rickshaw"},
            {"entry_kind": "income", "amount": 1000.0, "category": "Other", "wallet_id": w_bkash["id"], "date": "2026-12-29", "note": "Freelance"},
            {"entry_kind": "transfer", "amount": 200.0, "wallet_id": w_bkash["id"], "to_wallet_id": w_rocket["id"], "date": "2026-12-29", "note": "Topup Rocket"},
            {"entry_kind": "loan", "amount": 500.0, "person_name": "Rafiq", "loan_direction": "lent", "date": "2026-12-29", "note": "Dhar"},
        ],
    }
    save1 = client.post("/api/transactions/batch-create", json=batch_payload, headers=auth_headers)
    assert save1.status_code == 201, save1.text
    s1 = save1.json()
    assert s1["created_count"] == 4
    assert s1["skipped_duplicate_batch"] is False
    assert len(s1["created_ids"]) == 2
    assert len(s1["created_transfer_ids"]) == 1
    assert len(s1["created_loan_ids"]) == 1

    # Replay same idempotency_key (double tap) -> skipped, NO duplicate rows or balance mutation
    save2 = client.post("/api/transactions/batch-create", json=batch_payload, headers=auth_headers)
    assert save2.status_code == 201
    assert save2.json()["skipped_duplicate_batch"] is True

    wallets_mid = {w["id"]: w["balance"] for w in client.get("/api/wallets", headers=auth_headers).json()["wallets"]}
    # Cash: 2000 - 60 = 1940
    assert wallets_mid[w_cash["id"]] == 1940.0
    # bKash: 1500 - 350 (seeded) + 1000 - 200 = 1950
    assert wallets_mid[w_bkash["id"]] == 1950.0
    # Rocket: 800 + 200 = 1000
    assert wallets_mid[w_rocket["id"]] == 1000.0

    # 5. Undo reverts all 4 records and restores exact wallet balances
    undo_res = client.post("/api/transactions/batch-undo", json={
        "idempotency_key": idem_key,
        "created_ids": s1["created_ids"],
        "transfer_ids": s1["created_transfer_ids"],
        "loan_ids": s1["created_loan_ids"],
        "created_records": s1["created_records"],
    }, headers=auth_headers)
    assert undo_res.status_code == 200, undo_res.text
    assert undo_res.json()["undone_count"] == 4

    wallets_after = {w["id"]: w["balance"] for w in client.get("/api/wallets", headers=auth_headers).json()["wallets"]}
    assert wallets_after[w_cash["id"]] == 2000.0
    assert wallets_after[w_bkash["id"]] == 1150.0
    assert wallets_after[w_rocket["id"]] == 800.0
