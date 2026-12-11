#!/usr/bin/env python3
"""Read-only acceptance checks for synthetic Pilot orders in QueueGo-Testing.

No fixture creation by direct SQL, no Production access, no CI, no customer data.
The operator creates orders via the actual Testing app and captures snapshots.
"""
import argparse
import json
import os
from pathlib import Path
import re
import stat
import sys
import uuid
from datetime import datetime
import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parents[2]
HOST = "db.ddauuodnxnclabevwmgu.supabase.co"
SCENARIOS = {"cash", "transfer_unpaid", "transfer_paid", "stock", "claim_wins", "timeout_wins"}
PREFLIGHT = """
SELECT to_regprocedure('qg_private.enroll_pilot_rider_search(uuid,text)') IS NOT NULL AS enroll,
       to_regprocedure('qg_private.run_pilot_rider_dispatch_tick()') IS NOT NULL AS tick,
       to_regprocedure('qg_private.cancel_pilot_rider_timeout_cash(integer)') IS NOT NULL AS cash,
       to_regprocedure('public.rider_claim_order(uuid)') IS NOT NULL AS claim,
       EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
       AND table_name='orders' AND column_name='pilot_rider_search_deadline_at') AS deadline
"""
INVENTORY_PREFLIGHT = """
WITH expected(relation,trigger_name,function_name,trigger_type,columns) AS (
 VALUES
 ('orders','grocery_cancel_stock','qg_grocery_cancel_stock',17,ARRAY['status']::text[]),
 ('order_items','grocery_item_stock','qg_grocery_item_stock',29,ARRAY['order_id','product_id','quantity']::text[]),
 ('orders','qg_pos_generic_cancel_stock','qg_pos_generic_cancel_stock',17,ARRAY['status']::text[]),
 ('order_items','qg_pos_generic_item_stock','qg_pos_generic_item_stock',29,ARRAY['order_id','product_id','quantity']::text[]),
 ('products','qg_inventory_tracking_guard','qg_inventory_tracking_guard',23,ARRAY['grocery_master_id','inventory_stock_tracking']::text[]),
 ('products','qg_pos_inventory_stock_guard','qg_pos_inventory_stock_guard',19,ARRAY['stock']::text[]),
 ('products','qg_pos_inventory_stock_audit','qg_pos_inventory_stock_audit',21,ARRAY['stock']::text[]),
 ('products','qg_pos_inventory_tracking_audit','qg_pos_inventory_tracking_audit',17,ARRAY['inventory_stock_tracking']::text[]),
 ('market_products','qg_market_inventory_owner_guard','qg_market_inventory_owner_guard',31,ARRAY['product_id','shop_id']::text[])
)
SELECT e.trigger_name AS name,
 coalesce(t.tgenabled IN ('O','A') AND t.tgtype=e.trigger_type
   AND t.tgqual IS NULL
   AND p.oid=to_regprocedure('public.'||e.function_name||'()')
   AND p.prosecdef
   AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
   AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')
   AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text)
        FROM pg_attribute a WHERE a.attrelid=t.tgrelid AND a.attnum=ANY(t.tgattr))
        =e.columns
   AND (SELECT count(*) FROM pg_trigger d WHERE d.tgrelid=t.tgrelid
        AND d.tgfoid=t.tgfoid AND NOT d.tgisinternal
        AND d.tgenabled IN ('O','A'))=1,false) AS ready
FROM expected e
LEFT JOIN pg_trigger t ON t.tgrelid=to_regclass('public.'||e.relation)
  AND t.tgname=e.trigger_name AND NOT t.tgisinternal
LEFT JOIN pg_proc p ON p.oid=t.tgfoid
ORDER BY e.trigger_name
"""
SNAPSHOT = """
SELECT o.status,o.rider_id IS NOT NULL AS assigned,o.payment_method,o.rider_search_started_at,
       o.pilot_rider_search_deadline_at,
       extract(epoch FROM (o.pilot_rider_search_deadline_at-o.rider_search_started_at)) AS deadline_seconds,
       extract(epoch FROM (clock_timestamp()-o.pilot_rider_search_deadline_at))::float8 AS since_deadline,
       (SELECT count(*) FROM public.qg_rider_order_offers f WHERE f.order_id=o.id) AS offers,
       (SELECT count(*) FROM public.qg_rider_order_offers f WHERE f.order_id=o.id AND f.expires_at>o.pilot_rider_search_deadline_at) AS offers_beyond_deadline,
       (SELECT count(*) FROM public.qg_rider_offer_history h WHERE h.order_id=o.id) AS offer_history,
       (SELECT count(*) FROM public.notifications n WHERE n.reference_id=o.id) AS alerts,
       (SELECT count(*) FROM public.audit_logs a WHERE a.entity_id=o.id AND a.action='no_rider_timeout') AS timeouts,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'method',p.payment_method,'status',p.status,'paid',p.paid_at IS NOT NULL,'paid_at',p.paid_at,'amount',p.amount::text) ORDER BY p.id),'[]')
          FROM public.payments p WHERE p.order_id=o.id) AS payments,
       (SELECT coalesce(jsonb_agg(d.status ORDER BY d.id),'[]') FROM public.deliveries d WHERE d.order_id=o.id) AS deliveries,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('owner',r.owner,'item',r.item_id,'product',r.product_id,
          'quantity',r.quantity,'released',r.released,'stock',p.stock) ORDER BY r.owner,r.item_id),'[]')
        FROM (
          SELECT 'grocery' AS owner,item_id,product_id,quantity,released
          FROM public.grocery_stock_reservations WHERE order_id=o.id
          UNION ALL
          SELECT 'generic' AS owner,item_id,product_id,quantity,released
          FROM public.pos_inventory_reservations WHERE order_id=o.id
        ) r LEFT JOIN public.products p ON p.id=r.product_id) AS stock
FROM public.orders o WHERE o.id=%s
"""
def require(ok, msg):
    if not ok:
        raise RuntimeError(msg)

