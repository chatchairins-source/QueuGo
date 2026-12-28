package com.queuego.merchant

import org.json.JSONArray
import org.json.JSONObject

/** Only saved Merchant delivery snapshots; no payment or price recalculation. */
internal fun merchantDeliveryPrintPayload(
    order: MerchantOrder,
    items: List<MerchantOrderItem>,
    shopName: String,
    widthMm: Int
): String {
    require(widthMm in setOf(58, 80)) { "รองรับกระดาษ 58 หรือ 80 มม." }
    require(order.id.isNotBlank() && order.number.isNotBlank() && items.isNotEmpty()) { "กรุณาโหลดออเดอร์และรายการสินค้าก่อนพิมพ์" }
    require(order.subtotal.isFinite() && order.subtotal >= 0) { "ยอดค่าสินค้าไม่ถูกต้อง" }
    val lines = JSONArray()
    items.forEach { item ->
        require(item.quantity > 0 && item.totalPrice.isFinite() && item.totalPrice >= 0) { "รายการสินค้าไม่ถูกต้อง" }
        lines.put(JSONObject().put("item_name", item.name)
            .put("description", item.description ?: JSONObject.NULL)
            .put("quantity", item.quantity).put("total_price", item.totalPrice))
    }
    return JSONObject().put("order", JSONObject()
        .put("id", order.id).put("order_number", order.number)
        .put("order_type", "shopping").put("fulfillment_vertical", "food")
        .put("status", order.status).put("subtotal", order.subtotal)
        .put("note", order.note ?: JSONObject.NULL)
        .put("created_at", order.createdAt ?: JSONObject.NULL)
        .put("merchant_ready_estimate_at", order.readyEstimateAt ?: JSONObject.NULL))
        .put("items", lines).put("options", JSONObject()
            .put("width", widthMm).put("shopName", shopName.ifBlank { "ร้านค้า" })
            .put("customerName", order.customerName?.takeIf(String::isNotBlank) ?: "ลูกค้า"))
        .toString()
}
