"""Close only the QA shift and disable the paid QA table through merchant RPCs."""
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
    tables=query("pos_tables",{"select":"id,label,active","shop_id":"eq."+shop})
    if len(tables)!=1 or tables[0]["label"]!="QA69397669" or not tables[0]["active"]:
        raise RuntimeError("Expected the single active QA table")
    bills=query("orders",{"select":"id,table_id,pos_register_shift_id,bill_status,payment_status,payment_method,gp_rate,gp_amount,total_amount","shop_id":"eq."+shop,"sales_channel":"eq.POS","table_id":"eq."+tables[0]["id"]})
    if len(bills)!=1 or bills[0]["bill_status"]!="CLOSED" or bills[0]["payment_status"]!="PAID" or bills[0]["payment_method"]!="cash" or float(bills[0]["gp_rate"])!=0 or float(bills[0]["gp_amount"])!=0 or float(bills[0]["total_amount"])!=50:
        raise RuntimeError("Expected the single paid QA table bill")
    payments=query("payments",{"select":"amount,status,payment_method","order_id":"eq."+bills[0]["id"]})
    if len(payments)!=1 or payments[0]["status"]!="paid" or payments[0]["payment_method"]!="cash" or float(payments[0]["amount"])!=50:
        raise RuntimeError("Expected one matching QA cash payment")
    shift=rpc("pos_current_shift")
    if not shift.get("open") or shift.get("id")!=bills[0]["pos_register_shift_id"] or float(shift.get("expected_cash",-1))!=50 or float(shift.get("opening_float",-1))!=0:
        raise RuntimeError("Open shift does not match the QA sale")
    result=api("/rest/v1/rpc/pos_close_shift",token,{"p_counted_cash":50,"p_note":""})
    if result.get("open") is not False: raise RuntimeError("QA shift closure unconfirmed")
    api("/rest/v1/rpc/pos_save_table",token,{"p_id":tables[0]["id"],"p_label":tables[0]["label"],"p_active":False})
    fresh=query("pos_tables",{"select":"id,active","id":"eq."+tables[0]["id"],"shop_id":"eq."+shop})
    if len(fresh)!=1 or fresh[0]["active"]: raise RuntimeError("QA table disable unconfirmed")
    out=Path("artifacts/pos-table-cleanup"); out.mkdir(parents=True,exist_ok=True)
    (out/"result.json").write_text(json.dumps({"passed":True,"sale_run":"49770971140","table_run":"49769397669","shift_closed":True,"table_disabled":True,"cash_payment_count":1,"gp_amount":0},indent=2)+"\n")
    print("Verified QA sale and closed its shift and table through merchant RPCs.")
if __name__=="__main__":
    main()
