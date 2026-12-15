"""Verify one missing POS cash sale through the authenticated Testing app RPCs."""
import json
import os
from pathlib import Path
import urllib.error
import urllib.parse
import urllib.request
import uuid

BASE = "https://ddauuodnxnclabevwmgu.supabase.co"
NOTE = "QueueGo Testing POS evidence"
REQUEST = str(uuid.uuid5(uuid.NAMESPACE_URL, "queuego-testing-pos-sale-v1"))
OUT = Path("artifacts/testing-pos-sale")
OUT.mkdir(parents=True, exist_ok=True)
evidence = {"environment": "Supabase Testing", "method": "authenticated app POS RPCs", "passed": False}

def api(path, key, token=None, body=None):
    headers = {"apikey": key, "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, headers=headers,
        data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise RuntimeError("Testing API rejected " + path.split("?")[0] + " HTTP " + str(error.code)) from None

def rpc(name, key, token, body=None):
    return api("/rest/v1/rpc/" + name, key, token, body or {})

def run():
    key = os.environ.get("QG_TESTING_PUBLIC_KEY", "")
    phone = os.environ.get("QG_MERCHANT_REVIEW_PHONE", "")
    password = os.environ.get("QG_MERCHANT_REVIEW_PASSWORD", "")
    if not key.startswith("sb_publishable_") or phone != "0222222222" or not password:
        raise RuntimeError("Dedicated Testing merchant credentials unavailable")
    try:
        grant = api("/auth/v1/token?grant_type=password", key, body={"phone": "+66" + phone[1:], "password": password})
    except RuntimeError as error:
        if not any("HTTP " + str(code) in str(error) for code in (400, 401, 422)):
            raise
        grant = api("/auth/v1/token?grant_type=password", key, body={"email": phone + "@auth.queuetech.local", "password": password})
    token = grant["access_token"]
    uid = grant["user"]["id"]
    users = api("/rest/v1/users?select=id,role,status&auth_user_id=eq." + urllib.parse.quote(uid), key, token)
    if len(users) != 1 or users[0]["role"] != "shop" or users[0]["status"] != "active":
        raise RuntimeError("Unexpected Testing merchant")
    shops = api("/rest/v1/shop_profiles?select=id,status,onboarding_status&user_id=eq." +
                urllib.parse.quote(users[0]["id"]) + "&archived_at=is.null", key, token)
    if len(shops) != 1 or shops[0]["status"] != "active" or shops[0]["onboarding_status"] != "approved":
        raise RuntimeError("Approved Testing shop unavailable")
    shop = shops[0]["id"]
    if str(rpc("pos_my_shop", key, token)) != shop:
        raise RuntimeError("POS shop mismatch")
    products = api("/rest/v1/products?select=id,name,pos_price,available,pos_available&shop_id=eq." +
        urllib.parse.quote(shop) + "&name=eq.QueueGo%20E2E%20Omelette", key, token)
    if len(products) != 1 or not products[0]["available"] or not products[0]["pos_available"] or float(products[0]["pos_price"]) != 50:
        raise RuntimeError("Existing POS Testing product unavailable")
    shift = rpc("pos_current_shift", key, token)
    if shift.get("open") and shift.get("opening_note") != NOTE:
        raise RuntimeError("An unrelated Testing cash shift is open")
    bill = rpc("pos_create_bill_once", key, token, {"p_request": REQUEST, "p_type": "TAKEAWAY",
        "p_table": None, "p_product": products[0]["id"], "p_note": NOTE})
    if not isinstance(bill, str):
        raise RuntimeError("Unexpected POS bill identifier")
    def read_bill():
        rows = api("/rest/v1/orders?select=id,sales_channel,payment_status,bill_status,payment_method,total_amount,gp_rate,gp_amount,staff_id&id=eq." +
            urllib.parse.quote(bill), key, token)
        if len(rows) != 1 or rows[0]["sales_channel"] != "POS":
            raise RuntimeError("POS bill readback unavailable")
        row = rows[0]
        if float(row["total_amount"]) != 50 or float(row["gp_rate"]) != 0 or float(row["gp_amount"]) != 0:
            raise RuntimeError("POS price or GP mismatch")
        return row
    row = read_bill()
    if row["payment_status"] != "PAID":
        if row["payment_status"] != "UNPAID":
            raise RuntimeError("POS bill is not payable")
        if not shift.get("open"):
            shift = rpc("pos_open_shift", key, token, {"p_opening_float": 0, "p_note": NOTE})
        if not shift.get("open") or shift.get("opening_note") != NOTE:
            raise RuntimeError("Testing cash shift not confirmed")
        rpc("pos_take_payment", key, token, {"p_order": bill, "p_method": "cash", "p_cash_received": 50})
        row = read_bill()
    if row["payment_status"] != "PAID" or row["bill_status"] != "CLOSED" or row["payment_method"] != "cash":
        raise RuntimeError("Cash payment not confirmed")
    payments = api("/rest/v1/payments?select=amount,status,payment_method&order_id=eq." + urllib.parse.quote(bill), key, token)
    if len(payments) != 1 or payments[0]["status"] != "paid" or payments[0]["payment_method"] != "cash" or float(payments[0]["amount"]) != 50:
        raise RuntimeError("Cash payment record mismatch")
    current = rpc("pos_current_shift", key, token)
    if current.get("open") and current.get("opening_note") == NOTE and float(current["expected_cash"]) == 50:
        closed = rpc("pos_close_shift", key, token, {"p_counted_cash": 50, "p_note": NOTE})
        if closed.get("open"):
            raise RuntimeError("Testing cash shift not closed")
        evidence["test_shift_closed"] = True
    evidence.update(passed=True, bill_id=bill, total=50, gp_rate=0, gp_amount=0, cash_payment_verified=True)

try:
    run()
finally:
    (OUT / "result.json").write_text(json.dumps(evidence, indent=2) + "\n")
    print(json.dumps(evidence))
