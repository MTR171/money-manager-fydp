# Insights v2.0 Implementation Report

- **Branch:** `feat/insights-page-v2` (branched locally from `origin/main` at `7ab201ed`, **not pushed**)
- **Date:** 2026-12-31

## Summary of Changes

### Backend
- **`backend/services/__init__.py` (new):** Package marker for pure domain services.
- **`backend/services/insights_service.py` (new):** Pure-Python, `Decimal`-exact insights engine (zero circular imports):
  - All monetary sums quantized to `0.01` (`ROUND_HALF_UP`) so `income - expense == net_savings` with zero rounding drift (`107569.33 - 107454.79 == 114.54`).
  - Fixed `PROJECTED SPEND` bug using exact `calendar.monthrange(year, month)[1]`: past months & final day of month return `is_final = True` (`Final Spend == actual_spent`); active months compute `actual_spent + remaining_unpaid_fixed_bills + (daily_variable_burn * remaining_days)` with `max(projected_spend, actual_spent)` invariant guard.
  - Non-destructive read-time `Core (Personal)` vs `All Flows` isolation reusing `ml.adaptive_budget.classify_transaction()` (returns both `core` totals and `all_flows` excluded counts/amounts).
  - Cold-start guard (`< 5` core rows suppresses noisy percentage alerts and displays a calm card).
  - Data-backed signals only (removed generic copy-paste tips): Safe-to-Spend Daily Limit, Modified Z-score / IQR category spike detector (`>= 1.35x` fallback for `< 3` months), unusual single-day spike, Seasonal & Earmarked Radar, Debt (`dhar`) pressure, Savings Goal exact `৳` progress, inline `50/30/20` comparison, `active_alerts` capped at top 3 (+ `more_alerts`), and `data_quality` score.
- **`backend/routers/insights_routes.py` (new):** Exposes `GET /api/insights?period=YYYY-MM&scope=core|all` (zero auto-Gemini calls) and JWT-protected `POST /api/insights/explain` (2–4 line on-demand Gemini explanation in EN/BN/Banglish with tight `8s` timeout and graceful deterministic fallback on timeout/missing API key).
- **`backend/main.py`:** Registered `insights_routes.router` without modifying `database.py`, `auth.py`, or `sms-webhook`.
- **`backend/tests/test_insights_v2.py` (new):** 6 regression/unit tests covering Dec 2026 day-30 projection, mid-month unpaid fixed bills + burn, past/final-day `is_final`, exact `Decimal` identity + `Core` vs `All Flows`, cold-start guard, and legacy `wallet_id = NULL` rows.

### Frontend
- **`frontend/src/components/InsightsView.jsx` (new):** Dedicated `/insights` page styled with calm dark fintech tokens (`#0B0F0E`, `#121A17`, `#18221E`, `#1F2D27`, `#DCE7E2`, `#10B981`, `#14B8A6`, `#F97316`, `#F43F5E`):
  - Honest `Insights` / `Smart Analytics & Forecast` header, `YYYY-MM` period selector, `Core (Personal)` / `All Flows` segmented toggle, Refresh button, and `Data Quality: XX%` pill.
  - 4 KPI cards (`Income Ref`, `Total Spent`, `Net Savings`, `Projected Spend`/`Final Spend`) with `৳` formatting, `mm-tabular`, and MoM delta badges.
  - Core transparency micro-note showing excluded Edu/Debt inflow & outflow counts/amounts.
  - Safe-to-Spend Daily Limit banner for active current month.
  - Top 3 Priority Alerts (semantic left borders, `Why?` explainability line, 1-tap navigation CTAs, on-demand `Explain with AI` inline panel with retry/fallback, and `Dismiss`/`Snooze 7d` persisted in `localStorage` keyed by `user_id + alert_key + expires_at`).
  - Expandable overflow alerts, inline 3-bar `50/30/20` Reference Scale, Actionable Signals, and Seasonal & Earmarked Radar.
- **`frontend/src/components/icons/MoneyManagerIcons.tsx`:** Added uniform `1.75px` duotone `InsightsIcon` and registered it in `ICON_REGISTRY`.
- **`frontend/src/api/client.js`:** Added `insightsAPI.getInsights` and `insightsAPI.explain`.
- **`frontend/src/i18n/en.json` & `bn.json`:** Added localized EN/BN labels for Insights.
- **`frontend/src/components/Sidebar.jsx`:** Added `Insights` directly below `Reports`.
- **`frontend/src/components/BottomNav.jsx`:** Kept the 5-slot BottomNav order (`Dashboard | Transactions | Budgets | Loans | More`) unchanged; added a featured full-width `Insights` row above the clean `3x2` grid inside `More Tools` (highlighting `More` when active).
- **`frontend/src/App.jsx`:** Replaced bulky Dashboard `<AIRecommendations />` panel with a sleek single-line clickable Insights status pill (`"N alerts · View Insights →"` / `"All clear · View Insights →"`), mounted lazy `<InsightsView />`, and wired filtered navigation to `Transactions`.

## Verification Results

| Check | Status | Details |
| --- | --- | --- |
| `python -m py_compile` (all 5 backend files) | **PASS** | Exit code 0 |
| Import smoke check (zero circular imports around `backend/auth.py`) | **PASS** | `IMPORT_SMOKE_OK` |
| Unit tests (`tests/test_insights_v2.py`) | **PASS** | 6/6 passed in 0.005s |
| API checks (`GET /api/insights`, `POST /api/insights/explain` auth & timeout fallback) | **PASS** | `401` unauth, exact `core`/`all` totals, `missing_wallet_count=8`, fallback `200` on mocked `TimeoutError` |
| Frontend build (`npm run build`) | **PASS** | Built in 8.20s (`InsightsView` lazy chunk `20.66 kB`, PWA precache 39 entries) |
| Safety check (`database.py`, `auth.py`, `analytics_routes.py`, `frontend/public/`) | **PASS** | `SAFETY_FILES_UNTOUCHED` |
| `git push` | **SKIPPED** | Stopped locally on `feat/insights-page-v2` as requested |

## Manual Browser Checks Recommended
1. Open `/insights` on `390×844` mobile and confirm zero horizontal overflow, crisp `tabular-nums`, and proper bottom clearance above `BottomNav` + floating buttons.
2. Open `More Tools` on mobile and confirm the featured `Insights` row sits cleanly above the balanced `3×2` grid (`AI Assistant | Wallets | Goals` / `Bills | Reports | Settings`).
3. Toggle `Core (Personal)` ↔ `All Flows` on a month containing Edu Fees/Debt and confirm excluded totals update immediately.
4. Click `Explain with AI`, `Snooze 7d`, `Dismiss`, and `[See Top Overspend]` to verify inline expansion, localStorage persistence across reload, and filtered `/transactions` navigation.
5. Verify light/dark theme contrast on the new single-line Dashboard Insights status pill and `/insights` cards.