def private_dir(path):
    require(not os.environ.get("CI") and not os.environ.get("GITHUB_ACTIONS"), "CI forbidden")
    p = Path(path).expanduser().resolve(strict=True)
    info = p.stat()
    require(p.is_dir() and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700, "Private mode 0700 required")
    require(not p.is_relative_to(ROOT) and not ROOT.is_relative_to(p), "Outside checkout only")
    return p

def connect():
    c = psycopg.connect("service=queuego_testing_readonly", sslmode="verify-full",
                         options="-c default_transaction_read_only=on", row_factory=dict_row)
    require(c.info.host == HOST, "Testing host mismatch")
    return c

def require_inventory_ready(rows):
    require(len(rows) == 9 and len({r["name"] for r in rows}) == 9,
            "Incomplete inventory trigger catalog")
    missing = sorted(r["name"] for r in rows if r["ready"] is not True)
    require(not missing, "Inventory trigger readiness failed: " + ", ".join(missing))

def require_pilot_cron(rows):
    require(len(rows) == 1, "Require exactly one active Pilot cron and no standalone dispatch cron")
    job = rows[0]
    require(job["same_database"] and job["username"] == "postgres",
            "Pilot cron must run as postgres in the Testing database")
    require(job["local_endpoint"] is True, "Pilot cron must target localhost on the Testing server port")
    require(job["schedule"] == "5 seconds", "Pilot cron must run every 5 seconds")
    require(re.fullmatch(r"select\s+qg_private\.run_pilot_rider_dispatch_tick\(\)\s*;?",
                         job["command"].strip(), re.IGNORECASE) is not None,
            "Pilot cron must execute the reviewed dispatch tick directly")


def preflight(c):
    with c.cursor() as cur:
        cur.execute(PREFLIGHT)
        caps = cur.fetchone()
        cur.execute(INVENTORY_PREFLIGHT)
        require_inventory_ready(cur.fetchall())
        require(all(caps.values()), "Missing Pilot deadline/terminalizer/tick/claim in Testing")
        cur.execute("SELECT to_regclass('cron.job') IS NOT NULL AS present")
        require(cur.fetchone()["present"], "Cron catalog missing")
        cur.execute("""SELECT command, schedule, username, database = current_database() AS same_database,
                              (nodename = 'localhost' AND nodeport = current_setting('port')::integer) AS local_endpoint
                       FROM cron.job WHERE active AND (
                           strpos(lower(command), 'run_pilot_rider_dispatch_tick') > 0
                           OR strpos(lower(command), 'qg_dispatch_rider_offers') > 0
                       )""")
        require_pilot_cron(cur.fetchall())
    return caps

def capture(c, orders):
    out = {}
    with c.cursor() as cur:
        for name, oid in sorted(orders.items()):
            cur.execute(SNAPSHOT, (uuid.UUID(oid),))
            row = cur.fetchone()
            require(row is not None, "Synthetic fixture missing")
            require(row["deadline_seconds"] == 600, "Not exact immutable 600-second Pilot deadline")
            row["deadline_seconds"] = int(row["deadline_seconds"])
            require(row["offers_beyond_deadline"] == 0, "Offer extends beyond deadline")
            # Private snapshot identity: reject substituted fixtures across phases.
            row["order_id"] = str(uuid.UUID(oid))
            out[name] = row
    return out

