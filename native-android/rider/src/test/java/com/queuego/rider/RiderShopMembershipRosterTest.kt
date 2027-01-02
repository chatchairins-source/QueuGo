package com.queuego.rider

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RiderShopMembershipRosterTest {
    @Test
    fun merchantDeliveryOrdersKeepRlsVisibleRevokedAssignmentsAndRejectPendingOrUnknownShops() {
        val roster = riderShopMembershipsFromRows(
            listOf(
                RiderShopMembershipRow("shop-accepted", "ร้านหนึ่ง", "accepted"),
                RiderShopMembershipRow("shop-revoked", "ร้านสอง", "revoked"),
                RiderShopMembershipRow("shop-pending", "ร้านสาม", "pending"),
                RiderShopMembershipRow("shop-rejected", "ร้านสี่", "rejected")
            )
        )
        val orders = listOf(
            RiderShopDeliveryOrder("order-1", "shop-accepted", "QG-1", "ร้านหนึ่ง", "assigned", null, 10.0, null),
            RiderShopDeliveryOrder("order-2", "shop-revoked", "QG-2", "ร้านสอง", "assigned", null, 10.0, null),
            RiderShopDeliveryOrder("order-3", "shop-pending", "QG-3", "ร้านสาม", "assigned", null, 10.0, null),
            RiderShopDeliveryOrder("order-4", "shop-other", "QG-4", "ร้านอื่น", "assigned", null, 10.0, null),
            RiderShopDeliveryOrder("order-5", "", "QG-5", "ไม่ทราบร้าน", "assigned", null, 10.0, null)
        )

        assertEquals(
            listOf("order-1", "order-2"),
            riderShopDeliveryVisibleOrders(
                orders,
                roster.filter { it.status == "accepted" || it.status == "revoked" }
                    .map { it.shopId }.toSet()
            ).map { it.orderId }
        )
        assertEquals(emptyList<RiderShopDeliveryOrder>(), riderShopDeliveryVisibleOrders(orders, emptySet()))
    }

    @Test
    fun rejectsMalformedIdsAndUnknownMembershipStates() {
        val roster = riderShopMembershipsFromRows(
            listOf(
                RiderShopMembershipRow(null, "ร้านไม่มีรหัส", "accepted"),
                RiderShopMembershipRow("null", "ร้านไม่มีรหัส", "accepted"),
                RiderShopMembershipRow("shop-unknown", "ร้านไม่ทราบสถานะ", "suspended"),
                RiderShopMembershipRow("shop-blank", "ร้านสถานะว่าง", " ")
            )
        )

        assertEquals(emptyList<RiderShopMembership>(), roster)
    }

    @Test
    fun usesSafeShopNameFallbackAndKeepsFirstUniqueMembership() {
        val roster = riderShopMembershipsFromRows(
            listOf(
                RiderShopMembershipRow("shop-one", null, "accepted"),
                RiderShopMembershipRow("shop-one", "ชื่อซ้ำ", "revoked"),
                RiderShopMembershipRow("shop-two", "null", "rejected")
            )
        )

        assertEquals(2, roster.size)
        assertEquals("ร้านค้า", roster[0].shopName)
        assertEquals("accepted", roster[0].status)
        assertEquals("ร้านค้า", roster[1].shopName)
        assertNull(roster.getOrNull(2))
    }
}
