"""
Tests verifying Smart Alert Center Info-tab data sources, cold-start empty user safety,
and the Core exclusion asymmetry diagnostic behind negative Savings Rate figures.
Runs strictly offline with pure Python + isolated data fixtures (zero Neon DB contact).
"""
from datetime import date
from pathlib import Path
import sys
import unittest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from services.insights_service import compute_insights


class TestSmartAlertInfoRouting(unittest.TestCase):
    def test_empty_user_has_no_filler_alerts_or_urgent_warnings(self):
        res = compute_insights([], period="2026-12", scope="core", ref_date=date(2026, 12, 31))
        self.assertTrue(res["cold_start"])
        self.assertEqual(res["alert_count"], 0)
        self.assertEqual(res["data_quality"]["missing_wallet_count"], 0)
        self.assertEqual(res["data_quality"]["needs_review_count"], 0)
        self.assertEqual(len(res["seasonal_radar"]["warnings"]), 0)
        # Ensure zero generic filler text appears
        all_text = " ".join(a["message"] for a in res["active_alerts"]).lower()
        self.assertNotIn("automate bill payments", all_text)

    def test_info_routing_fixtures_are_deterministic_and_unique(self):
        txs = [
            {"id": 1, "date": date(2026, 12, 1), "type": "income", "amount": 20000.0, "category": "Home Allowance", "note": "allowance", "wallet_id": None},
            {"id": 2, "date": date(2026, 12, 2), "type": "income", "amount": 72500.0, "category": "Edu Fee (Separate)", "note": "edu fee", "wallet_id": None},
            {"id": 3, "date": date(2026, 12, 3), "type": "expense", "amount": 71586.5, "category": "Utilities", "note": "Registration fees", "wallet_id": None},
            {"id": 4, "date": date(2026, 12, 5), "type": "expense", "amount": 500.0, "category": "Other", "note": "bKash mystery", "wallet_id": None, "review_status": "needs_review"},
            {"id": 5, "date": date(2026, 12, 8), "type": "expense", "amount": 3000.0, "category": "Meals/Canteen", "note": "lunch", "wallet_id": 1},
            {"id": 6, "date": date(2026, 12, 10), "type": "expense", "amount": 2000.0, "category": "Transport", "note": "bus", "wallet_id": 1},
        ]
        manual_events = [
            {"id": 1, "title": "Edu fees", "expected_amount_min": 29500, "expected_amount_max": 35000, "due_months": "1,5,9", "is_active": True},
        ]
        r1 = compute_insights(txs, period="2026-12", scope="core", ref_date=date(2026, 12, 31), manual_events=manual_events)
        r2 = compute_insights(txs, period="2026-12", scope="core", ref_date=date(2026, 12, 31), manual_events=manual_events)
        self.assertEqual(r1["data_quality"]["missing_wallet_count"], 4)
        self.assertEqual(r1["data_quality"]["needs_review_count"], 1)
        self.assertEqual(r1["all_flows"]["excluded_in_amount"], 72500.0)
        self.assertEqual(r1["all_flows"]["excluded_out_amount"], 71586.5)
        self.assertEqual(len(r1["seasonal_radar"]["warnings"]), 1)
        self.assertEqual(
            [w["id"] for w in r1["seasonal_radar"]["warnings"]],
            [w["id"] for w in r2["seasonal_radar"]["warnings"]],
        )

    def test_core_exclusion_asymmetry_explains_negative_core_savings(self):
        # Demonstrates why a split <15,000 Utilities outflow stays in Core while a single >=15,000 Utilities inflow is excluded
        txs = [
            {"id": 1, "date": date(2026, 12, 1), "type": "income", "amount": 15000.0, "category": "Home Allowance", "note": "allowance", "wallet_id": 1},
            {"id": 2, "date": date(2026, 12, 2), "type": "income", "amount": 20000.0, "category": "Utilities", "note": None, "wallet_id": None},  # excluded >=15k
            {"id": 3, "date": date(2026, 12, 3), "type": "expense", "amount": 10000.0, "category": "Utilities", "note": "bkash part 1", "wallet_id": None},  # stays in Core
            {"id": 4, "date": date(2026, 12, 4), "type": "expense", "amount": 10000.0, "category": "Utilities", "note": "bkash part 2", "wallet_id": None},  # stays in Core
            {"id": 5, "date": date(2026, 12, 5), "type": "expense", "amount": 11980.51, "category": "Meals/Canteen", "note": "food", "wallet_id": 1},
        ]
        res_core = compute_insights(txs, period="2026-12", scope="core", ref_date=date(2026, 12, 31))
        res_all = compute_insights(txs, period="2026-12", scope="all", ref_date=date(2026, 12, 31))
        # Core net is artificially deeply negative (-16,980.51) while All Flows is positive (+3,019.49)
        self.assertEqual(res_core["core"]["net_savings"], -16980.51)
        self.assertEqual(res_all["all_flows"]["net_savings"], 3019.49)


if __name__ == "__main__":
    unittest.main()
