from datetime import datetime, timedelta


def _auth_headers(client, email="tester@example.com", password="Password@123", name="Test User"):
    reg = client.post("/api/auth/register", json={
        "email": email,
        "password": password,
        "full_name": name,
    })
    if reg.status_code == 201 and reg.json().get("access_token"):
        token = reg.json()["access_token"]
        return {"Authorization": f"Bearer {token}"}
    login = client.post("/api/auth/login", json={"email": email, "password": password})
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def test_health_and_cors(client):
    res = client.get("/health", headers={"Origin": "http://localhost:5173"})
    assert res.status_code == 200
    assert res.json()["status"] == "healthy"
    assert res.headers.get("access-control-allow-origin") == "http://localhost:5173"

    preview_res = client.get("/health", headers={"Origin": "https://money-manager-fydp-git-main.vercel.app"})
    assert preview_res.status_code == 200
    assert preview_res.headers.get("access-control-allow-origin") == "https://money-manager-fydp-git-main.vercel.app"


def test_auth_weak_password_rejected(client):
    res = client.post("/api/auth/register", json={
        "email": "weak@example.com",
        "password": "123",
        "full_name": "Weak",
    })
    assert res.status_code == 422


def test_wallets_and_transaction_sync(client):
    headers = _auth_headers(client, email="wallets_test@example.com")

    w1 = client.post("/api/wallets", json={"name": "bKash", "type": "bkash", "balance": 1000.0}, headers=headers)
    w2 = client.post("/api/wallets", json={"name": "Cash", "type": "cash", "balance": 500.0}, headers=headers)
    assert w1.status_code == 200
    assert w2.status_code == 200
    id1 = w1.json()["wallet"]["id"]
    id2 = w2.json()["wallet"]["id"]

    # Transfer 200 from bKash -> Cash
    tr = client.post("/api/wallets/transfer", json={
        "from_wallet_id": id1,
        "to_wallet_id": id2,
        "amount": 200.0,
        "note": "ATM withdraw",
    }, headers=headers)
    assert tr.status_code == 200
    assert tr.json()["from_balance"] == 800.0
    assert tr.json()["to_balance"] == 700.0

    # Create expense linked to bKash -> deducts 150 -> 650
    tx = client.post("/api/transactions/", json={
        "amount": 150.0,
        "type": "expense",
        "category": "Food/Dining",
        "date": datetime.utcnow().isoformat(),
        "note": "Burger King",
        "wallet_id": id1,
    }, headers=headers)
    assert tx.status_code == 200
    assert tx.json()["wallet_id"] == id1

    wallets_res = client.get("/api/wallets", headers=headers).json()
    bkash = next(w for w in wallets_res["wallets"] if w["id"] == id1)
    assert bkash["balance"] == 650.0


def test_loans_tracker(client):
    headers = _auth_headers(client, email="loans_test@example.com")
    r1 = client.post("/api/loans", json={"person_name": "Imran", "amount": 500, "type": "lent"}, headers=headers)
    r2 = client.post("/api/loans", json={"person_name": "Meem", "amount": 200, "type": "borrowed"}, headers=headers)
    assert r1.status_code == 200 and r2.status_code == 200

    listed = client.get("/api/loans", headers=headers).json()
    assert listed["summary"]["total_lent"] == 500
    assert listed["summary"]["total_borrowed"] == 200
    assert listed["summary"]["net"] == 300

    loan_id = r1.json()["loan"]["id"]
    settle = client.patch(f"/api/loans/{loan_id}/settle", headers=headers)
    assert settle.status_code == 200

    listed_after = client.get("/api/loans", headers=headers).json()
    assert listed_after["summary"]["total_lent"] == 0


def test_custom_categories_and_rollover_budget(client):
    headers = _auth_headers(client, email="budget_test@example.com")

    # Custom category
    cat = client.post("/api/categories", json={"name": "University", "icon": "🎓", "color": "#10b981"}, headers=headers)
    assert cat.status_code == 201
    cats_list = client.get("/api/categories", headers=headers).json()["categories"]
    assert any(c["name"] == "University" for c in cats_list)

    # Set rollover budget in Oct 2026 (limit 1000, spent 600 -> unused 400)
    b1 = client.post("/api/budgets/", json={
        "category": "University",
        "monthly_limit": 1000,
        "month": 10,
        "year": 2026,
        "rollover_enabled": True,
    }, headers=headers)
    assert b1.status_code == 200

    client.post("/api/transactions/", json={
        "amount": 600.0,
        "type": "expense",
        "category": "University",
        "date": "2026-10-15T12:00:00",
        "note": "Lab fee",
    }, headers=headers)

    # Rollover into Nov 2026 -> effective limit should be 1000 + 400 = 1400
    roll = client.post("/api/budgets/rollover?month=11&year=2026", headers=headers)
    assert roll.status_code == 200
    assert roll.json()["rolled_over_count"] == 1

    status_nov = client.get("/api/budgets/status?month=11&year=2026", headers=headers).json()
    uni = next(item for item in status_nov if item["category"] == "University")
    assert uni["rollover_amount"] == 400.0
    assert uni["effective_limit"] == 1400.0


