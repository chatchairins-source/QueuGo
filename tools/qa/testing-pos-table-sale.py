"""Verify a table-bound POS sale in the dedicated Testing merchant app."""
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
    def query(table, args):
        return api("/rest/v1/"+table+"?"+urllib.parse.urlencode(args),token)
    def rpc(name):
        return api("/rest/v1/rpc/"+name,token,{})
    shop_row=query("shop_profiles",{"select":"id,public_category","id":"eq."+shop})
    if len(shop_row)!=1 or shop_row[0]["public_category"]!="food":
        raise RuntimeError("Temporary Testing food category not active")
    def tables():
        return query("pos_tables",{"select":"id,label,active","shop_id":"eq."+shop})
    def bills():
        return query("orders",{"select":"id,order_number,table_id,bill_status,payment_status,kitchen_status,total_amount,gp_rate,gp_amount,payment_method","shop_id":"eq."+shop,"sales_channel":"eq.POS","order":"created_at.desc","limit":"100"})
    if any(b["payment_status"]=="UNPAID" for b in bills()):
        raise RuntimeError("Unrelated unpaid Testing bill exists")
    name="QA69397669"
    existing=[t for t in tables() if t["label"]==name and t["active"]]
    if len(existing)!=1 or any(t["active"] and t["label"]!=name for t in tables()):
        raise RuntimeError("Expected the single previously created QA table")
    product=query("products",{"select":"id,name,available,pos_available,pos_price","shop_id":"eq."+shop,"name":"eq.QueueGo E2E Omelette"})
    if len(product)!=1 or not product[0]["available"] or not product[0]["pos_available"] or float(product[0]["pos_price"])!=50:
        raise RuntimeError("Dedicated POS test product unavailable")
    if any(b["table_id"]==existing[0]["id"] for b in bills()):
        raise RuntimeError("Previously created table already has a bill")
    sys.path.insert(0,str(Path("native-android/qa").resolve()))
    spec=importlib.util.spec_from_file_location("merchant_ui","native-android/qa/capture-merchant-authenticated-review.py")
    ui=importlib.util.module_from_spec(spec); spec.loader.exec_module(ui)
    ui.OUT=Path("artifacts/testing-artifact-install/pos-table-sale")
    ui.OUT.mkdir(parents=True,exist_ok=True)
    report={"environment":"Supabase Testing","run":os.environ["GITHUB_RUN_ID"],
            "source_sha":os.environ["QG_EXPECTED_TEST_SOURCE_SHA"],"passed":False,"steps":[]}
    def save():
        (ui.OUT/"result.json").write_text(json.dumps(report,indent=2)+"\n")
    def wait_for(fn,description,seconds=60):
        end=time.monotonic()+seconds
        while time.monotonic()<end:
            result=fn()
            if result: return result
            time.sleep(2)
        raise RuntimeError("Readback unavailable: "+description)
    def find(label,scroll=False,contains=False):
        for i in range(13 if scroll else 3):
            ns=ui.nodes()
            hits=[n for n in ns if n.get("package")==ui.PKG and ui.rect(n) and
                  any((label in t if contains else label==t) for t in ui.labels(n))]
            if hits:
                clicks=[n for n in hits if n.get("clickable")=="true"]
                return clicks[-1] if clicks else hits[-1]
            if scroll:
                ui.swipe_vertical("up" if i<7 else "down")
            else: time.sleep(1)
        raise RuntimeError("Control unavailable: "+label)
    def tap(label,scroll=False,contains=False):
        ui.tap(find(label,scroll,contains))
    def field(label,value):
        ui.tap(find(label,True))
        ui.input_credential(value.replace(" ","%s"))
        ui.run(["shell","input","keyevent","4"])
    def table():
        return next((t for t in tables() if t["label"]==name),None)
    def bill():
        t=table()
        if not t: return None
        matches=[b for b in bills() if b["table_id"]==t["id"]]
        if len(matches)>1: raise RuntimeError("Ambiguous run-specific table bill")
        return matches[0] if matches else None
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
            ui.tap(fields[label]); ui.input_credential(value)
        ui.run(["shell","input","keyevent","4"])
        ui.tap_label(ui.nodes(),"เข้าสู่ระบบ")
        if not ui.wait(ui.home_ready,90): raise RuntimeError("Merchant home unavailable")
        ui.tap_label(ui.scroll_to_label("หน้าร้าน POS"),"หน้าร้าน POS")
        find("QueueMarket หน้าร้าน")
        report["stage"]="resume_existing_table"; save()
        tap("โต๊ะ",True)
        find("จัดการโต๊ะ",True)
        report["steps"].append("Resumed previously created QA table")
        ui.shot("table-existing")
        tap(name,True)
        tap("เปิดโต๊ะ",True)
        report["stage"]="create_bill"; save()
        tap("QueueGo E2E Omelette",True,True)
        created=wait_for(bill,"table-bound bill")
        if created["table_id"]!=table()["id"] or float(created["gp_amount"])!=0:
            raise RuntimeError("Table or GP mismatch")
        report["steps"].append("Dine-in bill created with table and zero GP")
        tap("ดูบิล",True)
        tap("ส่งเข้าครัว",True)
        wait_for(lambda: bill() and bill()["kitchen_status"]!="NEW","send to kitchen")
        tap("ครัว",True)
        tap("เริ่มทำ",True)
        wait_for(lambda: bill() and bill()["kitchen_status"]=="COOKING","cook")
        tap("พร้อมเสิร์ฟ",True)
        wait_for(lambda: bill() and bill()["kitchen_status"] in ("READY","SERVED"),"ready")
        tap("คิดเงิน",True)
        shift=rpc("pos_current_shift")
        opened=False
        if not shift.get("open"):
            f=find("เงินสดต้นกะ (บาท)",True,True)
            ui.tap(f); ui.run(["shell","input","keyevent","123"]+["67"]*12)
            ui.input_credential("0"); ui.run(["shell","input","keyevent","4"])
            tap("เปิดกะรับเงิน",True)
            wait_for(lambda: rpc("pos_current_shift").get("open"),"open shift")
            opened=True
        elif float(shift.get("expected_cash",-1))!=0:
            raise RuntimeError("Existing shift has nonzero cash")
        current=bill()
        if not current or current["payment_status"]!="UNPAID":
            raise RuntimeError("Expected run-specific unpaid bill")
        import re
        m=re.fullmatch(r"(?:POS|QR)-([0-9A-F]{4,})",current["order_number"].strip().upper())
        if not m: raise RuntimeError("Unexpected bill number")
        code="QT-"+str(int(m.group(1)[-4:],16)%10000).zfill(4)
        tap(code,True,True)
        find("ยอดรับชำระ",True)
        ui.shot("table-bill-payment")
        tap("รับพอดี ฿",True,True)
        tap("ยืนยันรับเงินและปิดบิล",True)
        paid=wait_for(lambda: bill() if bill() and bill()["payment_status"]=="PAID" and bill()["bill_status"]=="CLOSED" else None,"paid closed bill")
        if paid["payment_method"]!="cash" or float(paid["gp_rate"])!=0 or float(paid["gp_amount"])!=0 or float(paid["total_amount"])!=50:
            raise RuntimeError("POS payment or GP mismatch")
        payments=query("payments",{"select":"amount,status,payment_method","order_id":"eq."+paid["id"]})
        if len(payments)!=1 or payments[0]["status"]!="paid" or payments[0]["payment_method"]!="cash" or float(payments[0]["amount"])!=50:
            raise RuntimeError("Payment readback mismatch")
        report["steps"].append("Cash payment closed once, GP zero, payment verified")
        ui.shot("table-paid")
        if opened:
            shift=rpc("pos_current_shift")
            if float(shift.get("expected_cash",-1))!=50:
                raise RuntimeError("Unexpected cash in test shift")
            f=find("นับเงินสดจริงเพื่อปิดกะ",True,True)
            ui.tap(f); ui.run(["shell","input","keyevent","123"]+["67"]*12)
            ui.input_credential("50"); ui.run(["shell","input","keyevent","4"])
            tap("ปิดกะและบันทึกยอดนับจริง",True)
            wait_for(lambda: not rpc("pos_current_shift").get("open"),"close shift")
            report["steps"].append("Test cash shift closed")
        # A table with order history must be disabled through the editor.
        tap("โต๊ะ",True); tap(name,True); tap("แก้ไข",True)
        tap("เปิดใช้งานโต๊ะ")
        tap("บันทึกโต๊ะ")
        wait_for(lambda: table() and not table()["active"],"disable test table")
        report["steps"].append("Run-specific table disabled")
        report.update(passed=True,stage="complete"); save()
    except Exception as exc:
        report["error_type"]=type(exc).__name__
        if isinstance(exc,RuntimeError): report["reason"]=str(exc)
        try: ui.shot("failure")
        except Exception: pass
        save()
        raise

if __name__=="__main__":
    main()
