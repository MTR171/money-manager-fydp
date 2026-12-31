"""
Unit & API regression tests for dedicated Insights v2 engine and routes.
Runs strictly offline using isolated temp SQLite and mocked Gemini.
"""
from datetime import date
from decimal import Decimal
from pathlib import Path
import sys
import unittest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from services.insights_service import compute_insights


class TestInsightsV2Service(unittest.TestCase):
    def _dec_2026_fixture(self):
        # Totals:
        #   All Flows: income = 107569.33, expense = 107454.79, net = 114.54
        #   Edu (earmarked): in = 72500.00, out = 71586.50
        #   Core (Personal): income = 35069.33, expense = 35868.29, net = -798.96
        return [
            {"id": 1, "date": date(2026, 12, 1), "type": "income", "amount": 35069.33, "category": "Home Allowance", "note": "monthly allowance", "wallet_id": None},
            {"id": 2, "date": date(2026, 12, 2), "type": "income", "amount": 72500.00, "category": "Edu Fee (Separate)", "note": "semester edu fee", "wallet_id": None},
            {"id": 3, "date": date(2026, 12, 3), "type": "expense", "amount": 71586.50, "category": "Utilities", "note": "Registration fees edu", "wallet_id": None},
            {"id": 4, "date": date(2026, 12, 5), "type": "expense", "amount": 12000.00, "category": "Mess/Rent", "note": "mess rent", "wallet_id": None},
            {"id": 5, "date": date(2026, 12, 8), "type": "expense", "amount": 8500.00, "category": "Meals/Canteen", "note": "lunch", "wallet_id": 1},
            {"id": 6, "date": date(2026, 12, 12), "type": "expense", "amount": 5368.29, "category": "Transport", "note": "bus fare", "wallet_id": 1},
            {"id": 7, "date": date(2026, 12, 18), "type": "expense", "amount": 6000.00, "category": "Shopping", "note": "winter jacket", "wallet_id": None},
            {"id": 8, "date": date(2026, 12, 24), "type": "expense", "amount": 4000.00, "category": "Hangout", "note": "dinner with friends", "wallet_id": 1},
        ]

    def test_projected_spend_regression_dec_day_30(self):
        txs = self._dec_2026_fixture()
        res = compute_insights(txs, period="2026-12", scope="all", ref_date=date(2026, 12, 30))
        self.assertFalse(res["is_final"])
        self.assertEqual(res["days_in_month"], 31)
        self.assertEqual(res["remaining_days"], 1)
        self.assertGreaterEqual(res["metrics"]["projected_spend"], 107454.79)
        self.assertNotAlmostEqual(res["metrics"]["projected_spend"], 103989.0, delta=100.0)

    def test_mid_month_projection_includes_unpaid_fixed_bills_and_burn(self):
        txs = [
            {"id": 1, "date": date(2026, 12, 2), "type": "income", "amount": 25000.00, "category": "Home Allowance", "note": "allowance", "wallet_id": 1},
            {"id": 2, "date": date(2026, 12, 5), "type": "expense", "amount": 1500.00, "category": "Meals/Canteen", "note": "lunch", "wallet_id": 1},
            {"id": 3, "date": date(2026, 12, 10), "type": "expense", "amount": 1500.00, "category": "Transport", "note": "bus", "wallet_id": 1},
        ]
        bills = [
            {"title": "House Rent", "amount": 5000.00, "due_date": date(2026, 12, 25), "is_paid": False, "recurring_frequency": "monthly"},
        ]
        res = compute_insights(txs, period="2026-12", scope="core", ref_date=date(2026, 12, 15), bills=bills)
        # actual = 3000, elapsed = 15, remaining = 16, daily_variable_burn = 200.00, unpaid_fixed = 5000.00
        # projected = 3000 + 5000 + (200 * 16) = 11200.00
        self.assertEqual(res["days_in_month"], 31)
        self.assertEqual(res["remaining_days"], 16)
        self.assertEqual(res["metrics"]["daily_variable_burn"], 200.0)
        self.assertEqual(res["metrics"]["unpaid_fixed_bills"], 5000.0)
        self.assertEqual(res["metrics"]["projected_spend"], 11200.0)

    def test_past_month_and_last_day_are_final(self):
        txs = self._dec_2026_fixture()
        res_last_day = compute_insights(txs, period="2026-12", scope="all", ref_date=date(2026, 12, 31))
        self.assertTrue(res_last_day["is_final"])
        self.assertEqual(res_last_day["metrics"]["projected_label"], "Final Spend")
        self.assertEqual(res_last_day["metrics"]["projected_spend"], 107454.79)

        res_past = compute_insights(txs, period="2026-12", scope="all", ref_date=date(2027, 1, 10))
        self.assertTrue(res_past["is_final"])
        self.assertEqual(res_past["metrics"]["projected_spend"], 107454.79)

    def test_decimal_exact_identity_and_core_vs_all_flows(self):
        txs = self._dec_2026_fixture()
        res_core = compute_insights(txs, period="2026-12", scope="core", ref_date=date(2026, 12, 31))
        self.assertEqual(res_core["core"]["income"], 35069.33)
        self.assertEqual(res_core["core"]["expense"], 35868.29)
        self.assertEqual(res_core["core"]["net_savings"], -798.96)
        self.assertEqual(res_core["all_flows"]["excluded_in_amount"], 72500.00)
        self.assertEqual(res_core["all_flows"]["excluded_out_amount"], 71586.50)

        res_all = compute_insights(txs, period="2026-12", scope="all", ref_date=date(2026, 12, 31))
        self.assertEqual(res_all["metrics"]["income_ref"], 107569.33)
        self.assertEqual(res_all["metrics"]["total_spent"], 107454.79)
        self.assertEqual(res_all["metrics"]["net_savings"], 114.54)
        self.assertEqual(
            Decimal(str(res_all["metrics"]["income_ref"])) - Decimal(str(res_all["metrics"]["total_spent"])),
            Decimal(str(res_all["metrics"]["net_savings"])),
        )

    def test_cold_start_guard_suppresses_noisy_alerts(self):
        txs = [
            {"id": 1, "date": date(2026, 12, 2), "type": "income", "amount": 10000.0, "category": "Home Allowance", "note": "allowance", "wallet_id": 1},
            {"id": 2, "date": date(2026, 12, 3), "type": "expense", "amount": 9990.0, "category": "Meals/Canteen", "note": "food", "wallet_id": 1},
        ]
        res = compute_insights(txs, period="2026-12", scope="core", ref_date=date(2026, 12, 10))
        self.assertTrue(res["cold_start"])
        titles = [a["title"] for a in res["active_alerts"]]
        self.assertIn("Keep logging a few more days to unlock forecasts", titles)
        self.assertFalse(any("Savings Rate" in t or "savings margin" in t.lower() for t in titles))

    def test_legacy_null_wallet_rows_and_data_quality(self):
        txs = self._dec_2026_fixture()
        res = compute_insights(txs, period="2026-12", scope="core", ref_date=date(2026, 12, 31))
        # Rows with wallet_id=None: ids 1, 2, 3, 4, 7 -> 5 rows
        self.assertEqual(res["data_quality"]["missing_wallet_count"], 5)
        self.assertEqual(res["data_quality"]["excluded_pass_through_count"], 2)


if __name__ == "__main__":
    unittest.main()