def test_analytics_autocat_sms_forecast_anomalies_and_chat(client):
    headers = _auth_headers(client, email="ai_test@example.com")
    now = datetime.utcnow()

    # Seed normal expenses earlier today (same month) + 1 large anomaly
    for i in range(4):
        client.post("/api/transactions/", json={
            "amount": 100.0,
            "type": "expense",
            "category": "Food/Dining",
            "date": datetime(now.year, now.month, 1, 8 + i, 0).isoformat(),
            "note": "Daily lunch",
        }, headers=headers)

    client.post("/api/transactions/", json={
        "amount": 2500.0,
        "type": "expense",
        "category": "Food/Dining",
        "date": datetime(now.year, now.month, 1, 18, 0).isoformat(),
        "note": "Grand buffet treat",
    }, headers=headers)

    # Also seed one transaction in previous month to verify month filtering isolation
    prev_m = 12 if now.month == 1 else now.month - 1
    prev_y = now.year - 1 if now.month == 1 else now.year
    client.post("/api/transactions/", json={
        "amount": 777.0,
        "type": "expense",
        "category": "Transport",
        "date": datetime(prev_y, prev_m, 15, 12, 0).isoformat(),
        "note": "Last month trip",
    }, headers=headers)

    # Predict category (keyword + personal history)
    pred1 = client.post("/api/analytics/predict-category", json={"note": "pathao ride"}, headers=headers)
    assert pred1.status_code == 200
    assert pred1.json()["category"] == "Transport"

    pred2 = client.post("/api/analytics/predict-category", json={"note": "Daily lunch"}, headers=headers)
    assert pred2.status_code == 200
    assert pred2.json()["category"] == "Food/Dining"

    # SMS parser (bKash)
    sms = client.post("/api/analytics/parse-sms", json={
        "text": "You have received Tk 2,500.00 from 01711000000.\n\nbKash Payment Tk 450.00 to Foodpanda successful."
    }, headers=headers)
    assert sms.status_code == 200
    assert sms.json()["count"] == 2
    items = sms.json()["items"]
    assert items[0]["type"] == "income" and items[0]["amount"] == 2500.0
    assert items[1]["type"] == "expense" and items[1]["amount"] == 450.0

    # Forecast & anomalies
    fc = client.get("/api/analytics/forecast", headers=headers)
    assert fc.status_code == 200
    assert len(fc.json()["forecast"]) >= 1

    anom = client.get("/api/analytics/anomalies", headers=headers)
    assert anom.status_code == 200
    assert anom.json()["total_flagged"] >= 1

    # Filtered dashboard summary (current month vs previous month vs empty month vs all-time)
    dash = client.get(f"/api/analytics/dashboard-summary?month={now.month}&year={now.year}", headers=headers)
    assert dash.status_code == 200
    assert dash.json()["current_month"]["is_filtered"] is True
    assert dash.json()["current_month"]["total_expense"] == 2900.0
    assert sum(w["amount"] for w in dash.json()["weekly_trend"]) == 2900.0

    dash_prev = client.get(f"/api/analytics/dashboard-summary?month={prev_m}&year={prev_y}", headers=headers)
    assert dash_prev.status_code == 200
    assert dash_prev.json()["current_month"]["total_expense"] == 777.0

    dash_empty = client.get("/api/analytics/dashboard-summary?month=1&year=2025", headers=headers)
    assert dash_empty.status_code == 200
    assert "Savings Ratio: 0.000" in dash_empty.json()["risk_prediction"]["key_drivers"]
    assert sum(w["amount"] for w in dash_empty.json()["weekly_trend"]) == 0.0

    dash_all = client.get("/api/analytics/dashboard-summary?scope=all", headers=headers)
    assert dash_all.status_code == 200
    assert dash_all.json()["current_month"]["is_all_time"] is True
    assert dash_all.json()["current_month"]["total_expense"] == 3677.0

    # Conversational AI chat: query + quick add
    chat_q = client.post("/api/analytics/chat", json={"message": "How much did I spend on Food?"}, headers=headers)
    assert chat_q.status_code == 200
    assert "Food/Dining" in chat_q.json()["reply"]

    chat_add = client.post("/api/analytics/chat", json={"message": "Add 120 expense coffee"}, headers=headers)
    assert chat_add.status_code == 200
    assert chat_add.json()["action_taken"] == "transaction_created"
    assert chat_add.json()["transaction"]["category"] == "Food/Dining"



