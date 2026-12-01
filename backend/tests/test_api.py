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
