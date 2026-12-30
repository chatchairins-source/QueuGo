package com.queuego.merchant

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MerchantDeliveryTicketTest {
    private val order = MerchantOrder("order", "QT-0001", "preparing", 280.0, 30.0, 310.0,
        "__QT_ORDER_STATUS__=preparing\nไม่รับช้อนส้อม", "2026-12-28T03:00:00Z", null, null,
        customerName = "ลูกค้า", readyEstimateAt = "2026-12-28T03:43:00Z")
    private val items = listOf(MerchantOrderItem("ตำแตง", "ไม่ใส่ปลาร้า", 1, 100.0, null), MerchantOrderItem("ลู่เพี้ย", null, 1, 180.0, null))
    @Test fun payloadUsesSavedPricesNotesAndCustomerForBothPaperWidths() {
        for (width in listOf(58, 80)) {
            val p = JSONObject(merchantDeliveryPrintPayload(order, items, "ร้าน", width))
            assertEquals(280.0, p.getJSONObject("order").getDouble("subtotal"), 0.0)
            assertFalse(p.getJSONObject("order").has("total_amount"))
            assertEquals("ไม่ใส่ปลาร้า", p.getJSONArray("items").getJSONObject(0).getString("description"))
            assertEquals("ลูกค้า", p.getJSONObject("options").getString("customerName"))
            assertEquals(width, p.getJSONObject("options").getInt("width"))
        }
    }
    @Test fun nativeTicketTextUsesOnlySavedOrderAndItemSnapshots() {
        val lines = merchantDeliveryTicketLines(order, items, "ร้าน", 58)
        assertTrue(lines.contains("ออเดอร์: QT-0001"))
        assertTrue(lines.contains("ลูกค้า: ลูกค้า"))
        assertTrue(lines.contains("ยอดค่าสินค้า: ฿280.00"))
        assertTrue(lines.any { it.contains("ตำแตง") && it.contains("100.00") })
        assertTrue(lines.any { it.contains("ไม่ใส่ปลาร้า") })
        assertFalse(lines.any { it.contains("__QT_ORDER_STATUS__") })
        assertFalse(lines.any { it.contains("310.00") })
        assertTrue(merchantDeliveryTicketLines(order, items, "ร้าน", 80).isNotEmpty())
    }
    @Test fun invalidSnapshotDoesNotBecomeAZeroAmountReceipt() {
        assertThrows(IllegalArgumentException::class.java) { merchantDeliveryPrintPayload(order.copy(subtotal=Double.NaN), items, "ร้าน", 80) }
        assertThrows(IllegalArgumentException::class.java) { merchantDeliveryPrintPayload(order, emptyList(), "ร้าน", 80) }
        assertThrows(IllegalArgumentException::class.java) { merchantDeliveryPrintPayload(order, items, "ร้าน", 57) }
        assertThrows(IllegalArgumentException::class.java) { merchantDeliveryPrintPayload(order, listOf(items[0].copy(quantity=0)), "ร้าน", 80) }
    }
}
