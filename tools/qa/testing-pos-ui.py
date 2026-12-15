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
    pending = [b for b in initial if b["payment_status"] == "UNPAID"]
    if len(pending) != 1 or not ("2026-12-15T12:40:00" <= pending[0]["created_at"] < "2026-12-15T12:42:00"):
        raise RuntimeError("Expected the single previously created Testing POS bill")
    target = pending[0]
    if float(target["total_amount"]) != 50 or float(target["gp_amount"]) != 0 or target["kitchen_status"] != "NEW":
        raise RuntimeError("Unexpected Testing POS bill")
    current_shift = shift()
    if not current_shift.get("open") or float(current_shift.get("opening_float", -1)) != 0 or float(current_shift.get("expected_cash", -1)) != 0 or not ("2026-12-15T12:46:00" <= current_shift.get("opened_at", "") < "2026-12-15T12:47:00"):
        raise RuntimeError("Expected the previously opened Testing cash shift")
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
                ui.run(["shell","input","swipe","220","1600","220","750","600"])
                attempts += 1
            time.sleep(1)
        raise RuntimeError("POS control unavailable: " + label)
    def tap(label, **kw):
        ui.tap(wait_label(label, **kw))
    def wait_bill(condition, seconds=60):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            found = [b for b in bills() if b["id"] == target["id"]]
            if len(found) > 1:
                raise RuntimeError("Ambiguous POS test bill")
            if len(found) == 1 and condition(found[0]):
                return found[0]
            time.sleep(2)
        raise RuntimeError("POS test bill transition not confirmed")
    try:
        report["stage"] = "resume_existing_bill"; report["bill_created"] = True
        report["prior_evidence_run"] = 49542858754; report["opened_test_shift"] = True; save()
        ui.tap_label(ui.scroll_to_label("หน้าร้าน POS"), "หน้าร้าน POS")
        wait_label("QueueMarket หน้าร้าน")
        tap("คิดเงิน")
        wait_label("คิดเงินและปิดบิล")
        bill = target
        ui.shot("cashier-existing-bill")
        if not shift().get("open"):
            report["stage"] = "open_test_shift"; save()
            field = wait_label("เงินสดต้นกะ (บาท)", contains=True, scroll=True)
            ui.tap(field); ui.run(["shell","input","keyevent","123"] + ["67"] * 12); ui.input_credential("0")
            ui.run(["shell","input","keyevent","4"])
            tap("เปิดกะรับเงิน", scroll=True)
            end = time.monotonic() + 45
            while time.monotonic() < end and not shift().get("open"):
                time.sleep(2)
            if not shift().get("open"):
                raise RuntimeError("Testing shift not confirmed")
            report["opened_test_shift"] = True; save()
        report["stage"] = "select_existing_bill"; save()
        raw = bill["order_number"].strip().upper()
        import re
        m = re.fullmatch(r"(?:POS|QR)-([0-9A-F]{4,})", raw)
        if not m:
            raise RuntimeError("Unexpected Testing bill display code")
        visible_code = "QT-" + str(int(m.group(1)[-4:], 16) % 10000).zfill(4)
        # The cashier list sits below the shift panel. Scroll to the end first.
        for _ in range(5):
            ui.run(["shell","input","swipe","900","1600","900","750","600"])
        time.sleep(2)
        ns = ui.nodes()
        matches = [n for n in ns if n.get("package") == ui.PKG and ui.rect(n)
                   and any(visible_code in label for label in ui.labels(n))
                   and 470 < (ui.rect(n)[1]+ui.rect(n)[3])//2 < 2080]
        if not matches:
            raise RuntimeError("Existing POS bill not visible")
        clickable = [n for n in matches if n.get("clickable") == "true"]
        node = clickable[-1] if clickable else matches[-1]
        box = ui.rect(node)
        y = (box[1]+box[3])//2
        ui.run(["shell","input","tap",str((box[0]+box[2])//2),str(y)])
        time.sleep(3)
        for _ in range(3):
            ui.run(["shell","input","swipe","900","1600","900","750","600"])
        wait_label("ยอดรับชำระ", scroll=True)
        ui.shot("selected-bill")
        report["stage"] = "cash_payment_once"; save()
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
            if any(ui.has_label(n, "ปิด") for n in ui.nodes() if n.get("package") == ui.PKG):
                tap("ปิด")
            for _ in range(5):
                ui.run(["shell","input","swipe","220","750","220","1600","600"])
            field = wait_label("นับเงินสดจริงเพื่อปิดกะ", contains=True, scroll=True)
            ui.tap(field); ui.run(["shell","input","keyevent","123"] + ["67"] * 12); ui.input_credential("50")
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
        if isinstance(e, RuntimeError) and (str(e).startswith("POS control unavailable:") or str(e) in ("POS control unavailable", "POS test bill transition not confirmed", "Ambiguous POS test bill", "POS cash or GP verification failed", "POS payment readback failed", "Testing shift not confirmed")):
            report["error_reason"] = str(e)
        try: ui.shot("pos-ui-blocker")
        except Exception: pass
        save()
        raise