def test_sms_webhook_autosync_and_wallet_matching(client):
    headers = _auth_headers(client, email="webhook_sync@example.com")

    # Create Rocket & bKash wallets so webhook matches and updates their balances
    w_rocket = client.post("/api/wallets", json={"name": "Rocket", "type": "other", "balance": 500.0}, headers=headers)
    assert w_rocket.status_code == 200
    w_bkash = client.post("/api/wallets", json={"name": "bKash", "type": "bkash", "balance": 1000.0}, headers=headers)
    assert w_bkash.status_code == 200

    # 1. Fetch generated personal webhook config
    cfg = client.get("/api/analytics/sms-webhook/config", headers=headers)
    assert cfg.status_code == 200
    cfg_data = cfg.json()
    old_token = cfg_data["token"]
    assert len(old_token) >= 16
    assert cfg_data["webhook_path"] == "/api/analytics/sms-webhook"
    assert len(cfg_data["wallets"]) == 2

    # 2. Rotate secret token and verify old token is rejected
    rot = client.post("/api/analytics/sms-webhook/rotate-token", headers=headers)
    assert rot.status_code == 200
    new_token = rot.json()["token"]
    assert new_token != old_token

    rejected = client.post("/api/analytics/sms-webhook", json={
        "token": old_token,
        "text": "bKash Payment Tk 100.00 to Test",
    })
    assert rejected.status_code == 401

    # 3. Non-transaction / OTP SMS is safely ignored (even when containing a limit amount)
    ignored = client.post("/api/analytics/sms-webhook", json={
        "token": new_token,
        "sender": "bKash",
        "text": "Your bKash OTP is 123456. Never share it with anyone. Max limit Tk 25,000.",
    })
    assert ignored.status_code == 200
    assert ignored.json()["status"] == "ignored"
    assert ignored.json()["imported_count"] == 0
    assert ignored.json()["reason"]

    # 3b. Malformed JSON returns 400 clearly instead of misleading 401
    bad_json = client.post(
        "/api/analytics/sms-webhook",
        content="{not valid json",
        headers={"Content-Type": "application/json"},
    )
    assert bad_json.status_code == 400

    # 4. Rocket SMS (numeric sender 16216) auto-creates expense transaction & deducts Rocket wallet balance
    rocket_payload = {
        "token": f"  {new_token}  ",
        "sender": "16216",
        "text": "DBBL Rocket Cash Out Tk 150.00 to 01700000000. Fee Tk 0.00. TrxID ABC123.",
    }
    synced_rocket = client.post("/api/analytics/sms-webhook", json=rocket_payload)
    assert synced_rocket.status_code == 200
    r_data = synced_rocket.json()
    assert r_data["status"] == "created"
    assert r_data["matched_provider"] == "Rocket"
    assert r_data["matched_wallet"] == "Rocket"
    assert r_data["imported_count"] == 1
    assert r_data["transactions"][0]["amount"] == 150.0
    assert r_data["transactions"][0]["type"] == "expense"
    assert r_data["transactions"][0]["wallet_name"] == "Rocket"
    assert r_data["matched_wallets"][0]["new_balance"] == 350.0

    # 5. Immediate duplicate forward of same SMS is suppressed
    dup = client.post("/api/analytics/sms-webhook", json=rocket_payload)
    assert dup.status_code == 200
    assert dup.json()["status"] == "duplicate"
    assert dup.json()["matched_wallet"] == "Rocket"
    assert dup.json()["imported_count"] == 0

    # 5b. Sender 16216 WITHOUT "rocket" in body still resolves provider=Rocket and matches Rocket wallet
    rocket_numeric = client.post("/api/analytics/sms-webhook", json={
        "token": new_token,
        "sender": "16216",
        "text": "Cash-Out BDT 50.00 at Agent 01711000000. Bal Tk 300.00.",
    })
    assert rocket_numeric.status_code == 200
    rn_data = rocket_numeric.json()
    assert rn_data["status"] == "created"
    assert rn_data["matched_provider"] == "Rocket"
    assert rn_data["matched_wallet"] == "Rocket"
    assert rn_data["transactions"][0]["amount"] == 50.0
    assert rn_data["matched_wallets"][0]["new_balance"] == 300.0

    # 6. X-Webhook-Token header works & income SMS with ৳ symbol credits bKash wallet
    synced_bkash = client.post(
        "/api/analytics/sms-webhook",
        json={"sender": "bKash", "text": "You have received ৳250.00 from 01711111111 via bkash. TrxID XYZ999."},
        headers={"X-Webhook-Token": new_token},
    )
    assert synced_bkash.status_code == 200
    b_data = synced_bkash.json()
    assert b_data["status"] == "created"
    assert b_data["matched_provider"] == "bKash"
    assert b_data["matched_wallet"] == "bKash"
    assert b_data["transactions"][0]["type"] == "income"
    assert b_data["transactions"][0]["wallet_name"] == "bKash"
    assert b_data["matched_wallets"][0]["new_balance"] == 1250.0

    # 6b. Blank X-Webhook-Token header does not shadow valid body token
    synced_nagad = client.post(
        "/api/analytics/sms-webhook",
        json={"token": new_token, "sender": "nagad", "text": "Money Received. Amount: Tk: 100.00 from 01811000000."},
        headers={"X-Webhook-Token": "   "},
    )
    assert synced_nagad.status_code == 200
    assert synced_nagad.json()["status"] == "created"
    assert synced_nagad.json()["matched_provider"] == "Nagad"
    assert synced_nagad.json()["transactions"][0]["type"] == "income"
    assert synced_nagad.json()["transactions"][0]["amount"] == 100.0

    # 7. First-class Rocket wallet creation normalizes type and assigns Rocket defaults
    w_rocket_fc = client.post("/api/wallets", json={"name": "DBBL Rocket", "type": "Rocket", "balance": 200.0}, headers=headers)
    assert w_rocket_fc.status_code == 200
    assert w_rocket_fc.json()["wallet"]["type"] == "rocket"
    assert w_rocket_fc.json()["wallet"]["color"] == "#9333ea"



