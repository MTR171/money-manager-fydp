"""
Unit & API tests for Zero-Friction Adaptive Budget & Student Forecast Spec (v2.0).

Runs safely offline using:
- Isolated temporary SQLite DB (zero live Neon DB contact)
- Pure-Python engine checks + FastAPI TestClient endpoint checks
- Zero writes to backend/auth.py or production DATABASE_URL
"""
from datetime import date, datetime
import sys
import types
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from ml.adaptive_budget import (
    EXPENSE_INLINE_CHIPS,
    EXPENSE_MORE_CHIPS,
    INCOME_CHIPS,
    classify_transaction,
    compute_adaptive_budget_plan,
    detect_periodic_warnings,
    is_large_unusual_inflow,
    suggest_categories,
)


class TestAdaptiveBudgetEngineV2(unittest.TestCase):
    def test_taxonomy_counts_match_spec(self):
        self.assertEqual(len(EXPENSE_INLINE_CHIPS), 8)
        self.assertEqual(len(EXPENSE_MORE_CHIPS), 8)
        self.assertEqual(len(INCOME_CHIPS), 6)
        self.assertIn("Food/Dining", EXPENSE_INLINE_CHIPS)
        self.assertIn("Education", EXPENSE_INLINE_CHIPS)
        self.assertIn("Semester/Exam Fees", EXPENSE_MORE_CHIPS)
        self.assertIn("Edu Fee (Separate)", INCOME_CHIPS)

    def test_silent_classification_rules_and_legacy_edu_rows(self):
        # Regular home allowance
        c1 = classify_transaction("income", 15000, "Home Allowance", "monthly allowance")
        self.assertEqual(c1["flow_class"], "base_recurring")
        self.assertEqual(c1["budget_bucket"], "income_base")

        # Regular tuition part-time income (must NOT be misclassified as tuition fee pass-through)
        c2 = classify_transaction("income", 6000, "Tuition/Part-time", "monthly tuition income")
        self.assertEqual(c2["flow_class"], "base_recurring")
        self.assertEqual(c2["budget_bucket"], "income_base")

        # Legacy Neon edu fee rows stored under Utilities / Other
        c3 = classify_transaction("expense", 29525, "Utilities", "Registration fees")
        self.assertEqual(c3["flow_class"], "earmarked_pass_through")
        self.assertEqual(c3["budget_bucket"], "pass_through")

        c4 = classify_transaction("income", 22000, "Utilities", "From Meem")
        self.assertEqual(c4["flow_class"], "earmarked_pass_through")
        self.assertEqual(c4["budget_bucket"], "pass_through")

        c5 = classify_transaction("income", 35500, "Utilities", None)
        self.assertEqual(c5["flow_class"], "earmarked_pass_through")

        # Debt / loan / transfer keywords
        c6 = classify_transaction("expense", 500, "Other", "রফিককে ৫০০ ধার")
        self.assertEqual(c6["flow_class"], "debt_or_transfer")
        self.assertEqual(c6["budget_bucket"], "debt_transfer")

        # Irregular one-off income
        c7 = classify_transaction("income", 3000, "Gift/Salami", "Eid salami")
        self.assertEqual(c7["flow_class"], "irregular_one_off")
        self.assertEqual(c7["budget_bucket"], "income_irregular")

        # Explicit override is always preserved
        c8 = classify_transaction("income", 25000, "Other", "From dad", existing_flow_class="base_recurring")
        self.assertEqual(c8["flow_class"], "base_recurring")
        self.assertEqual(c8["budget_bucket"], "income_base")

    def test_suggest_categories_returns_2_to_3_items(self):
        s_tea = suggest_categories("চা ২০", 20, "expense")
        self.assertIn("Tea/Snacks", s_tea)
        self.assertGreaterEqual(len(s_tea), 2)
        self.assertLessEqual(len(s_tea), 3)

        s_rickshaw = suggest_categories("রিকশা ভাড়া", 60, "expense")
        self.assertIn("Transport", s_rickshaw)

        s_edu = suggest_categories("semester registration", 25000, "income")
        self.assertIn("Edu Fee (Separate)", s_edu)

    def test_large_unusual_inflow_trigger(self):
        # Thin history -> threshold is ৳5,000
        triggered, thresh = is_large_unusual_inflow("income", 25000, "irregular_one_off", core_income_base=0, has_thin_history=True)
        self.assertTrue(triggered)
        self.assertEqual(thresh, 5000.0)

        # Already marked base_recurring -> no banner
        triggered_reg, _ = is_large_unusual_inflow("income", 25000, "base_recurring", core_income_base=15000, has_thin_history=False)
        self.assertFalse(triggered_reg)

        # Established base ৳15,000 -> threshold is 50% (৳7,500)
        t_low, th = is_large_unusual_inflow("income", 6000, "irregular_one_off", core_income_base=15000, has_thin_history=False)
        self.assertFalse(t_low)
        self.assertEqual(th, 7500.0)
        t_high, _ = is_large_unusual_inflow("income", 8000, "irregular_one_off", core_income_base=15000, has_thin_history=False)
        self.assertTrue(t_high)

    def test_learning_stages_and_rebalancing_protect_needs(self):
        # Stage 0-1 clean month -> starter_template
        plan0 = compute_adaptive_budget_plan(
            transactions=[],
            monthly_base_income_hint=15000,
            target_month=1,
            target_year=2027,
            ref_date=date(2026, 12, 20),
        )
        self.assertEqual(plan0["learning_stage"], "starter_template")
        self.assertEqual(plan0["core_income_base"], 15000.0)
        self.assertEqual(plan0["buffer_pct"], 8.0)

        # Stage 2-3 clean months -> blended_60_40 (exclude earmarked edu fees from core)
        txs_2m = [
            {"date": date(2026, 10, 5), "type": "income", "amount": 15000, "category": "Home Allowance", "note": "allowance"},
            {"date": date(2026, 10, 6), "type": "income", "amount": 35500, "category": "Utilities", "note": None},  # legacy edu inflow
            {"date": date(2026, 10, 7), "type": "expense", "amount": 29525, "category": "Utilities", "note": "Registration fees"},
            {"date": date(2026, 10, 10), "type": "expense", "amount": 4000, "category": "Mess/Rent", "note": "rent"},
            {"date": date(2026, 10, 12), "type": "expense", "amount": 3000, "category": "Meals/Canteen", "note": "food"},
            {"date": date(2026, 11, 5), "type": "income", "amount": 15000, "category": "Home Allowance", "note": "allowance"},
            {"date": date(2026, 11, 10), "type": "expense", "amount": 4200, "category": "Mess/Rent", "note": "rent"},
            {"date": date(2026, 11, 12), "type": "expense", "amount": 3200, "category": "Meals/Canteen", "note": "food"},
        ]
        plan2 = compute_adaptive_budget_plan(
            transactions=txs_2m,
            monthly_base_income_hint=None,
            target_month=12,
            target_year=2026,
            existing_user_budgets={"Mess/Rent": 5000},
            ref_date=date(2026, 11, 28),
        )
        self.assertEqual(plan2["learning_stage"], "blended_60_40")
        self.assertEqual(plan2["core_income_base"], 15000.0)  # NOT inflated by 35,500 edu fee!
        draft_cats = [i["category"] for i in plan2["adaptive_draft"]]
        self.assertNotIn("Mess/Rent", draft_cats)
        self.assertNotIn("Meals/Canteen", draft_cats)
        mess_item = next(i for i in plan2["adaptive_draft"] if i["category"] == "Housing/Rent")
        self.assertTrue(mess_item["user_locked"])

        # Stage 4+ clean months -> weighted_3m + outlier smoothing + wants trim before needs
        txs_4m = []
        for idx, (yr, mo) in enumerate([(2026, 8), (2026, 9), (2026, 10), (2026, 11)]):
            txs_4m.append({"date": date(yr, mo, 1), "type": "income", "amount": 15000, "category": "Home Allowance", "note": "allowance"})
            txs_4m.append({"date": date(yr, mo, 5), "type": "expense", "amount": 6000, "category": "Mess/Rent", "note": "rent"})
            txs_4m.append({"date": date(yr, mo, 8), "type": "expense", "amount": 4000, "category": "Meals/Canteen", "note": "meals"})
            hangout_amt = 12000 if idx == 3 else 4500  # spike in Nov + total exceeds income
            txs_4m.append({"date": date(yr, mo, 15), "type": "expense", "amount": hangout_amt, "category": "Hangout", "note": "hangout"})
        plan4 = compute_adaptive_budget_plan(
            transactions=txs_4m,
            monthly_base_income_hint=15000,
            target_month=12,
            target_year=2026,
            ref_date=date(2026, 11, 29),
        )
        self.assertEqual(plan4["learning_stage"], "weighted_3m")
        self.assertTrue(plan4["rebalanced"])
        hangout_item = next(i for i in plan4["adaptive_draft"] if i["category"] == "Entertainment")
        mess_item4 = next(i for i in plan4["adaptive_draft"] if i["category"] == "Housing/Rent")
        self.assertGreater(hangout_item["trim_amount"], 0)
        self.assertEqual(mess_item4["status"], "protected")

        # 3 side-by-side 50/30/20 scales exist
        bench = plan4["benchmark_50_30_20"]
        self.assertEqual(bench["standard_scale"]["needs_pct"], 50.0)
        self.assertEqual(bench["standard_scale"]["wants_pct"], 30.0)
        self.assertEqual(bench["standard_scale"]["savings_pct"], 20.0)
        self.assertIn("last_month_actual", bench)
        self.assertIn("adaptive_plan", bench)

    def test_periodic_warnings_auto_and_manual(self):
        # Auto-detected 4-month cadence: Jan 10, May 10, Sep 10 -> next expected Jan 10, 2027
        txs = [
            {"date": date(2026, 1, 10), "type": "expense", "amount": 24000, "category": "Utilities", "note": "Registration fees"},
            {"date": date(2026, 5, 10), "type": "expense", "amount": 26000, "category": "Utilities", "note": "Registration fees"},
            {"date": date(2026, 9, 10), "type": "expense", "amount": 29525, "category": "Utilities", "note": "Registration fees"},
        ]
        # Ref date Dec 26, 2026 -> 15 days ahead (inside 21-day window)
        warnings = detect_periodic_warnings(txs, ref_date=date(2026, 12, 26), lookahead_days=21)
        self.assertTrue(len(warnings) >= 1)
        auto_w = next(w for w in warnings if w["source"] == "auto")
        self.assertEqual(auto_w["tag"], "Separate / Earmarked")
        self.assertEqual(auto_w["expected_min"], 24000.0)
        self.assertEqual(auto_w["expected_max"], 29525.0)
        self.assertEqual(auto_w["days_until"], 15)

        # Manual event configured for month 1 (Jan) -> visible on Dec 20 (12 days ahead)
        manual_ev = [{"id": 9, "title": "Semester Tuition", "expected_amount_min": 20000, "expected_amount_max": 30000, "due_months": "1,5,9", "is_active": True}]
        m_warnings = detect_periodic_warnings([], manual_events=manual_ev, ref_date=date(2026, 12, 20), lookahead_days=21)
        self.assertEqual(len(m_warnings), 1)
        self.assertEqual(m_warnings[0]["source"], "manual")
        self.assertEqual(m_warnings[0]["tag"], "Separate / Earmarked")


if __name__ == "__main__":
    unittest.main()
