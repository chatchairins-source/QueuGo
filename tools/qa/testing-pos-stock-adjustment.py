"""Focused Android stock adjustment verification on the dedicated Testing merchant."""
import importlib.util
import json
import os
import sys
from pathlib import Path
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://ddauuodnxnclabevwmgu.supabase.co"

def main():
    key = os.environ.get("QG_TESTING_PUBLIC_KEY", "")
    phone = os.environ.get("QG_MERCHANT_REVIEW_PHONE", "")
    password = os.environ.get("QG_MERCHANT_REVIEW_PASSWORD", "")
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
        except urllib.error.HTTPError as exc:
            raise RuntimeError("Testing API HTTP " + str(exc.code)) from None
    try:
        grant = api("/auth/v1/token?grant_type=password", body={"phone":"+66"+phone[1:],"password":password})
    except RuntimeError:
        grant = api("/auth/v1/token?grant_type=password", body={"email":phone+"@auth.queuetech.local","password":password})
    token = grant["access_token"]
    users = api("/rest/v1/users?select=id,role,status&auth_user_id=eq."+urllib.parse.quote(grant["user"]["id"]),token)
    if len(users)!=1 or users[0]["role"]!="shop" or users[0]["status"]!="active":
        raise RuntimeError("Dedicated active merchant unavailable")
    shops = api("/rest/v1/shop_profiles?select=id,status,onboarding_status&user_id=eq."+urllib.parse.quote(users[0]["id"])+"&archived_at=is.null",token)
    if len(shops)!=1 or shops[0]["status"]!="active" or shops[0]["onboarding_status"]!="approved":
        raise RuntimeError("Approved Testing shop unavailable")
    shop = urllib.parse.quote(shops[0]["id"])
    name = "QueueGo QA Stock " + os.environ["GITHUB_RUN_ID"]
    def products():
        return api("/rest/v1/products?select=id,name,stock,inventory_stock_tracking,available&shop_id=eq."+shop+"&name=eq."+urllib.parse.quote(name),token)
    if products():
        raise RuntimeError("Run-specific product already exists")
    sys.path.insert(0, str(Path("native-android/qa").resolve()))
    spec = importlib.util.spec_from_file_location("merchant_ui", "native-android/qa/capture-merchant-authenticated-review.py")
    ui = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ui)
    ui.OUT = Path("artifacts/testing-artifact-install/pos-stock-adjustment")
    ui.OUT.mkdir(parents=True,exist_ok=True)
    report = {"environment":"Supabase Testing","scope":"Android stock adjustment","passed":False,
              "source_sha":os.environ["QG_EXPECTED_TEST_SOURCE_SHA"],"run":os.environ["GITHUB_RUN_ID"],
              "steps":[]}
    def save():
        (ui.OUT/"result.json").write_text(json.dumps(report,indent=2)+"\n")
    def stage(s):
        report["stage"]=s
        save()
    def find(label, scroll=False):
        for i in range(9 if scroll else 1):
            ns=ui.nodes()
            hits=[n for n in ns if n.get("package")==ui.PKG and ui.has_label(n,label)]
            if hits:
                clicks=[n for n in hits if n.get("clickable")=="true"]
                return clicks[-1] if clicks else hits[-1]
            if scroll:
                ui.swipe_vertical("up")
        raise RuntimeError("Control unavailable: "+label)
    def tap(label,scroll=False):
        ui.tap(find(label,scroll))
    def field(label,value,scroll=False):
        ui.tap(find(label,scroll))
        ui.run(["shell","input","keyevent","123"])
        ui.run(["shell","input","keyevent"]+["67"]*40)
        ui.input_credential(value.replace(" ","%s"))
        ui.run(["shell","input","keyevent","4"])
    def switch_near(label):
        node=find(label,True); b=ui.rect(node)
        switches=[n for n in ui.nodes() if n.get("package")==ui.PKG and
                  n.get("class","").endswith("Switch") and ui.rect(n) and
                  abs((ui.rect(n)[1]+ui.rect(n)[3])//2-(b[1]+b[3])//2)<90]
        if len(switches)!=1:
            raise RuntimeError("Switch not uniquely identified: "+label)
        ui.tap(switches[0])
    def wait_product(stock):
        end=time.monotonic()+60
        while time.monotonic()<end:
            p=products()
            if len(p)==1 and p[0]["stock"]==stock and p[0]["inventory_stock_tracking"]:
                return p[0]
            time.sleep(2)
        raise RuntimeError("Stock readback did not match")
    try:
        root=Path(os.environ["QG_TEST_APKS"])
        apk,=root.glob("QueueGo-merchant-Testing-*.apk")
        ui.run(["shell","wm","size","1080x2280"])
        ui.run(["shell","wm","density","440"])
        ui.install_verified_apk(ui.ADB,apk,ui.PKG)
        ui.run(["shell","pm","clear",ui.PKG],timeout=60)
        ui.run(["shell","am","start","-W","-n",ui.PKG+"/.MainActivity"],timeout=60)
        ns=ui.wait(lambda xs:any("เข้าสู่ระบบ" in (n.get("text","")+n.get("content-desc","")) for n in xs))
        fields={n.get("content-desc","").strip():n for n in ns if ui.rect(n)}
        for label,value in (("เบอร์โทรศัพท์ / อีเมล",phone),("รหัสผ่าน",password)):
            if label not in fields: raise RuntimeError("Login field unavailable")
            ui.tap(fields[label]); ui.input_credential(value)
        ui.run(["shell","input","keyevent","4"])
        ui.tap_label(ui.nodes(),"เข้าสู่ระบบ")
        if not ui.wait(ui.home_ready,90): raise RuntimeError("Merchant home unavailable")
        stage("create_test_product")
        tap("สินค้า")
        if not ui.wait(lambda xs:ui.primary_tab_ready(xs,"สินค้า"),60): raise RuntimeError("Products unavailable")
        try:
            tap("เพิ่มสินค้าเอง")
        except RuntimeError:
            tap("เพิ่มสินค้า")
            if not ui.wait(lambda xs:any(ui.has_label(n,"เพิ่มสินค้าใหม่เข้าร้าน") or ui.has_label(n,"เพิ่มเมนูใหม่") for n in xs),45):
                raise RuntimeError("Catalog add-product action unavailable")
            try: tap("เพิ่มสินค้าใหม่เข้าร้าน")
            except RuntimeError: tap("เพิ่มเมนูใหม่")
        if not ui.wait(lambda xs:any("ชื่อสินค้า" in t for n in xs for t in ui.labels(n)),45):
            raise RuntimeError("Product editor unavailable")
        try:
            tap("เลือกหมวดหมู่สินค้า")
            tap("อื่นๆ")
        except RuntimeError:
            pass
        field("ชื่อสินค้า *",name)
        field("ราคาขายหน้าร้าน *","10",True)
        switch_near("ติดตามและกันสต็อกอัตโนมัติ")
        switch_near("สถานะการขาย")
        tap("เพิ่มเข้าร้าน / บันทึก",True)
        wait_product(0)
        report["steps"].append("Created isolated tracked product with sales disabled")
        stage("adjust_positive")
        # Closed-sale filter may hide the new item only if the list is filtered.
        tap(name,True)
        tap("ปรับสต็อก",True)
        field("เพิ่ม / ลดจำนวน","1")
        field("รายละเอียด / เอกสารอ้างอิง","QA stock verification")
        tap("บันทึกการปรับ")
        wait_product(1)
        report["steps"].append("UI +1 verified in Testing")
        stage("adjust_negative")
        ui.shot("after-increase")
        tap("ปรับสต็อก",True)
        field("เพิ่ม / ลดจำนวน","-1")
        field("รายละเอียด / เอกสารอ้างอิง","QA stock restore")
        tap("บันทึกการปรับ")
        wait_product(0)
        report["steps"].append("UI -1 verified in Testing")
        ui.shot("after-restore")
        stage("cleanup")
        # Remove only the run-specific product, using the normal merchant UI.
        current=products()
        if len(current)!=1 or current[0]["name"]!=name: raise RuntimeError("Cleanup identity mismatch")
        tap("ลบสินค้า",True)
        tap("ยืนยันลบสินค้า",True)
        end=time.monotonic()+60
        while time.monotonic()<end:
            p=products()
            if not p or (len(p)==1 and not p[0]["available"]): break
            time.sleep(2)
        else: raise RuntimeError("Test product cleanup not confirmed")
        report["steps"].append("Run-specific product removed or disabled")
        report["passed"]=True
        stage("complete")
    except Exception as exc:
        try: ui.shot("failure")
        except Exception: pass
        report["error_type"]=type(exc).__name__
        report["cleanup_required"]=bool(products())
        save()
        raise
    finally:
        save()

if __name__=="__main__":
    main()