def test_full_account_vault_export_and_container_reset_restore(client):
    headers = _auth_headers(client, email="vault_recovery@example.com")

    # 1. Populate all entities: profile, custom category, wallets, transfer, loan, bill, goal, budget, tx, webhook token
    client.put("/api/auth/me", json={
        "full_name": "Vault Tester",
        "monthly_income": 45000.0,
        "target_savings_goal": 12000.0,
        "currency": "BDT",
    }, headers=headers)

    cfg = client.get("/api/analytics/sms-webhook/config", headers=headers)
    assert cfg.status_code == 200
    saved_hook_token = cfg.json()["token"]

    c_res = client.post("/api/categories", json={"name": "Hostel", "type": "expense", "icon": "🏠", "color": "#10b981"}, headers=headers)
    assert c_res.status_code == 201

    w1 = client.post("/api/wallets", json={"name": "bKash", "type": "bkash", "balance": 2000.0}, headers=headers).json()["wallet"]
    w2 = client.post("/api/wallets", json={"name": "Rocket", "type": "other", "balance": 500.0}, headers=headers).json()["wallet"]
    tr = client.post("/api/wallets/transfer", json={
        "from_wallet_id": w1["id"],
        "to_wallet_id": w2["id"],
        "amount": 300.0,
        "note": "Rocket top-up",
    }, headers=headers)
    assert tr.status_code == 200

    l1 = client.post("/api/loans", json={"person_name": "Imran", "amount": 900.0, "type": "lent", "note": "Lunch"}, headers=headers).json()["loan"]
    l2 = client.post("/api/loans", json={"person_name": "Meem", "amount": 400.0, "type": "borrowed"}, headers=headers).json()["loan"]
    client.patch(f"/api/loans/{l2['id']}/settle", headers=headers)

    b1 = client.post("/api/bills/", json={
        "title": "Fiber Internet",
        "amount": 1000.0,
        "due_date": "2026-12-10T12:00:00",
        "recurring_frequency": "monthly",
        "category": "Utilities",
    }, headers=headers)
    assert b1.status_code == 201

    g1 = client.post("/api/goals/", json={
        "title": "Laptop Upgrade",
        "target_amount": 60000.0,
        "current_amount": 15000.0,
        "icon": "💻",
    }, headers=headers)
    assert g1.status_code == 201

    bud = client.post("/api/budgets/", json={
        "category": "Hostel",
        "monthly_limit": 5000.0,
        "month": 12,
        "year": 2026,
        "rollover_enabled": True,
    }, headers=headers)
    assert bud.status_code == 200

    tx = client.post("/api/transactions/", json={
        "amount": 250.0,
        "type": "expense",
        "category": "Hostel",
        "date": "2026-12-01T10:00:00",
        "note": "Desk lamp",
        "wallet_id": w2["id"],
    }, headers=headers)
    assert tx.status_code == 200

    # 2. Export complete account vault
    vault_res = client.get("/api/sync/vault", headers=headers)
    assert vault_res.status_code == 200
    vault = vault_res.json()
    assert vault["db_instance_id"]
    assert vault["entity_counts"]["wallets"] == 2
    assert vault["entity_counts"]["wallet_transfers"] == 1
    assert vault["entity_counts"]["loans"] == 2
    assert vault["entity_counts"]["bills"] == 1
    assert vault["entity_counts"]["goals"] == 1
    assert vault["entity_counts"]["category_budgets"] == 1
    assert vault["entity_counts"]["custom_categories"] == 1
    assert vault["user_profile"]["sms_webhook_token"] == saved_hook_token

    # 3. Restore snapshot into a fresh empty account (simulating ephemeral container reset + re-login)
    fresh_headers = _auth_headers(client, email="vault_restored@example.com")
    restore_payload = {
        "mode": "merge_missing",
        "restore_transactions": True,
        "user_profile": {
            "full_name": "Vault Tester Restored",
            "monthly_income": 45000.0,
            "target_savings_goal": 12000.0,
            "currency": "BDT",
            "sms_webhook_token": "custom_restored_hook_tok_999",
        },
        "custom_categories": vault["custom_categories"],
        "wallets": vault["wallets"],
        "wallet_transfers": vault["wallet_transfers"],
        "loans": vault["loans"],
        "bills": vault["bills"],
        "goals": vault["goals"],
        "category_budgets": vault["category_budgets"],
        "transactions": vault["transactions"],
    }
    res = client.post("/api/sync/vault/restore", json=restore_payload, headers=fresh_headers)
    assert res.status_code == 200
    counts = res.json()["restored"]
    assert counts["wallets"] == 2
    assert counts["wallet_transfers"] == 1
    assert counts["loans"] == 2
    assert counts["bills"] == 1
    assert counts["goals"] == 1
    assert counts["category_budgets"] == 1
    assert counts["custom_categories"] == 1
    assert counts["transactions"] == 1

    # Verify restored bills, loans (including settled flag), goals, webhook token & transaction wallet link
    restored_vault = client.get("/api/sync/vault", headers=fresh_headers).json()
    assert len(restored_vault["bills"]) == 1
    assert restored_vault["bills"][0]["title"] == "Fiber Internet"
    assert len(restored_vault["loans"]) == 2
    assert any(l["person_name"] == "Meem" and l["is_settled"] is True for l in restored_vault["loans"])
    assert restored_vault["goals"][0]["current_amount"] == 15000.0
    assert restored_vault["transactions"][0]["wallet_name"] == "Rocket"
    assert restored_vault["user_profile"]["sms_webhook_token"] == "custom_restored_hook_tok_999"

    # 4. Verify deleting a wallet with linked transactions & transfers never throws FK error
    rocket_id = next(w["id"] for w in restored_vault["wallets"] if w["name"] == "Rocket")
    del_w = client.delete(f"/api/wallets/{rocket_id}", headers=fresh_headers)
    assert del_w.status_code == 200
    after_del = client.get("/api/sync/vault", headers=fresh_headers).json()
    assert len(after_del["wallets"]) == 1
    assert after_del["transactions"][0]["wallet_id"] is None


