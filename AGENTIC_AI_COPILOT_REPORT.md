# Agentic AI Copilot Implementation Report (`feat/agentic-ai-copilot`)

- **Date:** 31 Dec 2026
- **Base Branch / Commit:** `feat/smart-alert-info-routing` (`f2743bba`, which sits on `origin/main` `f5786a3e`)
- **Push Status:** Local commit only (**NOT pushed**, **NOT deployed**)
- **Database Safety:** Zero live Neon PostgreSQL connections, migrations, or mutations. All tests ran on isolated in-memory SQLite with mocked LLM calls.

---

## 1. Architecture Summary (3-Layer Hybrid Agentic Copilot)

1. **Layer 1 — Deterministic Instant Fast-Path ([ai_fast_path.py](backend/services/ai_fast_path.py))**
   - Runs before any LLM call; handles single-line, multi-item, and mixed expense + loan commands in Bangla, Banglish, and English (e.g., `"cha 20"`, `"চা ২০, রিকশা ৫০"`, `"aj cha 25, bus 30, dupure khawa 120 r friend theke 500 dhar nilam"`).
   - Routes `dhar nilam` / `dhar dilam` / `borrowed` / `lent` / `payback` into loan proposals (never misclassified as income/expense).
   - Applies `ml/adaptive_budget.py` `classify_transaction` so `edu`, `tuition`, `semester`, `exam`, and `fee` entries are marked `earmarked_pass_through`.
   - Returns `fast_path: true`, `provider: "instant"`, concise localized summary, and structured `pending_actions`. Ambiguous/planning/question queries fall through to Layer 2.

2. **Layer 2 — Provider-Agnostic Fast Agent ([ai_provider.py](backend/services/ai_provider.py) & [ai_tools.py](backend/services/ai_tools.py))**
   - Uses singleton `httpx.Client` for Groq's OpenAI-compatible chat-completions API (zero extra SDK packages) + reuses existing cached `_GEMINI_CLIENT_CACHE` for Gemini fallback/coach.
   - Env-configurable `AI_PROVIDER` (`auto` | `groq` | `gemini`, default `auto`: prefers Groq when **both** `GROQ_API_KEY` and `GROQ_MODEL` are configured, else Gemini).
   - Tight timeout (`9s` Groq / `10s` Gemini) with automatic fallback on timeout, `429`, `5xx`, or transient network errors.
   - Logs compact timing metadata only (`provider`, `model`, `fast_path`, `tool_calls`, `db_ms`, `llm_ms`, `fallback_used`) — zero secrets or raw sensitive payloads.
   - **Read tools (pure Python `Decimal`, user-scoped, safe with `wallet_id=NULL`):** `get_financial_snapshot`, `get_open_bills_and_loans`, `get_adaptive_budget_and_alerts`, `get_pending_review_items`.
   - **Proposal-only tools (zero DB writes):** `propose_add_transactions`, `propose_add_loan`, `propose_budget_plan` (enforces `sum(allocations) + buffer <= total_budget`), `propose_mark_bill_paid`, `propose_classify_items`.

3. **Layer 3 — On-Demand Smart Coach ([insights_routes.py](backend/routers/insights_routes.py))**
   - Unchanged and strictly on-demand: `POST /api/insights/explain` reuses `_call_gemini_with_fallback` and never runs automatically on page load.

4. **Atomic Confirm, Undo & SSE Streaming ([ai_routes.py](backend/routers/ai_routes.py))**
   - `POST /api/ai/chat` supports `stream: true` (SSE progressive status events: `"Checking data..."` → `"Building plan..."` → `"Ready to confirm"` + `result`) and keeps backward-compatible JSON response when `stream: false`.
   - `POST /api/ai/actions/confirm`: JWT-authenticated, blocks cross-user IDOR (`404`), validates finite positive `Decimal` amounts and non-blank categories (`422` with `suggested_categories` via `ml.adaptive_budget.suggest_categories`), enforces `idempotency_key` inside existing `BatchIdempotencyKey` (zero schema changes), executes atomically (`commit()` / `rollback()`), and returns an `undo_token`.
   - `POST /api/ai/actions/undo`: JWT-authenticated, user-scoped, 10-minute window reversal for `batch_entries`, `budget_plan`, `mark_bill_paid`, and `classify_items`.

5. **Frontend Copilot UI & Vault Sync ([AIChat.jsx](frontend/src/components/AIChat.jsx), [CopilotActionCard.jsx](frontend/src/components/CopilotActionCard.jsx), [client.js](frontend/src/api/client.js))**
   - Mobile (`< md`) keyboard-safe bottom sheet (`h-[88dvh] max-h-[92dvh]`, rounded-t-3xl, drag handle, safe-area padding, sticky `16px` input) and desktop (`>= md`) right drawer, portaled to `document.body` at `z-[70]` scrim / `z-[80]` `role="dialog"` (hides floating FABs cleanly via `App.jsx` `checkOverlays`).
   - Ref-counted body scroll lock, backdrop tap, and `Escape` close.
   - 4 localized EN/BN quick-action chips (`Plan month with ৳5k`, `Log today's expenses`, `Can I afford a purchase?`, `Show pending reviews`).
   - Pure-React safe Markdown renderer (zero `dangerouslySetInnerHTML`), subtle source badge (`Instant` / `Groq` / `Gemini` / `Coach`), progressive status text, abort/timeout + inline **Retry**.
   - 4 interactive preview cards (`batch_entries`, `budget_plan`, `classify_items`, `mark_bill_paid`).
   - Immediately calls `scheduleVaultSnapshot({ forceBackup: true, markTransactionsAuthoritative: true })` and refetches wallets/categories after `confirm` or `undo`.
   - Bonus polish from `f2743bba`: wired the 5 alert CTA labels in [NotificationContext.jsx](frontend/src/context/NotificationContext.jsx) to `t(...)` keys (`view_budgets`, `review_now`, `open_budgets`, `add_to_goal`).

