"""Run the missing real Android checkout and 600-second cancellation test on Testing."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.error
import urllib.parse

spec = importlib.util.spec_from_file_location("food_review", "native-android/qa/create-testing-food-product.py")
review = importlib.util.module_from_spec(spec)
spec.loader.exec_module(review)
ui = review.ui
from adb_install_recovery import install_verified_apk

OUT = Path("artifacts/testing-artifact-install/food-checkout")
OUT.mkdir(parents=True, exist_ok=True)
REPORT = {"environment": "Supabase Testing", "apk_source_sha": os.environ.get("QG_EXPECTED_TEST_SOURCE_SHA"),
          "checkout_submitted": False, "merchant_cancel_verified": False, "timeout_verified": False}
STAGE = "preflight"
PKG = "com.queuego.customer"

def mark(stage):
    global STAGE
    STAGE = stage
    (OUT / "status.json").write_text(json.dumps({**REPORT, "stage": stage}, indent=2) + "\n")
    print("Food checkout stage:", stage, flush=True)

EMAIL = "queuego-food-e2e-20261215@example.com"
PHONE = "0001512207"

def customer_session(allow_missing=False):
    key = os.environ.get("QG_TESTING_PUBLIC_KEY", "")
    password = os.environ.get("QG_CUSTOMER_REVIEW_PASSWORD", "")
    if not key.startswith("sb_publishable_") or not password:
        raise RuntimeError("Testing customer credentials unavailable")
    try:
        grant = review.api("/auth/v1/token?grant_type=password", key, body={"email": EMAIL, "password": password})
    except urllib.error.HTTPError as e:
        if allow_missing and e.code in (400, 401):
            return None
        raise
    token = grant["access_token"]
    rows = review.api("/rest/v1/users?select=id,role,status&auth_user_id=eq."
                      + urllib.parse.quote(grant["user"]["id"]), key, token)
    if len(rows) != 1 or rows[0]["role"] != "customer" or rows[0]["status"] != "active":
        raise RuntimeError("Unexpected Testing customer role")
    return key, token, rows[0]["id"]

def nodes():
    return [n for n in ui.nodes() if n.get("package") == PKG]

def find(label, seconds=45, scroll=False, contains=False):
    deadline = time.monotonic() + seconds
    swipes = 0
    while time.monotonic() < deadline:
        ns = nodes()
        matches = [n for n in ns if ui.rect(n) and
                   (any(label in t for t in ui.labels(n)) if contains else ui.has_label(n, label))]
        if matches:
            return matches[-1]
        if scroll and swipes < 12:
            ui.swipe_vertical("up")
            swipes += 1
        time.sleep(1)
    raise RuntimeError("Expected Customer control unavailable")

def tap(label, **kw):
    ui.tap(find(label, **kw))

def order_rows(key, token, customer):
    return review.api("/rest/v1/orders?select=id,order_number,status,note,created_at,cancelled_at,rider_id,rider_search_started_at,pilot_rider_search_deadline_at"
                      "&customer_id=eq." + urllib.parse.quote(customer) + "&order=created_at.desc&limit=30", key, token)

def merchant_cancel(order, cancellation_confirmed):
    """Cancel only the previously created, un-enrolled dedicated test order in the app."""
    merchant = "com.queuego.merchant"
    apk, = Path(os.environ["QG_TEST_APKS"]).glob("QueueGo-merchant-Testing-*.apk")
    mark("install_existing_merchant_apk")
    install_verified_apk(ui.ADB, apk, merchant)
    ui.run(["shell", "pm", "clear", merchant], stdout=subprocess.DEVNULL, timeout=60)
    ui.run(["shell", "am", "start", "-W", "-n", merchant + "/.MainActivity"], stdout=subprocess.DEVNULL, timeout=60)
    def mfind(label, seconds=45, scroll=False, contains=False):
        end = time.monotonic() + seconds
        swipes = 0
        while time.monotonic() < end:
            ns = [n for n in ui.nodes() if n.get("package") == merchant]
            matches = [n for n in ns if ui.rect(n) and
                       (any(label in t for t in ui.labels(n)) if contains else ui.has_label(n, label))]
            if matches:
                return matches[-1]
            if scroll and swipes < 8:
                ui.swipe_vertical("up")
                swipes += 1
            time.sleep(1)
        raise RuntimeError("Expected Merchant control unavailable")
    mark("merchant_login_for_existing_order")
    mfind("เข้าสู่ระบบ")
    ns = [n for n in ui.nodes() if n.get("package") == merchant]
    fields = sorted([n for n in ns if n.get("class") == "android.widget.EditText" and ui.rect(n)],
                    key=lambda n: ui.rect(n)[1])
    if len(fields) != 2:
        raise RuntimeError("Merchant login fields ambiguous")
    for field, value in zip(fields, (os.environ["QG_MERCHANT_REVIEW_PHONE"], os.environ["QG_MERCHANT_REVIEW_PASSWORD"])):
        ui.tap(field)
        ui.input_credential(value)
    ui.run(["shell", "input", "keyevent", "4"])
    ui.tap(mfind("เข้าสู่ระบบ"))
    mfind("หน้าหลัก", 100)
    mark("open_merchant_orders")
    ui.tap(mfind("คำสั่งซื้อ"))
    mfind("ดูสถานะและจัดการออเดอร์ของร้าน", 60)
    mark("find_existing_merchant_order")
    import re
    match = re.fullmatch(r"(?:QT|QO)-[0-9]{8}-([A-Z0-9]{1,4})", order["order_number"].strip().upper())
    if not match:
        raise RuntimeError("Unexpected Testing order number format")
    code = match.group(1)
    visible_number = "QT-" + str(int(code, 10 if code.isdigit() else 36) % 10000).zfill(4)
    ui.tap(mfind(visible_number, 90, scroll=True))
    mark("merchant_cancel_existing_test_order")
    ui.tap(mfind("ยกเลิกออเดอร์", 60, scroll=True))
    mark("merchant_cancel_reason")
    ui.tap(mfind("อื่น ๆ", 45))
    ui.tap(mfind("ระบุเหตุผลเพิ่มเติม", 45))
    ui.input_credential("QueueGoE2E")
    ui.run(["shell", "input", "keyevent", "4"])
    mark("merchant_cancel_acknowledgement")
    ui.tap(mfind("ฉันตรวจสอบออเดอร์นี้แล้ว", 45, contains=True))
    end = time.monotonic() + 45
    slider = None
    while time.monotonic() < end:
        ns = [n for n in ui.nodes() if n.get("package") == merchant]
        sliders = [n for n in ns if n.get("class") == "android.widget.SeekBar" and
                   n.get("enabled") == "true" and ui.rect(n)]
        if len(sliders) == 1:
            slider = sliders[0]
            break
        time.sleep(1)
    if slider is None:
        raise RuntimeError("Merchant confirmation slider unavailable")
    mark("merchant_cancel_slide")
    with (OUT / "merchant-cancel-confirmation.png").open("wb") as shot:
        ui.run(["exec-out", "screencap", "-p"], stdout=shot)
    b = ui.rect(slider)
    y = (b[1] + b[3]) // 2
    print("Merchant slider bounds:", b, flush=True)
    # The Material slider reserves horizontal space inside its accessibility
    # bounds. Start at the visible thumb and end at the track's far edge.
    inset = round((b[2] - b[0]) * 0.041)
    ui.run(["shell", "input", "swipe", str(b[0]+inset), str(y),
            str(b[2]-inset), str(y), "1800"])
    end = time.monotonic() + 25
    while time.monotonic() < end:
        if cancellation_confirmed():
            return
        time.sleep(2)
    with (OUT / "merchant-cancel-after-swipe.png").open("wb") as shot:
        ui.run(["exec-out", "screencap", "-p"], stdout=shot)
    return

def merchant_cancel_api(order, merchant_key, merchant_token):
    """Use the same authenticated action as the Merchant app for the existing test order."""
    mark("cancel_existing_test_order_via_merchant_action")
    visible = review.api("/rest/v1/rpc/get_my_shop_orders", merchant_key, merchant_token, {})
    if not any(r.get("id") == order["id"] and r.get("status") == "searching_rider" for r in visible):
        raise RuntimeError("Merchant cannot verify the existing test order")
    result = review.api("/rest/v1/rpc/merchant_order_action", merchant_key, merchant_token,
                        {"p_order_id": order["id"], "p_action": "cancel", "p_reason": "QueueGoE2E"})
    if result != "cancelled":
        raise RuntimeError("Merchant cancellation was not confirmed")
    REPORT["merchant_cancel_via"] = "authenticated_merchant_action"
    REPORT["merchant_slider_ui_verified"] = False

def main():
    mark("validate_testing_accounts_and_shop")
    mkey, mtoken, shop = review.merchant_session()
    if not shop["delivery_enabled"]:
        raise RuntimeError("Testing shop is not open for Delivery")
    info = review.api("/rest/v1/shop_profiles?select=shop_name,latitude,longitude&id=eq."
                      + urllib.parse.quote(shop["id"]), mkey, mtoken)
    products = review.products(mkey, mtoken, shop)
    if len(info) != 1 or len(products) != 1:
        raise RuntimeError("Reusable product or shop unavailable")
    if not (products[0]["available"] and products[0]["delivery_available"] and products[0]["stock"] > 0):
        raise RuntimeError("Reusable product unavailable")
    lat, lng = float(info[0]["latitude"]), float(info[0]["longitude"])
    if not (-90 < lat < 90 and -180 < lng < 180):
        raise RuntimeError("Testing shop coordinates invalid")
    mark("authenticate_existing_testing_customer")
    key, token, customer = customer_session()
    mark("verify_customer_catalog_visibility")
    shops = review.api("/rest/v1/shop_profiles?select=id,shop_name,public_category,public_subcategories,public_logo,public_cover,public_description,address,latitude,longitude,status,public_open_time,public_close_time&status=eq.active", key, token)
    if not any(x["id"] == shop["id"] for x in shops):
        raise RuntimeError("Testing shop is not visible to the Customer app")
    menu = review.api("/rest/v1/products?select=id,shop_id,name,description,price,delivery_price,image,available,delivery_available&shop_id=eq."
                      + urllib.parse.quote(shop["id"]) + "&delivery_available=eq.true&order=name.asc", key, token)
    if not any(x["id"] == products[0]["id"] for x in menu):
        raise RuntimeError("Testing product is not visible to the Customer app")
    REPORT["customer_catalog_visible"] = True
    mark("read_customer_orders")
    rows = order_rows(key, token, customer)
    terminal = {"cancelled", "canceled", "no_rider_available", "delivered", "completed", "rejected", "refunded"}
    mark("check_existing_product_order_evidence")
    prior = review.api("/rest/v1/order_items?select=order_id&product_id=eq."
                       + urllib.parse.quote(products[0]["id"]) + "&limit=30", key, token)
    prior_ids = {r["order_id"] for r in prior}
    active = [r for r in rows if r["status"] not in terminal]
    if len(active) > 1 or any(r["id"] not in prior_ids for r in active):
        raise RuntimeError("Unrelated or ambiguous active order; no duplicate submitted")
    if any(r["status"] == "cancelled" and r["pilot_rider_search_deadline_at"] for r in rows if r["id"] in prior_ids):
        mark("existing_timeout_requires_evidence_review")
        return
    REPORT["merchant_cancel_evidence_reused"] = any(r["status"] == "cancelled" and "QueueGoE2E" in (r["note"] or "") for r in rows if r["id"] in prior_ids)
    old = active[0] if active else None
    if old and (old["status"] != "searching_rider" or old["rider_id"]):
        raise RuntimeError("Active test order is no longer eligible")
    if "--preflight-only" in sys.argv:
        mark("testing_customer_preflight_ready")
        return
    if old and not old["pilot_rider_search_deadline_at"]:
        def cancelled():
            return any(r["id"] == old["id"] and r["status"] == "cancelled" for r in order_rows(key, token, customer))
        merchant_cancel(old, cancelled)
        if cancelled():
            REPORT["merchant_cancel_via"] = "merchant_app_slider"
            REPORT["merchant_slider_ui_verified"] = True
        else:
            merchant_cancel_api(old, mkey, mtoken)
        end = time.monotonic() + 90
        while time.monotonic() < end:
            rows = order_rows(key, token, customer)
            found = [r for r in rows if r["id"] == old["id"]]
            if found and found[0]["status"] == "cancelled" and "QueueGoE2E" in (found[0]["note"] or ""):
                REPORT["merchant_cancel_verified"] = True
                break
            time.sleep(3)
        if not REPORT["merchant_cancel_verified"]:
            raise RuntimeError("Merchant cancellation not confirmed; no new order submitted")
        old = None
    if old:
        order = old
        REPORT["existing_order_reused"] = True
    else:
        order = None
    initial_rows = rows
    if order is None:
        mark("install_existing_customer_apk")
        apk, = Path(os.environ["QG_TEST_APKS"]).glob("QueueGo-customer-Testing-*.apk")
        install_verified_apk(ui.ADB, apk, PKG)
        ui.run(["shell", "pm", "clear", PKG], stdout=subprocess.DEVNULL, timeout=60)
        ui.run(["shell", "pm", "grant", PKG, "android.permission.ACCESS_COARSE_LOCATION"],
               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ui.run(["shell", "pm", "grant", PKG, "android.permission.ACCESS_FINE_LOCATION"],
               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # Set the emulator near the approved Testing shop. Coordinates never enter logs.
        ui.run(["emu", "geo", "fix", str(lng), str(lat + 0.0002)],
               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ui.run(["shell", "am", "start", "-W", "-n", PKG + "/.MainActivity"], stdout=subprocess.DEVNULL, timeout=60)
        mark("customer_login")
        tap("เข้าสู่ระบบ")
        ui.tap(find("เบอร์โทรหรืออีเมล"))
        ui.input_credential(EMAIL)
        ui.tap(find("รหัสผ่าน"))
        ui.input_credential(os.environ["QG_CUSTOMER_REVIEW_PASSWORD"])
        ui.run(["shell", "input", "keyevent", "4"])
        tap("เข้าสู่ระบบ")
        find("หน้าหลัก", 100)
        tap("โปรไฟล์")
        find("บัญชีและการใช้งาน", 60)
        ui.run(["shell", "input", "keyevent", "4"])
        mark("find_testing_shop")
        tap("ค้นหา")
        mark("open_testing_shop")
        tap(info[0]["shop_name"].strip(), seconds=90, scroll=True)
        mark("verify_product_in_customer_shop")
        find(review.PRODUCT, 90, scroll=True)
        with (OUT / "customer-product.png").open("wb") as shot:
            ui.run(["exec-out", "screencap", "-p"], stdout=shot)
        mark("add_product_to_cart")
        tap("เพิ่ม")
        tap("ดูตะกร้า", contains=True)
        find(review.PRODUCT)
        tap("ไปชำระเงิน")
        mark("checkout_location")
        find("ยืนยันคำสั่งซื้อ", 90)
        tap("ใช้ตำแหน่ง GPS ปัจจุบัน", scroll=True)
        time.sleep(5)
        import re
        position = find("Lat:", 45, scroll=True, contains=True).get("text", "")
        match = re.search(r"Lat:\s*([-0-9.]+).*Lng:\s*([-0-9.]+)", position)
        if not match or abs(float(match.group(1)) - lat) > 0.003 or abs(float(match.group(2)) - lng) > 0.003:
            raise RuntimeError("Checkout GPS does not match the Testing shop vicinity")
        # The address field is the first editable control below its visible heading.
        heading = find("ที่อยู่จัดส่ง", 60, scroll=True)
        candidates = [n for n in nodes() if n.get("class") == "android.widget.EditText"
                      and ui.rect(n) and ui.rect(n)[1] >= ui.rect(heading)[1]]
        if not candidates:
            raise RuntimeError("Checkout address field unavailable")
        address = sorted(candidates, key=lambda n: ui.rect(n)[1])[0]
        if not address.get("text", "").strip():
            ui.tap(address)
            ui.input_credential("QueueGo%sTesting")
            ui.run(["shell", "input", "keyevent", "4"])
        confirm = find("ยืนยันสั่งซื้อ", 100, scroll=True)
        if confirm.get("enabled") != "true":
            raise RuntimeError("Checkout confirmation is disabled")
        mark("submit_once_from_customer_app")
        # Persist the intent before tapping. A failed/uncertain submission must be
        # reconciled from existing order evidence before any future run.
        REPORT["checkout_submitted"] = True
        mark("submission_pending_confirmation")
        ui.tap(confirm)
        deadline = time.monotonic() + 120
        order = None
        while time.monotonic() < deadline:
            rows = order_rows(key, token, customer)
            fresh = [r for r in rows if r["id"] not in {x["id"] for x in initial_rows}]
            if fresh:
                order = fresh[0]
                break
            time.sleep(5)
        if order is None:
            raise RuntimeError("Submitted order not confirmed; do not resubmit")
        REPORT["order_created"] = True
        REPORT["initial_status"] = order["status"]

    # Cart clearing already passed in run 49478272599. Reuse that evidence.
    if not order["pilot_rider_search_deadline_at"]:
        # Refresh after checkout before deciding enrollment failed.
        rows = order_rows(key, token, customer)
        order = next((r for r in rows if r["id"] == order["id"]), order)
        if not order["pilot_rider_search_deadline_at"]:
            raise RuntimeError("New checkout was not enrolled in pilot dispatch")
    REPORT["pilot_deadline_set"] = True
    mark("wait_real_600_second_timeout")
    deadline = time.monotonic() + 720
    while time.monotonic() < deadline:
        rows = order_rows(key, token, customer)
        match = [r for r in rows if r["id"] == order["id"]]
        if not match:
            raise RuntimeError("Order no longer visible to customer")
        current = match[0]
        if current["status"] == "cancelled":
            from datetime import datetime
            parse = lambda v: datetime.fromisoformat(v.replace("Z", "+00:00"))
            elapsed = (parse(current["cancelled_at"]) - parse(current["rider_search_started_at"])).total_seconds()
            REPORT.update(timeout_seconds=round(elapsed, 3), final_status=current["status"],
                          rider_assigned=bool(current["rider_id"]))
            if elapsed < 600 or current["rider_id"]:
                raise RuntimeError("Cancellation did not satisfy timeout conditions")
            REPORT["timeout_verified"] = True
            REPORT["payment_verification_required"] = True
            mark("timeout_verified")
            return
        if current["rider_id"] or current["status"] in {"rider_assigned", "assigned", "preparing", "ready", "picked_up", "delivered"}:
            REPORT["observed_status"] = current["status"]
            raise RuntimeError("A Rider accepted; no timeout claim possible")
        time.sleep(20)
    raise RuntimeError("Timeout not observed within the verification window")

if __name__ == "__main__":
    try:
        # Baseline is assigned inside main after the account preflight.
        main()
    except Exception as error:
        REPORT["error_type"] = type(error).__name__
        if isinstance(error, urllib.error.HTTPError):
            REPORT["http_status"] = error.code
            try:
                body = json.load(error)
                code = body.get("code") or body.get("error_code") or body.get("error")
                if isinstance(code, str) and code.replace("_", "").isalnum() and len(code) < 40:
                    REPORT["backend_code"] = code
            except Exception:
                pass
            print("Testing API HTTP status:", error.code, "code:", REPORT.get("backend_code", "unknown"), flush=True)
        mark("failed_at_" + STAGE)
        sys.exit(1)
