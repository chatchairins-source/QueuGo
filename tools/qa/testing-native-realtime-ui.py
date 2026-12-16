"""Observe real authenticated Realtime events during one Testing APK checkout."""
import importlib.util, json, os, threading, time, urllib.parse
from pathlib import Path
import websocket

def load(name, path):
    spec=importlib.util.spec_from_file_location(name,path)
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

delivery=load("delivery","tools/qa/testing-food-delivery.py")
checkout=load("checkout","tools/qa/testing-food-checkout.py")
review=delivery.review
ui=delivery.ui
out=Path("artifacts/testing-artifact-install/realtime-ui")
out.mkdir(parents=True,exist_ok=True)
report={"environment":"Supabase Testing","apk_source_sha":os.environ.get("QG_EXPECTED_TEST_SOURCE_SHA"),
        "observed":{},"device_sound_verified":False}
stop=threading.Event()
sockets=[]
threads=[]
lock=threading.Lock()

def save():
    with lock:
        clean=dict(report)
        clean["observed"]={role:({"stream_ready":data.get("stream_ready",False),
            "disconnected":data.get("disconnected",False),"event_count":len(data["events"])}
            if "events" in data else data) for role,data in report["observed"].items()}
        (out/"result.json").write_text(json.dumps(clean,indent=2)+chr(10))

def subscribe(role,token,uid,pairs,key):
    expected=[{"event":"*","schema":"public","table":t,"filter":c+"=eq."+str(v)} for t,c,v in pairs]
    url="wss://ddauuodnxnclabevwmgu.supabase.co/realtime/v1/websocket?"+urllib.parse.urlencode({"apikey":key,"vsn":"1.0.0"})
    ws=websocket.create_connection(url,timeout=15)
    topic="realtime:queuego-native"
    ws.send(json.dumps({"topic":topic,"event":"phx_join","ref":"1","join_ref":"1",
      "payload":{"access_token":token,"config":{"broadcast":{"ack":False,"self":False},
      "presence":{"enabled":False},"private":False,"postgres_changes":expected}}}))
    while True:
        msg=json.loads(ws.recv())
        if msg.get("topic")==topic and msg.get("event")=="phx_reply" and msg.get("ref")=="1": break
    payload=msg.get("payload",{})
    accepted=payload.get("response",{}).get("postgres_changes",[])
    actual={(x.get("table"),x.get("schema"),x.get("filter")) for x in accepted if "id" in x}
    wanted={(x["table"],x["schema"],x["filter"]) for x in expected}
    if payload.get("status")!="ok" or actual!=wanted or len(accepted)!=len(expected):
        ws.close()
        raise RuntimeError(role+" join rejected")
    ws.settimeout(15)
    while True:
        system=json.loads(ws.recv())
        if system.get("event")=="system" and system.get("payload",{}).get("extension")=="postgres_changes":
            if system["payload"].get("status")!="ok":
                ws.close()
                raise RuntimeError(role+" stream unavailable")
            break
    sockets.append(ws)
    report["observed"][role]={"join":True,"stream_ready":True,"events":[]}
    ws.settimeout(1)
    def listen():
        heartbeat=time.monotonic()+15
        while not stop.is_set():
            try:
                if time.monotonic()>=heartbeat:
                    ws.send(json.dumps({"topic":"phoenix","event":"heartbeat","payload":{},"ref":"heartbeat"}))
                    heartbeat=time.monotonic()+20
                msg=json.loads(ws.recv())
                if msg.get("event")!="postgres_changes": continue
                data=msg.get("payload",{}).get("data",{})
                record=data.get("record") or {}
                table=data.get("table")
                with lock:
                    report["observed"][role]["events"].append({
                       "table":table,"type":data.get("type"),
                       "order_id":record.get("id") if table=="orders" and record.get("status")=="cancelled" else None,
                       "reference_id":record.get("reference_id") if table=="notifications" else None})
            except websocket.WebSocketTimeoutException:
                continue
            except Exception:
                with lock: report["observed"][role]["disconnected"]=True
                return
    thread=threading.Thread(target=listen,daemon=True)
    thread.start()
    threads.append(thread)

