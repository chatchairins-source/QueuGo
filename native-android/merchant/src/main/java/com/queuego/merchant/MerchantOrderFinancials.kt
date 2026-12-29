package com.queuego.merchant

internal data class MerchantChannelTotals(val completedCount: Int, val grossSales: Double, val gp: Double?, val net: Double?)
internal data class MerchantChannelSummary(val day: String, val delivery: MerchantChannelTotals, val pos: MerchantChannelTotals)

internal fun merchantOrderSavedNet(order: MerchantOrder): Double? {
    val fee = order.savedGpAmount ?: return null
    if (!order.total.isFinite() || !order.deliveryFee.isFinite() || !fee.isFinite()) return null
    return order.total - order.deliveryFee - fee
}

internal fun merchantProductAvailabilityAcknowledged(raw: Any, id: String, available: Boolean): Boolean {
    val rows = raw as? org.json.JSONArray ?: return false
    if (rows.length() != 1) return false
    val row = rows.optJSONObject(0) ?: return false
    return row.optString("id") == id && row.opt("available") is Boolean && row.getBoolean("available") == available
}