def test_gemini_ai_endpoints_context_structured_parse_and_fallback(client, monkeypatch):
    from datetime import datetime as _dt, timedelta as _td
    from types import SimpleNamespace
    from routers import ai_routes

    # 1. Require JWT auth on both AI endpoints
    assert client.post("/api/ai/chat", json={"message": "hello"}).status_code == 401
    assert client.post("/api/ai/parse-transaction", json={"text": "burger 450"}).status_code == 401

    headers = _auth_headers(client, email="gemini_ai_tester@example.com")

    # Seed user-scoped records for current month + custom category + budget + goal + overdue/upcoming bills
    now = _dt.utcnow()
    client.post("/api/categories", json={"name": "Tuition", "type": "expense", "icon": "🎓", "color": "#10b981"}, headers=headers)
    client.post("/api/transactions/", json={
        "amount": 20000, "type": "income", "category": "Other",
        "date": now.isoformat(), "note": "Monthly salary",
    }, headers=headers)
    client.post("/api/transactions/", json={
        "amount": 1200, "type": "expense", "category": "Food/Dining",
        "date": now.isoformat(), "note": "Team lunch",
    }, headers=headers)
    client.post("/api/budgets/", json={
        "category": "Food/Dining", "monthly_limit": 5000,
        "month": now.month, "year": now.year,
    }, headers=headers)
    client.post("/api/goals/", json={
        "title": "Laptop Fund", "target_amount": 80000, "current_amount": 25000,
    }, headers=headers)
    client.post("/api/bills/", json={
        "title": "Overdue Gas", "amount": 1080,
        "due_date": (now - _td(days=2)).isoformat(), "category": "Utilities",
    }, headers=headers)
    client.post("/api/bills/", json={
        "title": "Upcoming Internet", "amount": 800,
        "due_date": (now + _td(days=4)).isoformat(), "category": "Utilities",
    }, headers=headers)

    # 2. Placeholder key returns clean 503 instead of crashing or returning 401
    monkeypatch.setenv("GEMINI_API_KEY", "PASTE_MY_KEY_HERE")
    unconf = client.post("/api/ai/chat", json={"message": "amar khobor ki?"}, headers=headers)
    assert unconf.status_code == 503
    assert "GEMINI_API_KEY" in unconf.json()["detail"]

    # 3. Mock genai.Client for chat + multi-turn history + primary->fallback retry + parse-transaction
    captured_calls = []

    class _FakeInteractions:
        def create(self, **kwargs):
            captured_calls.append(kwargs)
            model = kwargs["model"]
            mode = getattr(_FakeClient, "mode", "ok")
            if mode == "fallback" and model == "gemini-4-hydrogen":
                raise RuntimeError("429 RESOURCE_EXHAUSTED: rate limit")
            if mode == "both_fail":
                raise RuntimeError("429 RESOURCE_EXHAUSTED: quota exceeded")
            if mode == "timeout":
                raise TimeoutError("The read operation timed out")
            if kwargs.get("response_format"):
                return SimpleNamespace(
                    status="completed",
                    output_text='{"amount": 450, "type": "expense", "category": "food", "description": "Burger", "date": "2026-12-11"}',
                    steps=[],
                )
            return SimpleNamespace(
                status="completed",
                output_text="এই মাসে আপনার মোট খরচ ৳1,200 এবং মোট আয় ৳20,000।",
                steps=[],
            )

    class _FakeClient:
        mode = "ok"
        last_http_options = None
        def __init__(self, *args, **kwargs):
            _FakeClient.last_http_options = kwargs.get("http_options")
            self.interactions = _FakeInteractions()

    monkeypatch.setenv("GEMINI_API_KEY", "AIzaFakeUnitTestKey12345")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-4-hydrogen")
    monkeypatch.setenv("GEMINI_FALLBACK_MODEL", "gemini-3.8-flash")
    ai_routes._MODEL_COOLDOWN_UNTIL.clear()
    monkeypatch.setattr(ai_routes.genai, "Client", _FakeClient)

    # Chat with history & SQLAlchemy financial summary verification
    chat_res = client.post("/api/ai/chat", json={
        "message": "এই মাসে কোথায় বেশি খরচ হলো?",
        "history": [
            {"role": "user", "text": "Hi"},
            {"role": "assistant", "text": "Hello! Ask about your finances."},
        ],
    }, headers=headers)
    assert chat_res.status_code == 200
    assert chat_res.json()["model_used"] == "gemini-4-hydrogen"
    assert "৳1,200" in chat_res.json()["reply"]

    last_call = captured_calls[-1]
    sys_inst = last_call["system_instruction"]
    assert "৳20,000.00" in sys_inst
    assert "৳1,200.00" in sys_inst
    assert "Food/Dining" in sys_inst
    assert "Laptop Fund" in sys_inst
    assert "Overdue Gas" in sys_inst
    assert "Upcoming Internet" in sys_inst
    assert isinstance(last_call["input"], list) and len(last_call["input"]) == 3

    # Automatic fallback to gemini-3.8-flash on primary model failure
    ai_routes._MODEL_COOLDOWN_UNTIL.clear()
    _FakeClient.mode = "fallback"
    fb_res = client.post("/api/ai/chat", json={"message": "Balance?"}, headers=headers)
    assert fb_res.status_code == 200
    assert fb_res.json()["model_used"] == "gemini-3.8-flash"
    assert captured_calls[-1]["generation_config"]["thinking_level"] == "low"

    # Friendly 429 JSON error when all candidate models fail
    ai_routes._MODEL_COOLDOWN_UNTIL.clear()
    _FakeClient.mode = "both_fail"
    fail_res = client.post("/api/ai/chat", json={"message": "Balance?"}, headers=headers)
    assert fail_res.status_code == 429
    assert "busy" in fail_res.json()["detail"].lower()

    # Structured parse-transaction returns mapped category & does NOT persist transaction in DB
    ai_routes._MODEL_COOLDOWN_UNTIL.clear()
    _FakeClient.mode = "ok"
    before_count = len(client.get("/api/transactions/", headers=headers).json())
    parse_res = client.post("/api/ai/parse-transaction", json={"text": "Ajke burger khelam 450 taka"}, headers=headers)
    assert parse_res.status_code == 200
    parsed = parse_res.json()
    assert parsed["amount"] == 450.0
    assert parsed["type"] == "expense"
    assert parsed["category"] == "Food/Dining"
    assert parsed["description"] == "Burger"
    assert parsed["date"] == "2026-12-11"
    assert parsed["model_used"] == "gemini-4-hydrogen"
    assert captured_calls[-1]["timeout"] == 16.0
    assert captured_calls[-1]["generation_config"]["thinking_level"] == "minimal"
    assert _FakeClient.last_http_options["retry_options"]["attempts"] == 1
    after_count = len(client.get("/api/transactions/", headers=headers).json())
    assert after_count == before_count

    # Timeout returns clean 503 JSON message without hanging
    ai_routes._MODEL_COOLDOWN_UNTIL.clear()
    _FakeClient.mode = "timeout"
    to_res = client.post("/api/ai/chat", json={"message": "Balance?"}, headers=headers)
    assert to_res.status_code == 503
    assert "too long" in to_res.json()["detail"].lower()


