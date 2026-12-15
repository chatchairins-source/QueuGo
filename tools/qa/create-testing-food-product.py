"""Prepare one Testing product with the Merchant app's authenticated save endpoint, then verify on Android."""
import importlib.util
import json
import os
from pathlib import Path
import sys
import urllib.parse
import urllib.request
import uuid

path = Path("native-android/qa/create-testing-food-product.py")
spec = importlib.util.spec_from_file_location("food_review", path)
review = importlib.util.module_from_spec(spec)
spec.loader.exec_module(review)

def prepare_product():
    review.checkpoint("authenticate_testing_merchant")
    key, token, shop = review.merchant_session()
    existing = review.products(key, token, shop)
    if len(existing) > 1:
        raise RuntimeError("Duplicate Testing products")
    if existing:
        review.report["product_reused"] = True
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

if __name__ == "__main__":
    try:
        prepare_product()
        review.main()
    except Exception as error:
        review.report["error_type"] = type(error).__name__
        review.checkpoint("failed_at_" + review.stage)
        print("Food Testing failed at the recorded stage; no credentials recorded.", flush=True)
        sys.exit(1)
