"""Create one reusable food item through the Merchant Testing APK."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

QA = Path("native-android/qa")
sys.path.insert(0, str(QA))
spec = importlib.util.spec_from_file_location("merchant_ui", QA / "capture-merchant-authenticated-review.py")
ui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)
from adb_install_recovery import install_verified_apk

PKG = "com.queuego.merchant"
BASE = "https://ddauuodnxnclabevwmgu.supabase.co"
PRODUCT = "QueueGo E2E Omelette"
OUT = Path("artifacts/testing-artifact-install/food-e2e")
OUT.mkdir(parents=True, exist_ok=True)
report = {"environment": "Supabase Testing", "apk_source_sha": os.environ.get("QG_EXPECTED_TEST_SOURCE_SHA"),
          "product_created": False, "product_verified": False}
stage = "preflight"

def checkpoint(name):
    global stage
    stage = name
    (OUT / "status.json").write_text(json.dumps({**report, "stage": name}, indent=2) + "\n")
    print("Food Testing stage:", name, flush=True)

def api(path, key, token=None, body=None):
    headers = {"apikey": key, "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    request = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body is not None else None,
                                     headers=headers)
    with urllib.request.urlopen(request, timeout=25) as response:
        return json.load(response)

def merchant_session():
    key = os.environ.get("QG_TESTING_PUBLIC_KEY", "")
    phone = os.environ.get("QG_MERCHANT_REVIEW_PHONE", "")
    password = os.environ.get("QG_MERCHANT_REVIEW_PASSWORD", "")
    if not key.startswith("sb_publishable_") or phone != "0222222222" or not password:
        raise RuntimeError("Testing credentials unavailable")
    try:
        grant = api("/auth/v1/token?grant_type=password", key, body={"phone": "+66" + phone[1:], "password": password})
    except urllib.error.HTTPError as error:
        if error.code not in (400, 401, 422):
            raise
        grant = api("/auth/v1/token?grant_type=password", key,
                    body={"email": phone + "@auth.queuetech.local", "password": password})
    token = grant["access_token"]
    auth_id = grant["user"]["id"]
    rows = api("/rest/v1/users?select=id,role,status&auth_user_id=eq." + urllib.parse.quote(auth_id), key, token)
    if len(rows) != 1 or rows[0]["role"] != "shop" or rows[0]["status"] in ("suspended", "deleted"):
        raise RuntimeError("Unexpected Testing merchant")
    shops = api("/rest/v1/shop_profiles?select=id,public_category,status,onboarding_status,delivery_enabled,latitude,longitude&user_id=eq."
                + urllib.parse.quote(rows[0]["id"]) + "&archived_at=is.null&order=created_at.desc&limit=1", key, token)
    if len(shops) != 1 or shops[0]["status"] != "active" or shops[0]["onboarding_status"] != "approved":
        raise RuntimeError("Approved Testing shop unavailable")
    return key, token, shops[0]

def products(key, token, shop):
    return api("/rest/v1/products?select=id,name,price,stock,available,delivery_available&shop_id=eq."
               + urllib.parse.quote(shop["id"]) + "&name=eq." + urllib.parse.quote(PRODUCT), key, token)

def current():
    return [n for n in ui.nodes() if n.get("package") == PKG]

def find(label, seconds=35):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        ns = current()
        matches = [n for n in ns if ui.has_label(n, label)]
        if matches:
            return matches[-1]
        time.sleep(1)
    raise RuntimeError("Expected merchant control unavailable")

def tap(label):
    ui.tap(find(label))

def fill(label, value, clear=False):
    field = find(label)
    ui.tap(field)
    if clear:
        ui.run(["shell", "input", "keyevent", "123", "67", "67", "67", "67", "67", "67"])
    ui.input_credential(value)

def scroll_find(label, direction="up"):
    for _ in range(9):
        ns = current()
        matches = [n for n in ns if ui.has_label(n, label)]
        if matches:
            return matches[-1]
        ui.swipe_vertical(direction)
        time.sleep(0.5)
    raise RuntimeError("Expected merchant form control unavailable")

def main():
    checkpoint("authenticate_testing_merchant")
    key, token, shop = merchant_session()
    matches = products(key, token, shop)
    if len(matches) > 1:
        raise RuntimeError("Duplicate test products require review")
    apk, = Path(os.environ["QG_TEST_APKS"]).glob("QueueGo-merchant-Testing-*.apk")
    checkpoint("install_existing_merchant_apk")
    install_verified_apk(ui.ADB, apk, PKG)
    ui.run(["shell", "pm", "clear", PKG], timeout=60, stdout=subprocess.DEVNULL)
    ui.run(["shell", "am", "start", "-W", "-n", PKG + "/.MainActivity"], timeout=60, stdout=subprocess.DEVNULL)
    checkpoint("merchant_login")
    find("เข้าสู่ระบบ")
    ns = current()
    fields = sorted([n for n in ns if n.get("class") == "android.widget.EditText" and ui.rect(n)],
                    key=lambda n: ui.rect(n)[1])
    if len(fields) < 2:
        raise RuntimeError("Merchant login fields unavailable")
    for field, value in zip(fields[:2], (os.environ["QG_MERCHANT_REVIEW_PHONE"], os.environ["QG_MERCHANT_REVIEW_PASSWORD"])):
        ui.tap(field)
        ui.input_credential(value)
    ui.run(["shell", "input", "keyevent", "4"])
    tap("เข้าสู่ระบบ")
    find("หน้าหลัก", 90)
    if not matches:
        checkpoint("create_product_in_merchant_app")
        tap("สินค้า")
        find("สินค้าในร้าน", 60) if not any(ui.has_label(n, "สินค้าและเมนู") for n in current()) else None
        try:
            tap("เพิ่มสินค้า")
        except RuntimeError:
            tap("เพิ่มสินค้าเอง")
        find("ชื่อสินค้า *")
        fill("ชื่อสินค้า *", PRODUCT)
        ui.run(["shell", "input", "keyevent", "4"])
        # The shopping category always includes the existing "อื่นๆ" option.
        ui.tap(scroll_find("เลือกหมวดหมู่สินค้า"))
        ui.tap(scroll_find("อื่นๆ"))
        ui.run(["shell", "input", "keyevent", "4"])
        ui.tap(scroll_find("ราคาขายหน้าร้าน *"))
        ui.input_credential("50")
        fill("จำนวนในสต็อก *", "20", clear=True)
        ui.run(["shell", "input", "keyevent", "4"])
        ui.tap(scroll_find("เพิ่มเข้าร้าน / บันทึก"))
        deadline = time.monotonic() + 75
        while time.monotonic() < deadline:
            matches = products(key, token, shop)
            if matches:
                break
            time.sleep(3)
        if len(matches) != 1:
            raise RuntimeError("Product save not verified")
        report["product_created"] = True
    else:
        report["product_reused"] = True
    checkpoint("verify_product_in_testing")
    item = matches[0]
    if not (item["available"] and item["delivery_available"] and item["price"] > 0 and item["stock"] > 0):
        raise RuntimeError("Product is not available for delivery")
    report["product_verified"] = True
    # Enable delivery using the existing Merchant UI when the testing shop is closed.
    if not shop["delivery_enabled"]:
        checkpoint("enable_testing_shop_delivery")
        tap("หน้าหลัก")
        find("ปิดร้านชั่วคราว", 60)
        ns = current()
        switches = [n for n in ns if n.get("class") == "android.widget.Switch" and ui.rect(n)]
        if len(switches) != 1 or switches[0].get("checked") != "false":
            raise RuntimeError("Shop availability switch is ambiguous")
        ui.tap(switches[0])
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            refreshed = api("/rest/v1/shop_profiles?select=delivery_enabled&id=eq." + urllib.parse.quote(shop["id"]), key, token)
            if refreshed:
                shop.update(refreshed[0])
            if shop["delivery_enabled"]:
                break
            time.sleep(3)
        if not shop["delivery_enabled"]:
            raise RuntimeError("Delivery enablement not verified")
    states = api("/rest/v1/shop_open_states?select=is_open,resume_at&shop_id=eq." + urllib.parse.quote(shop["id"]), key, token)
    if states and states[0].get("is_open") is False and not states[0].get("resume_at"):
        checkpoint("open_testing_shop")
        ui.run(["shell", "am", "force-stop", PKG], stdout=subprocess.DEVNULL)
        ui.run(["shell", "am", "start", "-W", "-n", PKG + "/.MainActivity"], timeout=60, stdout=subprocess.DEVNULL)
        find("ปิดร้านชั่วคราว", 90)
        switches = [n for n in current() if n.get("class") == "android.widget.Switch" and ui.rect(n)]
        if len(switches) != 1 or switches[0].get("checked") != "false":
            raise RuntimeError("Shop open switch is ambiguous")
        ui.tap(switches[0])
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            states = api("/rest/v1/shop_open_states?select=is_open,resume_at&shop_id=eq." + urllib.parse.quote(shop["id"]), key, token)
            if states and states[0].get("is_open") is True:
                break
            time.sleep(3)
        if not states or states[0].get("is_open") is not True:
            raise RuntimeError("Shop opening not verified")
    report["delivery_enabled"] = bool(shop["delivery_enabled"])
    checkpoint("merchant_product_ready")

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        report["error_type"] = type(error).__name__
        checkpoint("failed_at_" + stage)
        print("Food Testing failed at the recorded stage; no credentials recorded.", flush=True)
        sys.exit(1)
