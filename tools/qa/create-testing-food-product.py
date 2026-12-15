"""Prepare one Testing product with the Merchant app's authenticated save endpoint, then verify on Android."""
import importlib.util
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid

path = Path("native-android/qa/create-testing-food-product.py")
spec = importlib.util.spec_from_file_location("food_review", path)
review = importlib.util.module_from_spec(spec)
spec.loader.exec_module(review)

def prepare_shop(key, token, shop):
    rows = review.api("/rest/v1/shop_profiles?select=address,public_open_time,public_close_time,metadata&id=eq."
                      + urllib.parse.quote(shop["id"]), key, token)
    if len(rows) != 1:
        raise RuntimeError("Testing shop profile unavailable")
    row = rows[0]
    changes = {}
    if not (row.get("address") or "").strip():
        changes["address"] = "QueueGo Testing"
    if not row.get("public_open_time") or not row.get("public_close_time"):
        metadata = dict(row.get("metadata") or {})
        metadata.setdefault("openTime", "00:00")
        metadata.setdefault("closeTime", "23:59")
        if not metadata.get("openTime"):
            metadata["openTime"] = "00:00"
        if not metadata.get("closeTime"):
            metadata["closeTime"] = "23:59"
        changes["metadata"] = metadata
    if changes:
        review.checkpoint("complete_testing_shop_profile")
        request = urllib.request.Request(review.BASE + "/rest/v1/shop_profiles?id=eq." + urllib.parse.quote(shop["id"]),
            data=json.dumps(changes).encode(), headers={"apikey": key, "Authorization": "Bearer " + token,
            "Content-Type": "application/json", "Prefer": "return=representation"}, method="PATCH")
        with urllib.request.urlopen(request, timeout=25) as response:
            if len(json.load(response)) != 1:
                raise RuntimeError("Testing shop profile not confirmed")

def enable_delivery(key, token, shop):
    if not shop["delivery_enabled"]:
        review.checkpoint("enable_testing_delivery")
        result = review.api("/rest/v1/rpc/pos_enable_delivery", key, token, {})
        if not result.get("delivery_enabled") or not result.get("is_open"):
            raise RuntimeError("Testing delivery not confirmed")

def prepare_product():
    review.checkpoint("authenticate_testing_merchant")
    key, token, shop = review.merchant_session()
    prepare_shop(key, token, shop)
    existing = review.products(key, token, shop)
    if len(existing) > 1:
        raise RuntimeError("Duplicate Testing products")
    if existing:
        review.report["product_reused"] = True
        enable_delivery(key, token, shop)
        return
    rate = review.api("/rest/v1/rpc/effective_gp_rate", key, token, {"p_shop_profile_id": shop["id"]})
    if isinstance(rate, list):
        rate = rate[0] if rate else None
    if isinstance(rate, dict):
        rate = rate.get("effective_gp_rate")
    rate = float(rate)
    if not 0 <= rate <= 100:
        raise RuntimeError("Invalid Testing GP")
    price, stock, category = 50.0, 20, "อื่นๆ"
    # Mirrors MerchantApi.saveProduct for a new item. The authenticated user
    # remains subject to the same RLS policies used by the app.
    body = {
        "id": str(uuid.uuid4()), "shop_id": shop["id"], "name": review.PRODUCT,
        "description": None, "price": price, "image": None, "category": category,
        "stock": stock, "variants": [], "available": True, "pos_available": True,
        "delivery_available": True, "delivery_restriction": "none", "pos_price": price,
        "delivery_price": round(price * (1 + rate / 100), 2), "inventory_stock_tracking": False,
        "metadata": {"stock": stock, "category": category, "variants": [], "delivery_restriction": "none"}
    }
    review.checkpoint("save_product_with_merchant_api")
    request = urllib.request.Request(review.BASE + "/rest/v1/products?select=*&on_conflict=id",
        data=json.dumps(body).encode(), headers={"apikey": key, "Authorization": "Bearer " + token,
        "Content-Type": "application/json", "Prefer": "resolution=merge-duplicates,return=representation"},
        method="POST")
    # Never replay an uncertain write. A later attempt first queries by name.
    with urllib.request.urlopen(request, timeout=25) as response:
        saved = json.load(response)
    if len(saved) != 1 or saved[0].get("id") != body["id"]:
        raise RuntimeError("Product save not confirmed")
    review.report["product_created"] = True
    review.checkpoint("product_saved")
    enable_delivery(key, token, shop)

if __name__ == "__main__":
    try:
        if "--verify-only" not in sys.argv:
            prepare_product()
        if "--prepare-only" in sys.argv:
            review.checkpoint("testing_product_and_delivery_prepared")
            sys.exit(0)
        previous = review.OUT / "status.json"
        if previous.exists():
            review.report.update({k:v for k,v in json.loads(previous.read_text()).items() if k not in ("stage",)})
        review.main()
        review.checkpoint("verify_product_on_merchant_screen")
        review.tap("สินค้า")
        review.find(review.PRODUCT, 60)
        review.report["merchant_product_visible"] = True
        review.checkpoint("merchant_product_ready")
    except Exception as error:
        review.report["error_type"] = type(error).__name__
        if isinstance(error, urllib.error.HTTPError):
            review.report["http_status"] = error.code
            try:
                code = json.load(error).get("code", "")
                if isinstance(code, str) and code.isalnum() and len(code) <= 16:
                    review.report["backend_code"] = code
            except Exception:
                pass
            print("Testing API HTTP status:", error.code, "code:", review.report.get("backend_code", "unknown"), flush=True)
        review.checkpoint("failed_at_" + review.stage)
        print("Food Testing failed at the recorded stage; no credentials recorded.", flush=True)
        sys.exit(1)
