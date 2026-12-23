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
    fun retainsRlsApprovedPreRevocationOrdersForOwnMembershipShopsOnly() {
        val orders = listOf(
            RiderShopDeliveryOrder(
                orderId = "order-one",
                shopId = "shop-accepted",
                orderNumber = "QG-001",
                shopName = "ร้านที่รับแล้ว",
                status = "rider_assigned",
                deliveryAddress = "ที่อยู่ลูกค้า",
                riderPayout = 35.0,
                assignedAt = null
            ),
            RiderShopDeliveryOrder(
                orderId = "order-two",
                shopId = "shop-revoked",
                orderNumber = "QG-002",
                shopName = "ร้านที่ถอนสิทธิ์",
                status = "rider_assigned",
                deliveryAddress = "ที่อยู่ลูกค้าอีกแห่ง",
                riderPayout = 40.0,
                assignedAt = null
            ),
            RiderShopDeliveryOrder(
                orderId = "order-three",
                shopId = "shop-pending",
                orderNumber = "QG-003",
                shopName = "ร้านที่ยังไม่ตอบรับ",
                status = "rider_assigned",
                deliveryAddress = "ที่อยู่ลูกค้ารายที่สาม",
                riderPayout = 45.0,
                assignedAt = null
            )
        )

        // RLS has already removed revoked-gap/stale-epoch assignments before this
        // projection. A pre-revocation assignment may still be returned for a revoked
        // membership and must not be hidden by an accepted-only UI filter.
        assertEquals(
            listOf("order-one", "order-two"),
            riderShopDeliveryOrdersForMembershipShops(
                orders,
                setOf("shop-accepted", "shop-revoked")
            ).map { it.orderId }
        )
        assertEquals(
            emptyList<RiderShopDeliveryOrder>(),
            riderShopDeliveryOrdersForMembershipShops(orders, emptySet())
        )
        assertEquals(
            listOf("order-one"),
            riderShopDeliveryOrdersForMembershipShops(orders, setOf("shop-accepted")).map { it.orderId }
        )
    }

}
