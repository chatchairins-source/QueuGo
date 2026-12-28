package com.queuego.rider

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RiderShopMembershipRosterTest {
    @Test
    fun preservesAcceptedAndRevokedShopLabelsForAssignedOrders() {
        val roster = riderShopMembershipsFromRows(
            listOf(
                RiderShopMembershipRow("shop-accepted", "ร้านหนึ่ง", "accepted"),
                RiderShopMembershipRow("shop-revoked", "ร้านสอง", "revoked"),
                RiderShopMembershipRow("shop-pending", "ร้านสาม", "pending")
            )
        )

        assertEquals(
            listOf("shop-accepted", "shop-revoked", "shop-pending"),
            roster.map { it.shopId }
        )
        assertEquals("ร้านสอง", roster[1].shopName)
        assertEquals("revoked", roster[1].status)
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

    @Test
    fun onlyAcceptedOrRevokedMembershipsCanProjectAssignedOrders() {
        val memberships = riderShopMembershipsFromRows(
            listOf(
                RiderShopMembershipRow("shop-pending", "ร้านรอรับ", "pending"),
                RiderShopMembershipRow("shop-rejected", "ร้านปฏิเสธ", "rejected"),
                RiderShopMembershipRow("shop-accepted", "ร้านรับแล้ว", "accepted"),
                RiderShopMembershipRow("shop-revoked", "ร้านถอนสิทธิ์", "revoked")
            )
        )
        assertEquals(
            setOf("shop-accepted", "shop-revoked"),
            riderShopDeliveryMembershipShopIds(memberships)
        )
    }

    @Test
    fun scopesAssignedOrdersToOwnMembershipShopsAndFailsClosedWhenEmpty() {
        val orders = listOf(
            RiderShopDeliveryOrder("order-one", "shop-one", "QG-001", "ร้านหนึ่ง",
                "rider_assigned", null, 35.0, null),
            RiderShopDeliveryOrder("order-two", "shop-two", "QG-002", "ร้านสอง",
                "rider_assigned", null, 40.0, null),
            RiderShopDeliveryOrder("order-three", "shop-other", "QG-003", "ร้านอื่น",
                "rider_assigned", null, 45.0, null)
        )
        assertEquals(
            listOf("order-one", "order-two"),
            riderShopDeliveryOrdersForMembershipShops(orders, setOf("shop-one", "shop-two"))
                .map { it.orderId }
        )
        assertEquals(
            emptyList<RiderShopDeliveryOrder>(),
            riderShopDeliveryOrdersForMembershipShops(orders, emptySet())
        )
        assertEquals(
            listOf("order-one"),
            riderShopDeliveryOrdersForMembershipShops(orders, setOf("shop-one"))
                .map { it.orderId }
        )
    }
}