def write(path, payload):
    with path.open("x") as f:
        json.dump(payload, f, default=str, sort_keys=True, indent=2)

def read(path):
    require(path.is_file() and not path.is_symlink() and stat.S_IMODE(path.stat().st_mode) & 0o077 == 0, "Private file required")
    return json.loads(path.read_text())

def read_phases(root):
    phases = ("before", "after", "repeat")
    individual = [root / f"{phase}.{name}.json"
                  for phase in phases for name in sorted(SCENARIOS)]
    if any(path.exists() or path.is_symlink() for path in individual):
        require(not any((root / (phase + ".json")).exists() or
                        (root / (phase + ".json")).is_symlink() for phase in phases),
                "Do not mix batch and individual capture files")
        result = []
        for phase in phases:
            combined = {}
            for name in sorted(SCENARIOS):
                row = read(root / f"{phase}.{name}.json")
                require(set(row) == {name}, "Capture file scenario mismatch")
                combined.update(row)
            result.append(combined)
        return result
    return [read(root / (phase + ".json")) for phase in phases]

def verify(before, after, repeat):
    require(set(before) == set(after) == set(repeat) == SCENARIOS, "All six synthetic scenarios required")
    identities = {str(uuid.UUID(before[name]["order_id"])) for name in SCENARIOS}
    require(len(identities) == len(SCENARIOS), "Scenarios must use distinct orders")
    for name in SCENARIOS:
        a, b, c = before[name], after[name], repeat[name]
        require(uuid.UUID(a["order_id"]) == uuid.UUID(b["order_id"]) == uuid.UUID(c["order_id"]), "Fixture identity changed across phases")
        require(a["rider_search_started_at"] == b["rider_search_started_at"] == c["rider_search_started_at"], "Search start changed across phases")
        require(a["payment_method"] == b["payment_method"] == c["payment_method"], "Payment method changed across phases")
        if name == "cash":
            require(a["payment_method"] == "cash", "Cash scenario requires cash payment")
        if name in {"transfer_unpaid", "transfer_paid"}:
            require(a["payment_method"] in {"transfer", "bank_transfer"}, "Transfer scenario requires transfer payment")
        require(a["deadline_seconds"] == b["deadline_seconds"] == c["deadline_seconds"] == 600, "Deadline not 600 seconds")
        require(a["pilot_rider_search_deadline_at"] == b["pilot_rider_search_deadline_at"] == c["pilot_rider_search_deadline_at"], "Deadline changed")
        require(-1 <= a["since_deadline"] < 0 and 0 <= b["since_deadline"] <= 6 and c["since_deadline"] >= b["since_deadline"] + 10, "Capture at 599-600s, by 606s (next 5s tick plus 1s), and at least two ticks later")
        require(a["status"] == "searching_rider" and not a["assigned"], "Fixture was not searching before deadline")
        require(b["offers"] == c["offers"] == 0, "Offer survived after deadline")
        require(b["offer_history"] == c["offer_history"] and b["alerts"] == c["alerts"] and b["timeouts"] == c["timeouts"], "Cron resurrected offer or duplicated event")
        if name == "claim_wins":
            require(b["status"] == c["status"] == "rider_assigned" and b["assigned"] and c["assigned"] and b["timeouts"] == a["timeouts"], "Valid claim lost to timeout")
        else:
            require(b["status"] == c["status"] == "cancelled" and not b["assigned"] and not c["assigned"], "Timed-out order not terminal")
            require(b["timeouts"] == a["timeouts"] + 1, "Expected exactly one timeout audit")
            require(b["deliveries"] and all(s == "cancelled" for s in b["deliveries"]), "Delivery not atomically cancelled")
            require(b["deliveries"] == c["deliveries"] and b["payments"] == c["payments"], "Terminal delivery/payment state changed on repeat tick")
            # A terminal status alone is not evidence that the original ledger survived.
            def payment_identity(rows):
                ids = {p["id"] for p in rows}
                require(len(ids) == len(rows), "Duplicate payment identity")
                return {p["id"]: (p["method"], p["amount"], p["paid_at"]) for p in rows}
            require(a["payments"] and payment_identity(a["payments"]) == payment_identity(b["payments"]),
                    "Payment identity, amount, method or capture timestamp changed")
            expected_methods = {
                "cash": {"cash"},
                "transfer_unpaid": {"transfer", "bank_transfer"},
                "transfer_paid": {"transfer", "bank_transfer"},
            }
            methods = expected_methods.get(name)
            if methods:
                require(any(p["method"] in methods for p in a["payments"]),
                        "Expected payment channel missing from ledger")
            if name != "transfer_paid":
                require(a["payments"] and all(not p["paid"] for p in a["payments"]), "Unpaid fixture required")
                require(b["payments"] and all(p["status"] == "cancelled" and not p["paid"] for p in b["payments"]), "Unpaid payment not cancelled")
            else:
                require(any(p["paid"] and p["method"] in methods for p in a["payments"]),
                        "Paid transfer fixture required")
                # A captured transfer needs real refund/ledger verification, not status-only cancellation.
                # This intentionally cannot certify paid transfers until a reviewed refund adapter exists.
                require(any(p["paid"] and p["method"] in methods for p in b["payments"]),
                        "Paid transfer evidence erased")
            if name == "stock":
                require(a["stock"] and all(not r["released"] for r in a["stock"]), "Stock reservation fixture missing")
                require(b["stock"] and all(r["released"] for r in b["stock"]), "Stock not released")
                def reservation_identity(rows):
                    ids = {r["item"] for r in rows}
                    require(len(ids) == len(rows), "Duplicate reservation identity")
                    require(all(r.get("owner") in {"grocery", "generic"} for r in rows),
                            "Missing or invalid reservation owner")
                    require(all(type(r["quantity"]) is int and r["quantity"] > 0
                                and type(r["stock"]) is int and r["stock"] >= 0 for r in rows),
                            "Invalid reservation quantity or missing stock")
                    return {r["item"]: (r["owner"], r["product"], r["quantity"]) for r in rows}
                require(reservation_identity(a["stock"]) == reservation_identity(b["stock"]),
                        "Reservation identity, owner or quantity changed")
                old, new = {}, {}
                for r in a["stock"]:
                    product = str(r["product"])
                    if product not in old:
                        old[product] = [r["stock"], 0]
                    require(old[product][0] == r["stock"], "Inconsistent initial product stock")
                    old[product][1] += r["quantity"]
                for r in b["stock"]:
                    product = str(r["product"])
                    require(product not in new or new[product] == r["stock"], "Inconsistent final product stock")
                    new[product] = r["stock"]
                require(set(old) == set(new) and all(new[k] == s+q for k,(s,q) in old.items()), "Stock not returned exactly")
                require(b["stock"] == c["stock"], "Stock released more than once")
    # Keep acceptance fail-closed until the actual paid-transfer refund ledger and
    # competing claim RPC/cron transaction evidence are independently verified.
    return {"snapshot_checks": "PASS", "paid_transfer_refund_ledger": "NOT_VERIFIED",
            "actual_concurrent_claim_transaction": "NOT_VERIFIED",
            "pilot_acceptance": "BLOCKED"}