def test_vault_restore_december_transactions_even_when_wallets_already_exist(client):
    headers = _auth_headers(client, email="december_restore@example.com")
    # Simulate user already having a wallet (e.g. partial restore earlier) + 0/seed transactions
    client.post("/api/wallets", json={"name": "Rocket", "type": "other", "balance": 390.72}, headers=headers)

    # Restore December 2026 transactions cleanly via vault/restore
    restore_res = client.post("/api/sync/vault/restore", json={
        "mode": "merge_missing",
        "restore_transactions": True,
        "transactions": [
            {
                "amount": 1500.0,
                "type": "income",
                "category": "Other",
                "date": "2026-12-05T12:00:00",
                "note": "December Allowance",
            },
            {
                "amount": 450.0,
                "type": "expense",
                "category": "Food/Dining",
                "date": "2026-12-10T12:00:00",
                "note": "December Burger",
            },
        ],
    }, headers=headers)
    assert restore_res.status_code == 200
    assert restore_res.json()["restored"]["transactions"] == 2

    dash = client.get("/api/analytics/dashboard-summary", params={"month": 12, "year": 2026}, headers=headers).json()
    assert dash["current_month"]["total_income"] == 1500.0
    assert dash["current_month"]["total_expense"] == 450.0


def test_vault_restore_merges_missing_history_even_when_post_reset_tx_exists(client):
    headers = _auth_headers(client, email="merge_history@example.com")
    w = client.post("/api/wallets", json={"name": "bKash", "type": "bkash", "balance": 1000.0}, headers=headers).json()["wallet"]

    # Simulate 1 post-reset SMS/manual transaction already present on the reset container
    client.post("/api/transactions/", json={
        "amount": 200.0,
        "type": "expense",
        "category": "Food/Dining",
        "date": "2026-12-28T10:00:00",
        "note": "Post-reset Coffee",
        "wallet_id": w["id"],
    }, headers=headers)

    # Restore richer Oct-Dec history alongside the post-reset transaction (including 1 duplicate of the post-reset item)
    res = client.post("/api/sync/vault/restore", json={
        "mode": "merge_missing",
        "restore_transactions": True,
        "transactions": [
            {"amount": 200.0, "type": "expense", "category": "Food/Dining", "date": "2026-12-28T10:00:00", "note": "Post-reset Coffee", "wallet_name": "bKash"},
            {"amount": 3500.0, "type": "income", "category": "Other", "date": "2026-10-15T12:00:00", "note": "October Freelance"},
            {"amount": 850.0, "type": "expense", "category": "Shopping", "date": "2026-11-20T12:00:00", "note": "November Shoes"},
        ],
    }, headers=headers)
    assert res.status_code == 200
    assert res.json()["restored"]["transactions"] == 2

    all_txs = client.get("/api/transactions/", headers=headers).json()
    assert len(all_txs) == 3
    notes = {t["note"] for t in all_txs}
    assert notes == {"Post-reset Coffee", "October Freelance", "November Shoes"}


