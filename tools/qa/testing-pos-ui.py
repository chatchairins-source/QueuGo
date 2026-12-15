"""Exercise only the missing Merchant POS cash-sale UI on Supabase Testing."""
import json
import os
from pathlib import Path
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://ddauuodnxnclabevwmgu.supabase.co"
NOTE = "QueueGo POS UI 20261215"
PRODUCT = "QueueGo E2E Omelette"

def run(ui, phone, password):
    key = os.environ.get("QG_TESTING_PUBLIC_KEY", "")
    if not key.startswith("sb_publishable_") or phone != "0222222222" or not password:
        raise RuntimeError("Dedicated Testing merchant configuration unavailable")
    def api(path, token=None, body=None):
        headers = {"apikey": key, "Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        req = urllib.request.Request(BASE + path, headers=headers,
            data=json.dumps(body).encode() if body is not None else None)
        try:
            with urllib.request.urlopen(req, timeout=25) as res:
                return json.load(res)
        except urllib.error.HTTPError as e:
            raise RuntimeError("Testing API HTTP " + str(e.code)) from None
    try:
        grant = api("/auth/v1/token?grant_type=password", body={"phone": "+66" + phone[1:], "password": password})
    except RuntimeError:
        grant = api("/auth/v1/token?grant_type=password", body={"email": phone + "@auth.queuetech.local", "password": password})
    token = grant["access_token"]
    user = api("/rest/v1/users?select=id,role,status&auth_user_id=eq." + urllib.parse.quote(grant["user"]["id"]), token)
    if len(user) != 1 or user[0]["role"] != "shop" or user[0]["status"] != "active":
        raise RuntimeError("Testing merchant role unavailable")
    shop = api("/rest/v1/shop_profiles?select=id,status,onboarding_status&user_id=eq." + urllib.parse.quote(user[0]["id"]) + "&archived_at=is.null", token)
    if len(shop) != 1 or shop[0]["status"] != "active" or shop[0]["onboarding_status"] != "approved":
        raise RuntimeError("Approved Testing shop unavailable")
    shop_id = shop[0]["id"]
    products = api("/rest/v1/products?select=id,pos_price,available,pos_available&shop_id=eq." + urllib.parse.quote(shop_id) +
                   "&name=eq." + urllib.parse.quote(PRODUCT), token)
    if len(products) != 1 or not products[0]["available"] or not products[0]["pos_available"] or float(products[0]["pos_price"]) != 50:
        raise RuntimeError("Existing POS Testing product unavailable")
    def bills():
        return api("/rest/v1/orders?select=id,order_number,note,created_at,bill_status,payment_status,payment_method,kitchen_status,total_amount,gp_rate,gp_amount&shop_id=eq." +
                   urllib.parse.quote(shop_id) + "&sales_channel=eq.POS&order=created_at.desc&limit=100", token)
    def shift():
        return api("/rest/v1/rpc/pos_current_shift", token, {})
    initial = bills()
    if any(b.get("created_at", "") >= "2026-12-15T12:00:00" for b in initial):
        raise RuntimeError("A later POS bill exists; inspect before any further action")
    baseline = {b["id"] for b in initial}
    if any(b["bill_status"] != "CLOSED" for b in initial):
        raise RuntimeError("Unrelated open POS bill exists")
    if shift().get("open"):
        raise RuntimeError("Unrelated cash shift is open")
    ui.OUT = Path("artifacts/testing-artifact-install/pos-ui-sale")
    ui.OUT.mkdir(parents=True, exist_ok=True)
    report = {"environment":"Supabase Testing","method":"Android Merchant POS UI","passed":False}
    def save():
        (ui.OUT / "result.json").write_text(json.dumps(report, indent=2) + "\n")
    def wait_label(label, contains=False, scroll=False, seconds=55):
        end = time.monotonic() + seconds
        attempts = 0
        while time.monotonic() < end:
            ns = ui.nodes()
            matches = [n for n in ns if n.get("package") == ui.PKG and ui.rect(n) and
                (any(label in t for t in ui.labels(n)) if contains else ui.has_label(n, label))]
            if matches:
                clickable = [n for n in matches if n.get("clickable") == "true"]
                return clickable[-1] if clickable else matches[-1]
            if scroll and attempts < 7:
                ui.swipe_vertical("up")
                attempts += 1
            time.sleep(1)
        raise RuntimeError("POS control unavailable")
    def tap(label, **kw):
        ui.tap(wait_label(label, **kw))
    def wait_bill(condition, seconds=60):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            found = [b for b in bills() if b["id"] not in baseline]
            if len(found) > 1:
                raise RuntimeError("Ambiguous POS test bill")
            if len(found) == 1 and condition(found[0]):
                return found[0]
            time.sleep(2)
        raise RuntimeError("POS test bill transition not confirmed")
    try:
        report["stage"] = "open_pos"; save()
        ui.tap_label(ui.scroll_to_label("หน้าร้าน POS"), "หน้าร้าน POS")
        wait_label("QueueMarket หน้าร้าน")
        ui.shot("pos-counter")
        # Use takeaway when the shop has kitchen mode.
        ns = ui.nodes()
        if any("รับกลับ" in t for n in ns if n.get("package") == ui.PKG for t in ui.labels(n)):
            tap("รับกลับ", contains=True)
        report["stage"] = "filter_product"; save()
        tap("ค้นหาสินค้า")
        ui.input_credential(PRODUCT.replace(" ", "%s"))
        ui.run(["shell","input","keyevent","4"])
        end = time.monotonic() + 60
        product_node = None
        while time.monotonic() < end:
            matches = [n for n in ui.nodes() if n.get("package") == ui.PKG and
                n.get("text", "").strip() == PRODUCT and n.get("class") != "android.widget.EditText"
                and ui.rect(n) and 500 < (ui.rect(n)[1] + ui.rect(n)[3]) // 2 < 1250]
            if matches:
                product_node = matches[-1]
                break
            # Start above the fixed bill summary so the catalog receives the gesture.
            ui.run(["shell","input","swipe","220","1600","220","750","600"])
            time.sleep(1)
        if product_node is None:
            raise RuntimeError("Visible POS product card unavailable")
        report["stage"] = "create_bill_once"; save()
        ui.shot("product-before-sale")
        ui.tap(product_node)
        bill = wait_bill(lambda b: b["bill_status"] != "CLOSED")
        report["bill_created"] = True; save()
        ui.shot("bill-created")
        if bill["kitchen_status"] == "NEW":
            ns = ui.nodes()
            if any(ui.has_label(n, "ส่งเข้าครัว") for n in ns if n.get("package") == ui.PKG):
                tap("ส่งเข้าครัว")
                bill = wait_bill(lambda b: b["kitchen_status"] != "NEW")
                tap("ครัว")
                wait_label(bill["order_number"], scroll=True)
                for state, label, next_state in (
                    ("SENT_TO_KITCHEN","เริ่มทำ","COOKING"),("COOKING","พร้อมเสิร์ฟ","READY")):
                    if bill["kitchen_status"] == state:
                        tap(label, scroll=True)
                        bill = wait_bill(lambda b: b["kitchen_status"] == next_state)
                tap("คิดเงิน")
        else:
            tap("คิดเงิน", scroll=True)
        if not shift().get("open"):
            report["stage"] = "open_test_shift"; save()
            field = wait_label("เงินสดต้นกะ (บาท)", contains=True, scroll=True)
            ui.tap(field); ui.input_credential("0")
            ui.run(["shell","input","keyevent","4"])
            tap("เปิดกะรับเงิน", scroll=True)
            end = time.monotonic() + 45
            while time.monotonic() < end and not shift().get("open"):
                time.sleep(2)
            if not shift().get("open"):
                raise RuntimeError("Testing shift not confirmed")
            report["opened_test_shift"] = True; save()
        report["stage"] = "cash_payment_once"; save()
        # The newly created bill may already be selected. Select it only if needed.
        if not any(ui.has_label(n, "ยืนยันรับเงินและปิดบิล") for n in ui.nodes() if n.get("package") == ui.PKG):
            tap(bill["order_number"], scroll=True)
        tap("รับพอดี ฿", contains=True, scroll=True)
        tap("ยืนยันรับเงินและปิดบิล", scroll=True)
        bill = wait_bill(lambda b: b["payment_status"] == "PAID" and b["bill_status"] == "CLOSED")
        if bill["payment_method"] != "cash" or float(bill["total_amount"]) != 50 or float(bill["gp_rate"]) != 0 or float(bill["gp_amount"]) != 0:
            raise RuntimeError("POS cash or GP verification failed")
        payments = api("/rest/v1/payments?select=amount,status,payment_method&order_id=eq." + urllib.parse.quote(bill["id"]), token)
        if len(payments) != 1 or payments[0]["status"] != "paid" or payments[0]["payment_method"] != "cash" or float(payments[0]["amount"]) != 50:
            raise RuntimeError("POS payment readback failed")
        report.update(passed=True,stage="completed",cash_verified=True,gp_amount=0,payment_count=1)
        ui.shot("cash-sale-completed")
        save()
        if report.get("opened_test_shift") and shift().get("open") and float(shift().get("expected_cash", -1)) == 50:
            # Close the shift through the UI only when it contains exactly this sale.
            field = wait_label("นับเงินสดจริงเพื่อปิดกะ", contains=True, scroll=True)
            ui.tap(field); ui.input_credential("50")
            ui.run(["shell","input","keyevent","4"])
            tap("ปิดกะและบันทึกยอดนับจริง", scroll=True)
            end = time.monotonic() + 45
            while time.monotonic() < end and shift().get("open"):
                time.sleep(2)
            report["test_shift_closed"] = not shift().get("open")
            save()
        return report
    except Exception as e:
        report["error_type"] = type(e).__name__
        if isinstance(e, RuntimeError) and str(e) in ("POS control unavailable", "POS test bill transition not confirmed", "Ambiguous POS test bill", "POS cash or GP verification failed", "POS payment readback failed", "Testing shift not confirmed"):
            report["error_reason"] = str(e)
        try: ui.shot("pos-ui-blocker")
        except Exception: pass
        save()
        raise