def main():
    os.umask(0o077)
    p = argparse.ArgumentParser()
    p.add_argument("--private-dir", required=True)
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("preflight")
    c = sub.add_parser("capture")
    c.add_argument("--phase", choices=("before","after","repeat"), required=True)
    c.add_argument("--scenario", choices=sorted(SCENARIOS), help="Capture one independently timed order")
    v = sub.add_parser("verify")
    args = p.parse_args()
    root = private_dir(args.private_dir)
    if args.command == "verify":
        result = verify(*read_phases(root))
        write(root/"acceptance.json", result)
        print("Snapshot checks passed; Pilot acceptance remains blocked pending refund and real race evidence.")
        sys.exit(2)
    with connect() as conn:
        preflight(conn)
        if args.command == "capture":
            orders = read(root/"synthetic-orders.json")
            require(set(orders) == SCENARIOS and len({uuid.UUID(oid) for oid in orders.values()}) == 6, "Six separate synthetic test orders required")
            if args.scenario:
                require(not any((root / (phase + ".json")).exists() for phase in ("before", "after", "repeat")),
                        "Do not mix batch and individual capture files")
                selected = {args.scenario: orders[args.scenario]}
                filename = f"{args.phase}.{args.scenario}.json"
            else:
                require(not any(root.glob("before.*.json")) and
                        not any(root.glob("after.*.json")) and
                        not any(root.glob("repeat.*.json")), "Do not mix capture modes")
                selected = orders
                filename = args.phase + ".json"
            write(root / filename, capture(conn, selected))
    print("Testing preflight/capture completed; results private.")

if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("Testing acceptance blocked or failed; inspect locally, never export order details.", file=sys.stderr)
        sys.exit(1)