def test_batch_import_skips_obvious_duplicates(client):
    headers = _auth_headers(client, email="batch_dedup@example.com")
    w = client.post("/api/wallets", json={"name": "Cash", "type": "cash", "balance": 1000.0}, headers=headers).json()["wallet"]

    first_batch = [
        {
            "amount": 120.0,
            "type": "expense",
            "category": "Food/Dining",
            "date": "2026-12-15T12:00:00",
            "note": "Campus Lunch",
            "wallet_id": w["id"],
        },
        {
            "amount": 500.0,
            "type": "income",
            "category": "Other",
            "date": "2026-12-16T12:00:00",
            "note": "Freelance Tip",
            "wallet_id": w["id"],
        },
    ]
    res1 = client.post("/api/transactions/batch", json=first_batch, headers=headers)
    assert res1.status_code == 201
    assert len(res1.json()) == 2

    # Re-importing the exact same backup rows + 1 genuinely new row skips the 2 duplicates
    second_batch = first_batch + [
        {
            "amount": 80.0,
            "type": "expense",
            "category": "Transport",
            "date": "2026-12-17T12:00:00",
            "note": "Rickshaw",
            "wallet_id": w["id"],
        }
    ]
    res2 = client.post("/api/transactions/batch", json=second_batch, headers=headers)
    assert res2.status_code == 201
    created_second = res2.json()
    assert len(created_second) == 1
    assert created_second[0]["note"] == "Rickshaw"

    all_txs = client.get("/api/transactions/", headers=headers).json()
    assert len(all_txs) == 3
    wallets_res = client.get("/api/wallets", headers=headers).json()
    cash_w = next(item for item in wallets_res["wallets"] if item["id"] == w["id"])
    # 1000 - 120 + 500 - 80 = 1300 (duplicates did NOT double-adjust wallet balance)
    assert cash_w["balance"] == 1300.0


