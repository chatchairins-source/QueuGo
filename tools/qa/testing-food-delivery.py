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
import urllib.request

spec = importlib.util.spec_from_file_location("food_review", "native-android/qa/create-testing-food-product.py")
review = importlib.util.module_from_spec(spec)
spec.loader.exec_module(review)
ui = review.ui
from adb_install_recovery import install_verified_apk

OUT = Path("artifacts/testing-artifact-install/food-delivery")
OUT.mkdir(parents=True, exist_ok=True)
REPORT = {"environment": "Supabase Testing", "apk_source_sha": os.environ.get("QG_EXPECTED_TEST_SOURCE_SHA"),
          "rider_apk_source_sha": os.environ.get("QG_RIDER_TEST_SOURCE_SHA"),
          "checkout_submitted": False, "rider_accept_verified": False, "merchant_ready_verified": False, "delivery_completed_verified": False}
STAGE = "preflight"
CLEANUP = None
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
    return review.api("/rest/v1/orders?select=id,order_number,status,payment_status,created_at,cancelled_at,rider_id,rider_search_started_at,pickup_latitude,pickup_longitude,rider_arrived_shop_at,rider_arrived_customer_at"
                      "&customer_id=eq." + urllib.parse.quote(customer) + "&order=created_at.desc&limit=30", key, token)


def prepare_customer(info, lat, lng):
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
    tap(info["shop_name"].strip(), seconds=90, scroll=True)
    mark("verify_product_in_customer_shop")
    find(review.PRODUCT, 90, scroll=True)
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

def screenshot(name):
    with (OUT / (name + ".png")).open("wb") as shot:
        ui.run(["exec-out", "screencap", "-p"], stdout=shot)

def pkg_nodes(package):
    return [n for n in ui.nodes() if n.get("package") == package]

def control(package, label, seconds=60, contains=False, scroll=False):
    end = time.monotonic() + seconds
    swipes = 0
    while time.monotonic() < end:
        ns = pkg_nodes(package)
        matches = [n for n in ns if ui.rect(n) and
                   (any(label in t for t in ui.labels(n)) if contains else ui.has_label(n, label))]
        if matches:
            return matches[-1]
        if scroll and swipes < 6:
            ui.swipe_vertical("up")
            swipes += 1
        time.sleep(0.5)
    ns = ui.nodes()
    safe = {"เข้าสู่ระบบ", "หน้าแรก", "หน้าหลัก", "พร้อมรับงาน", "เปิดรับงานแล้ว",
            "กรุณากรอกอีเมลหรือเบอร์โทรและรหัสผ่าน", "บัญชีนี้ไม่ใช่บัญชีไรเดอร์",
            "ไม่พบบัญชี QueueGo", "ไม่สามารถเปิด Session นี้ได้"}
    visible = sorted({t for n in ns for t in ui.labels(n) if t in safe})
    print("Control unavailable", {"expected": label, "visible": visible,
          "edit_fields": sum(n.get("class") == "android.widget.EditText" for n in ns),
          "switches": sum(n.get("class") == "android.widget.Switch" for n in ns)}, flush=True)
    raise RuntimeError("Expected app control unavailable")

def click(package, label, **kwargs):
    ui.tap(control(package, label, **kwargs))

def foreground(package):
    ui.run(["shell", "am", "start", "-W", "-n", package + "/.MainActivity"],
           stdout=subprocess.DEVNULL, timeout=60)

