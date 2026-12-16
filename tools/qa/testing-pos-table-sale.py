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
    name="QA69397669"
    ts=[t for t in tables() if t["label"]==name and t["active"]]
    if len(ts)!=1 or len(tables())!=1: raise RuntimeError("Expected the single QA table")
    bs=[x for x in bills() if x["table_id"]==ts[0]["id"]]
    if len(bs)!=1 or bs[0]["payment_status"]!="PAID" or bs[0]["bill_status"]!="CLOSED" or bs[0]["payment_method"]!="cash" or float(bs[0]["gp_rate"])!=0 or float(bs[0]["gp_amount"])!=0 or float(bs[0]["total_amount"])!=50:
        raise RuntimeError("Expected the previously paid QA table bill")
    payments=query("payments",{"select":"amount,status,payment_method","order_id":"eq."+bs[0]["id"]})
    if len(payments)!=1 or payments[0]["status"]!="paid" or payments[0]["payment_method"]!="cash" or float(payments[0]["amount"])!=50:
        raise RuntimeError("Payment verification failed")
    sys.path.insert(0,str(Path("native-android/qa").resolve()))
    spec=importlib.util.spec_from_file_location("merchant_ui","native-android/qa/capture-merchant-authenticated-review.py")
    ui=importlib.util.module_from_spec(spec); spec.loader.exec_module(ui)
    ui.OUT=Path("artifacts/testing-artifact-install/pos-table-sale")
    ui.OUT.mkdir(parents=True,exist_ok=True)
    report={"environment":"Supabase Testing","run":os.environ["GITHUB_RUN_ID"],
            "source_sha":os.environ["QG_EXPECTED_TEST_SOURCE_SHA"],"passed":False,
            "verified_sale_run":"49770971140","steps":["Existing table bill closed, cash paid once, GP zero"]}
    def save():
        (ui.OUT/"result.json").write_text(json.dumps(report,indent=2)+"\n")
    def visible(label):
        ns=ui.nodes()
        hits=[n for n in ns if n.get("package")==ui.PKG and ui.has_label(n,label)]
        return hits[-1] if hits else None
    def find(label):
        for i in range(14):
            hit=visible(label)
            if hit: return hit
            ui.swipe_vertical("up" if i<8 else "down")
        raise RuntimeError("Control unavailable: "+label)
    def tap(label):
        ui.tap(find(label))
    def tab(label):
        for i in range(9):
            hit=visible(label)
            if hit: ui.tap(hit); return
            ui.run(["shell","input","swipe"]+(
                ["950","360","140","360","500"] if i<5 else ["140","360","950","360","500"]))
        raise RuntimeError("Tab unavailable: "+label)
    try:
        root=Path(os.environ["QG_TEST_APKS"]); apk,=root.glob("QueueGo-merchant-Testing-*.apk")
        ui.run(["shell","wm","size","1080x2280"]); ui.run(["shell","wm","density","440"])
        ui.install_verified_apk(ui.ADB,apk,ui.PKG); ui.run(["shell","pm","clear",ui.PKG],timeout=60)
        ui.run(["shell","am","start","-W","-n",ui.PKG+"/.MainActivity"],timeout=60)
        ns=ui.wait(lambda xs:any("เข้าสู่ระบบ" in (n.get("text","")+n.get("content-desc","")) for n in xs))
        fields={n.get("content-desc","").strip():n for n in ns if ui.rect(n)}
        for label,value in (("เบอร์โทรศัพท์ / อีเมล",phone),("รหัสผ่าน",password)):
            ui.tap(fields[label]); ui.input_credential(value)
        ui.run(["shell","input","keyevent","4"]); ui.tap_label(ui.nodes(),"เข้าสู่ระบบ")
        if not ui.wait(ui.home_ready,90): raise RuntimeError("Merchant home unavailable")
        ui.tap_label(ui.scroll_to_label("หน้าร้าน POS"),"หน้าร้าน POS")
        find("QueueMarket หน้าร้าน")
        shift=rpc("pos_current_shift")
        if shift.get("open"):
            if float(shift.get("expected_cash",-1))!=50: raise RuntimeError("Unexpected shift balance")
            tab("คิดเงิน")
            f=find("นับเงินสดจริงเพื่อปิดกะ")
            ui.tap(f); ui.run(["shell","input","keyevent","123"]+["67"]*12)
            ui.input_credential("50"); ui.run(["shell","input","keyevent","4"])
            tap("ปิดกะและบันทึกยอดนับจริง")
            end=time.monotonic()+45
            while time.monotonic()<end and rpc("pos_current_shift").get("open"): time.sleep(2)
            if rpc("pos_current_shift").get("open"): raise RuntimeError("Shift close unconfirmed")
        report["steps"].append("Test cash shift closed"); save()
        tab("โต๊ะ"); find("จัดการโต๊ะ"); tap("แก้ไข"); find("เปิดใช้งานโต๊ะ")
        ns=ui.nodes()
        checks=[n for n in ns if n.get("package")==ui.PKG and ui.rect(n) and ("CheckBox" in n.get("class","") or n.get("checkable")=="true")]
        if len(checks)==1: ui.tap(checks[0])
        else:
            b=ui.rect(find("เปิดใช้งานโต๊ะ"))
            ui.run(["shell","input","tap",str(max(110,b[0]-40)),str((b[1]+b[3])//2)])
        tap("บันทึกโต๊ะ")
        end=time.monotonic()+45
        while time.monotonic()<end and any(t["label"]==name and t["active"] for t in tables()): time.sleep(2)
        if any(t["label"]==name and t["active"] for t in tables()): raise RuntimeError("Table disable unconfirmed")
        report["steps"].append("QA table disabled through app")
        report["passed"]=True; save(); ui.shot("table-cleanup")
    except Exception as exc:
        report["error_type"]=type(exc).__name__
        if isinstance(exc,RuntimeError): report["reason"]=str(exc)
        try: ui.shot("failure")
        except Exception: pass
        save(); raise
if __name__=="__main__":
    main()