def test_sms_webhook_bangla_digits_multiline_and_legacy_rocket_other(client):
    headers = _auth_headers(client, email="bangla_rocket_sms@example.com")
    # Existing PostgreSQL wallet saved earlier as type='other' with name 'Rocket'
    w_res = client.post("/api/wallets", json={"name": "Rocket", "type": "other", "balance": 1000.0}, headers=headers)
    assert w_res.status_code == 200
    w = w_res.json()["wallet"]

    token = client.get("/api/analytics/sms-webhook/config", headers=headers).json()["token"]

    # Multiline iOS Shortcuts Dictionary payload with Bangla numerals & date separated after blank lines
    sms_res = client.post("/api/analytics/sms-webhook", json={
        "token": token,
        "sender": "16216",
        "text": "Cash Out Tk ২৫০.০০ to ০১৭১১১২২২৩৩.\n\nFee Tk ০.০০. Bal Tk ৭৫০.০০. TrxID BN99 on ১৮/১২/২০২৬",
    })
    assert sms_res.status_code == 200
    body = sms_res.json()
    assert body["status"] == "created"
    assert body["matched_provider"] == "Rocket"
    assert body["matched_wallet"] == "Rocket"
    assert body["imported_count"] == 1
    assert body["transactions"][0]["amount"] == 250.0
    assert body["transactions"][0]["type"] == "expense"
    assert "01711122233" in body["transactions"][0]["note"]

    # Check extracted normalized Bangla date survived across the double newline
    all_txs = client.get("/api/transactions/", headers=headers).json()
    assert any(t["date"].startswith("2026-12-18") and t["amount"] == 250.0 for t in all_txs)

    # Check legacy type='other' Rocket wallet balance updated cleanly
    wallets_res = client.get("/api/wallets", headers=headers).json()
    rocket_w = next(item for item in wallets_res["wallets"] if item["id"] == w["id"])
    assert rocket_w["balance"] == 750.0

    # Raw unescaped newline inside JSON body is also tolerated cleanly
    raw_multiline_json = (
        '{"token": "' + token + '", "sender": "bKash", "text": "You have received Tk ১০০.০০\nfrom ০১৮১২৩৪৫৬৭৮."}'
    )
    raw_res = client.post(
        "/api/analytics/sms-webhook",
        content=raw_multiline_json,
        headers={"Content-Type": "application/json"},
    )
    assert raw_res.status_code == 200
    assert raw_res.json()["status"] == "created"
    assert raw_res.json()["transactions"][0]["amount"] == 100.0


def test_production_database_url_normalization_and_sqlite_refusal():
    import os
    import subprocess
    import sys
    import database as db_mod

    assert db_mod._normalize_database_url("  postgres://u:p@h:5432/db  ") == "postgresql+psycopg://u:p@h:5432/db"
    assert db_mod._normalize_database_url("postgresql://u:p@h:5432/db") == "postgresql+psycopg://u:p@h:5432/db"
    assert db_mod._normalize_database_url("postgresql+psycopg://u:p@h:5432/db") == "postgresql+psycopg://u:p@h:5432/db"
    assert db_mod._normalize_database_url("postgresql+psycopg2://u:p@h:5432/db") == "postgresql+psycopg2://u:p@h:5432/db"

    backend_dir = os.path.dirname(db_mod.__file__)
    env = {
        k: v for k, v in os.environ.items()
        if k not in ("DATABASE_URL", "POSTGRES_URL", "SQLITE_DB_PATH")
    }
    env["RENDER"] = "true"
    proc = subprocess.run(
        [sys.executable, "-c", "import database"],
        cwd=backend_dir,
        env=env,
        capture_output=True,
        text=True,
    )
    assert proc.returncode != 0
    assert "DATABASE_URL must be configured" in (proc.stderr + proc.stdout)