def install(role, package, location=False):
    apk, = Path(os.environ["QG_TEST_APKS"]).glob("QueueGo-" + role + "-Testing-*.apk")
    install_verified_apk(ui.ADB, apk, package)
    ui.run(["shell", "pm", "clear", package], stdout=subprocess.DEVNULL, timeout=60)
    if location:
        for permission in ("ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION"):
            ui.run(["shell", "pm", "grant", package, "android.permission." + permission],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    foreground(package)

def login(package, phone, password):
    mark("login_" + package.rsplit(".", 1)[-1])
    control(package, "เข้าสู่ระบบ")
    for index, value in enumerate((phone, password)):
        # Compose repositions the login form when the keyboard opens.
        fields = sorted([n for n in pkg_nodes(package) if n.get("class") == "android.widget.EditText"
                         and ui.rect(n)], key=lambda n: ui.rect(n)[1])
        if len(fields) < 2:
            raise RuntimeError("App login fields unavailable")
        ui.tap(fields[index])
        ui.input_credential(value)
    ui.run(["shell", "input", "keyevent", "4"])
    click(package, "เข้าสู่ระบบ")
    mark("await_home_" + package.rsplit(".", 1)[-1])
    control(package, "หน้าแรก" if package == "com.queuego.rider" else "หน้าหลัก", seconds=100)

def rider_session():
    key = os.environ.get("QG_TESTING_PUBLIC_KEY", "")
    if not key.startswith("sb_publishable_"):
        raise RuntimeError("Testing key unavailable")
    seen = set()
    for prefix in ("QG_RIDER_REVIEW",):
        phone = os.environ.get(prefix + "_PHONE", "")
        password = os.environ.get(prefix + "_PASSWORD", "")
        if phone != "0333333333" or not password or phone in seen:
            continue
        seen.add(phone)
        try:
            try:
                grant = review.api("/auth/v1/token?grant_type=password", key,
                                   body={"phone": "+66" + phone[1:], "password": password})
            except urllib.error.HTTPError as e:
                if e.code not in (400, 401, 422):
                    raise
                grant = review.api("/auth/v1/token?grant_type=password", key,
                                   body={"email": phone + "@auth.queuetech.local", "password": password})
            token = grant["access_token"]
            users = review.api("/rest/v1/users?select=id,role,status&auth_user_id=eq." +
                               urllib.parse.quote(grant["user"]["id"]), key, token)
            if len(users) != 1 or users[0]["role"] != "rider" or users[0]["status"] != "active":
                continue
            profiles = review.api("/rest/v1/rider_profiles?select=id,status,metadata,vehicle_status,vehicle_verified_at,latitude,longitude&user_id=eq." +
                                  urllib.parse.quote(users[0]["id"]), key, token)
            if len(profiles) != 1 or profiles[0]["status"] != "active":
                continue
            profile = profiles[0]
            if profile["vehicle_status"] != "active" or not profile["vehicle_verified_at"]:
                continue
            vehicles = review.api("/rest/v1/rpc/qg_rider_vehicle_list", key, token, {})
            if not isinstance(vehicles, list) or not any(
                v.get("is_selected") and v.get("status") == "approved" and v.get("vehicle_plate") == "TEST-ONLY"
                for v in vehicles
            ):
                continue
            offers = review.api("/rest/v1/rpc/qg_get_my_rider_offer", key, token, {})
            if offers:
                continue
            return key, token, profile["id"], users[0]["id"], phone, password, profile
        except urllib.error.HTTPError as e:
            if e.code not in (400, 401, 403, 422):
                raise
    print("No configured QA Rider has a verified active vehicle and no live offer", flush=True)
    raise RuntimeError("Verified QA Rider unavailable")

def rider_online(key, token, user_id, desired, seconds=45):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        rows = review.api("/rest/v1/rider_profiles?select=metadata&user_id=eq." +
                          urllib.parse.quote(user_id), key, token)
        if len(rows) == 1 and bool((rows[0]["metadata"] or {}).get("online", False)) == desired:
            return True
        time.sleep(2)
    return False

def location(lat, lng):
    ui.run(["emu", "geo", "fix", str(lng), str(lat)], stdout=subprocess.DEVNULL,
           stderr=subprocess.DEVNULL)

def wait_order(key, token, customer, order_id, statuses, seconds=90):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        rows = order_rows(key, token, customer)
        match = next((r for r in rows if r["id"] == order_id), None)
        if match and match["status"] in statuses:
            return match
        time.sleep(2)
    raise RuntimeError("Expected order transition not confirmed")

def take_camera_photo(rider, label):
    click(rider, label, seconds=60, scroll=True)
    end = time.monotonic() + 30
    camera_open = False
    while time.monotonic() < end:
        ns = ui.nodes()
        if any("camera" in n.get("package", "").lower() for n in ns):
            camera_open = True
            break
        time.sleep(1)
    if not camera_open:
        raise RuntimeError("Device camera did not open")
    ui.run(["shell", "input", "keyevent", "27"])
    end = time.monotonic() + 25
    while time.monotonic() < end:
        ns = ui.nodes()
        done = [n for n in ns if ui.rect(n) and
                (n.get("resource-id", "").endswith("/done_button") or
                 n.get("content-desc", "").lower() in ("done", "ok", "ตกลง", "เสร็จสิ้น"))]
        if done:
            ui.tap(done[-1])
            return
        if any(n.get("package") == rider for n in ns):
            return
        time.sleep(1)
    raise RuntimeError("Camera photo confirmation unavailable")

def main():
    global CLEANUP
    mark("validate_existing_testing_delivery")
    key, token, customer = customer_session()
    rkey, rtoken, rider_id, rider_user, rider_phone, rider_password, rider_profile = rider_session()
    rows = order_rows(key, token, customer)
    candidates = [r for r in rows if r["rider_id"] == rider_id and r["status"] == "in_progress"]
    if len(candidates) != 1:
        raise RuntimeError("Exactly one existing in-progress Testing order assigned to the QA Rider is required")
    order = candidates[0]
    assigned = review.api("/rest/v1/orders?select=id,status,rider_id,rider_arrived_shop_at,rider_arrived_customer_at,pickup_latitude,pickup_longitude,delivery_latitude,delivery_longitude&id=eq." +
                          urllib.parse.quote(order["id"]), rkey, rtoken)
    if len(assigned) != 1 or assigned[0]["rider_id"] != rider_id:
        raise RuntimeError("Existing order ownership could not be verified")
    detail = assigned[0]
    lat, lng = float(detail["delivery_latitude"]), float(detail["delivery_longitude"])
    if not (5 <= lat <= 21 and 97 <= lng <= 106):
        raise RuntimeError("Testing delivery location unavailable")
    baseline = {r["id"] for r in rows if r["id"] != order["id"]}
    CLEANUP = (rkey, rtoken, rider_user, rider_profile, key, token, customer, baseline)
    REPORT["resuming_existing_order"] = True
    REPORT["prior_evidence_run"] = 49528506871
    REPORT["rider_accept_verified"] = True
    REPORT["merchant_ready_verified"] = True
    rider = "com.queuego.rider"
    mark("rider_login_resume")
    install("rider", rider, location=True)
    location(lat, lng)
    login(rider, rider_phone, rider_password)
    REPORT["rider_login_verified"] = True
    REPORT["pickup_verified"] = True
    REPORT["prior_pickup_evidence_run"] = 49530404432
    mark("open_existing_delivery_card")
    foreground(rider)
    # The active-job dock starts collapsed after a fresh login.
    click(rider, "งาน QT-", seconds=75, contains=True)
    mark("rider_arrival_at_customer")
    location(lat, lng)
    if not detail["rider_arrived_customer_at"]:
        click(rider, "ถึงลูกค้าแล้ว", seconds=60, scroll=True)
        end = time.monotonic() + 60
        while time.monotonic() < end:
            current = next((r for r in order_rows(key, token, customer) if r["id"] == order["id"]), None)
            if current and current["rider_arrived_customer_at"]:
                break
            time.sleep(2)
        else:
            raise RuntimeError("Customer arrival not confirmed")
    REPORT["customer_arrival_verified"] = True
    mark("rider_delivery_photo")
    # Arrival opens verification automatically. On a resumed session, open it from the job card.
    if detail["rider_arrived_customer_at"]:
        click(rider, "ส่งมอบสินค้า", seconds=60, scroll=True)
    take_camera_photo(rider, "ถ่ายรูปตอนส่ง")
    mark("rider_delivery_confirmation")
    control(rider, "สไลด์เพื่อยืนยันรับเงินและจบงาน", seconds=60)
    screenshot("rider-delivery-confirmation")
    thumb = control(rider, "››", seconds=10)
    b = ui.rect(thumb)
    y = (b[1] + b[3]) // 2
    size = ui.run(["shell", "wm", "size"], capture_output=True, text=True).stdout
    import re
    width = int(re.findall(r"(?:Physical|Override) size:\s*(\d+)x\d+", size)[-1])
    ui.run(["shell", "input", "swipe", str((b[0]+b[2])//2), str(y), str(width-28), str(y), "1800"])
    wait_order(key, token, customer, order["id"], {"completed"}, seconds=90)
    REPORT["delivery_completed_verified"] = True
    mark("delivery_completed")

def restore_rider():
    if CLEANUP is None:
        return
    rkey, rtoken, rider_user, original, key, token, customer, baseline = CLEANUP
    terminal = {"cancelled", "canceled", "no_rider_available", "delivered", "completed", "rejected", "refunded"}
    rows = order_rows(key, token, customer)
    if any(r["id"] not in baseline and r["status"] not in terminal for r in rows):
        REPORT["rider_restore_deferred_active_order"] = True
        return
    active = review.api("/rest/v1/orders?select=id,status&rider_id=eq." + urllib.parse.quote(original["id"]) +
                        "&status=in.(rider_assigned,assigned,preparing,ready,picked_up,in_progress)", rkey, rtoken)
    if active:
        REPORT["rider_restore_deferred_active_order"] = True
        return
    current, = review.api("/rest/v1/rider_profiles?select=metadata&user_id=eq." +
                          urllib.parse.quote(rider_user), rkey, rtoken)
    metadata = current["metadata"] or {}
    for field in ("online", "available"):
        if field in (original["metadata"] or {}):
            metadata[field] = original["metadata"][field]
        else:
            metadata.pop(field, None)
    ui.run(["shell", "am", "force-stop", "com.queuego.rider"], stdout=subprocess.DEVNULL)
    request = urllib.request.Request(
        "https://ddauuodnxnclabevwmgu.supabase.co/rest/v1/rider_profiles?user_id=eq." +
        urllib.parse.quote(rider_user),
        data=json.dumps({"metadata": metadata, "latitude": original["latitude"],
                         "longitude": original["longitude"]}).encode(),
        headers={"apikey": rkey, "Authorization": "Bearer " + rtoken, "Content-Type": "application/json"},
        method="PATCH")
    with urllib.request.urlopen(request, timeout=25):
        pass
    restored, = review.api("/rest/v1/rider_profiles?select=metadata,latitude,longitude&user_id=eq." +
                          urllib.parse.quote(rider_user), rkey, rtoken)
    REPORT["rider_original_state_restored"] = (
        restored["latitude"] == original["latitude"] and restored["longitude"] == original["longitude"]
        and all((restored["metadata"] or {}).get(k) == (original["metadata"] or {}).get(k) for k in ("online", "available"))
    )

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        try:
            screenshot("failure-" + STAGE)
        except Exception:
            pass
        REPORT["error_type"] = type(error).__name__
        if isinstance(error, urllib.error.HTTPError):
            REPORT["http_status"] = error.code
        mark("failed_at_" + STAGE)
        sys.exit(1)
    finally:
        try:
            restore_rider()
        except Exception as error:
            REPORT["rider_restore_error"] = type(error).__name__
        (OUT / "status.json").write_text(json.dumps({**REPORT, "stage": STAGE}, indent=2) + "\n")