---

## 2. Files Created & Modified

### Created
- `backend/services/ai_fast_path.py`
- `backend/services/ai_provider.py`
- `backend/services/ai_tools.py`
- `backend/tests/test_agentic_ai_copilot.py`
- `frontend/src/components/CopilotActionCard.jsx`
- `AGENTIC_AI_COPILOT_REPORT.md`

### Modified (`git diff --stat` vs `f2743bba`)
```text
 backend/.env.example                         |   5 +
 backend/routers/ai_routes.py                 | 795 +++++++++++++++++++++++++--
 frontend/src/api/client.js                   |  80 ++-
 frontend/src/components/AIChat.jsx           | 322 ++++++++---
 frontend/src/context/NotificationContext.jsx |   7 +-
 5 files changed, 1088 insertions(+), 121 deletions(-)
```

### Locked Files Verified Untouched
`backend/database.py`, `backend/auth.py`, `backend/routers/analytics_routes.py` (`sms-webhook`), `backend/ml/adaptive_budget.py` (Core exclusion heuristic untouched), `frontend/public/` (logo/favicon), `frontend/src/components/BottomNav.jsx`, `frontend/src/components/Sidebar.jsx`, `ENABLE_DEMO_SEED` (still default `"false"`).

---

## 3. Render Environment Variables (Names Only — No Secrets)

| Variable Name | Required | Purpose |
| :--- | :---: | :--- |
| `GEMINI_API_KEY` | Yes (keep existing) | Layer 2 fallback & Layer 3 Coach (`POST /api/insights/explain`) |
| `GEMINI_MODEL` | Optional (keep existing) | Primary Gemini model |
| `GEMINI_FALLBACK_MODEL` | Optional (keep existing) | Secondary Gemini model |
| `AI_PROVIDER` | Optional (default `auto`) | `auto` \| `groq` \| `gemini` |
| `GROQ_API_KEY` | Optional | Enables fast Layer 2 Groq tool-calling when paired with `GROQ_MODEL` |
| `GROQ_MODEL` | Optional | Active Groq tool-calling model ID (verify current non-deprecated IDs in Groq Console before setting; never hardcoded in code) |

---

## 4. Verification Results

| Check | Status | Details |
| :--- | :---: | :--- |
| `python -m py_compile` (all touched backend files) | **PASS** | `PY_COMPILE_EXIT=0` |
| Circular import check (`auth`, `database`, `ai_*`, `insights_routes`) | **PASS** | `CIRCULAR_IMPORTS_OK` (`IMPORT_CHECK_EXIT=0`) |
| `test_agentic_ai_copilot.py` (8 tests) | **PASS** | Fast-path mixed expenses+loan (0 LLM calls), unauth/IDOR/idempotency/validation/atomic/undo, Survival Planner 2-turn, What-If Core math + bills/earmarked, Lazy Cleanup + undo, off-topic/injection guard, Groq `429`/timeout fallback, `ENABLE_DEMO_SEED=false` |
| Full `unittest discover` (`backend/tests`) | **PASS** | `24 / 24` tests OK in `4.834s` (`UNITTEST_EXIT=0`) |
| Standalone legacy tests (`test_ai_and_metrics.py`, `test_voice_entry.py`) | **PASS** | `AI_METRICS_EXIT=0`, `VOICE_ENTRY_EXIT=0` |
| Frontend production build (`npm run build`) | **PASS** | `vite build` + PWA `generateSW` (39 entries, `2875.03 KiB`) in `36.90s` (`BUILD_EXIT=0`) |
| Local environment note (`google-genai` package) | **WARN** | `google-genai` is in `backend/requirements.txt` for Render; local global Python omits it, so unit tests stub `google.genai` safely |
| Locked files safety diff vs `f2743bba` | **PASS** | 0 edits to locked backend/frontend files; 0 secrets logged or staged |
| Pydantic `model_used` namespace warning | **WARN** | Harmless Pydantic v2 protected-namespace warning (`model_used` field name predates this branch) |

---

## 5. `390×844` iPhone Manual Smoke Checklist (Post-Deploy)

1. Tap **Ask AI** pill → sheet opens cleanly above `BottomNav` at `88dvh`, background locks, floating FABs disappear, and keyboard opens without auto-zooming (`16px` input).
2. Send `"aj cha 25, bus 30, dupure khawa 120 r friend theke 500 dhar nilam"` → replies with **`Instant`** badge and 1 Preview Card (`3` expenses totaling `৳175` + `1` borrowed loan `৳500`), zero DB rows written until **Confirm All**.
3. Tap **Confirm All** → `Added ✓` with **Undo** button; refresh page and confirm rows persist (Vault sync updated authoritatively). Tap **Undo** on a test entry and confirm rollback persists after refresh.
4. Tap **Plan month with ৳5k** chip → Turn 1 asks 3–4 short numbered questions; reply briefly → Turn 2 shows `Budget Plan` card with `Daily Safe-to-Spend`, progress bars, and `Apply Plan to Budgets`.
5. Tap **Can I afford a purchase?** → displays before/after Core `daily_safe_limit` referencing unpaid bills & earmarked events.
6. Tap **Show pending reviews** → lists up to 5 `needs_review` / untagged rows with 1-tap `Core` / `Edu Fee` / sector chips + **Save Changes**.
7. Test **EN ↔ BN** toggle → quick chips and Smart Alert Center CTA links switch live.