def main():
    key,token,customer=delivery.customer_session()
    mk,mt,shop=review.merchant_session()
    if not shop["delivery_enabled"]: raise RuntimeError("Testing delivery unavailable")
    info=review.api("/rest/v1/shop_profiles?select=shop_name,latitude,longitude&id=eq."+urllib.parse.quote(shop["id"]),key,mt)
    products=review.products(mk,mt,shop)
    if len(info)!=1 or len(products)!=1 or not products[0]["available"] or not products[0]["delivery_available"] or products[0]["stock"]<1:
        raise RuntimeError("Dedicated Testing product unavailable")
    rows=delivery.order_rows(key,token,customer)
    terminal={"cancelled","canceled","no_rider_available","delivered","completed","rejected","refunded"}
    if any(r["status"] not in terminal for r in rows): raise RuntimeError("Active order exists")
    baseline={r["id"] for r in rows}
    order=None
    try:
        merchant_auth=review.api("/auth/v1/user",mk,mt)
        users=review.api("/rest/v1/users?select=id&auth_user_id=eq."+urllib.parse.quote(merchant_auth["id"]),mk,mt)
        if len(users)!=1: raise RuntimeError("Merchant unavailable")
        merchant=users[0]["id"]
        subscribe("customer",token,customer,[("notifications","user_id",customer),("orders","customer_id",customer),
          ("market_orders","customer_id",customer),("laundry_orders","customer_id",customer)],key)
        subscribe("merchant",mt,merchant,[("notifications","user_id",merchant),("orders","shop_id",shop["id"])],mk)
        rk,rt,rid,ruid,_,_,_=delivery.rider_session()
        subscribe("rider",rt,ruid,[("notifications","user_id",ruid),("orders","rider_id",rid)],rk)
        delivery.prepare_customer(info[0],float(info[0]["latitude"]),float(info[0]["longitude"]))
        confirm=delivery.find("ยืนยันสั่งซื้อ",100,scroll=True)
        if confirm.get("enabled")!="true": raise RuntimeError("Checkout disabled")
        report["submitted"]=True
        save()
        ui.tap(confirm)
        end=time.monotonic()+110
        while time.monotonic()<end:
            fresh=[r for r in delivery.order_rows(key,token,customer) if r["id"] not in baseline]
            if len(fresh)>1: raise RuntimeError("Ambiguous checkout")
            if fresh: order=fresh[0]; break
            time.sleep(3)
        if not order: raise RuntimeError("Checkout not confirmed; do not resubmit")
        report["created"]=True
        detail=review.api("/rest/v1/orders?select=pilot_rider_search_deadline_at&id=eq."+urllib.parse.quote(order["id"]),key,token)
        if len(detail)!=1 or not detail[0]["pilot_rider_search_deadline_at"]:
            raise RuntimeError("Testing order not enrolled in timeout")
        end=time.monotonic()+680
        while time.monotonic()<end:
            current=next((r for r in delivery.order_rows(key,token,customer) if r["id"]==order["id"]),None)
            if current and current["status"]=="cancelled": break
            if current and current["rider_id"]: raise RuntimeError("Rider accepted; timeout scenario no longer applies")
            time.sleep(10)
        else: raise RuntimeError("Cancellation not observed")
        time.sleep(15)
        customer_events=report["observed"]["customer"]["events"]
        report["cancelled_in_database"]=True
        report["customer_order_update"]=any(e.get("order_id")==order["id"] for e in customer_events)
        report["customer_notification_insert"]=any(e.get("reference_id")==order["id"] for e in customer_events)
        report["observed"]={role:{"stream_ready":data.get("stream_ready",False),
          "disconnected":data.get("disconnected",False),"event_count":len(data["events"])}
          for role,data in report["observed"].items()}
        save()
        if not report["customer_order_update"] or not report["customer_notification_insert"]:
            raise RuntimeError("Customer change delivery incomplete")
    finally:
        stop.set()
        for ws in sockets:
            try: ws.close()
            except Exception: pass
        for thread in threads: thread.join(timeout=2)
        save()
    print("Focused Realtime checkout observation complete",flush=True)

try:
    main()
except Exception as exc:
    report["error_type"]=type(exc).__name__
    save()
    raise SystemExit("Focused Realtime UI test failed") from None
