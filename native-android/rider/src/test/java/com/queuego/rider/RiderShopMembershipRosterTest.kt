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
    fun currentAcceptedEpochShowsOnlyItsOwnAssignments() {
        val membership = RiderShopMembership(
            shopId = "shop-one",
            shopName = "ร้านหนึ่ง",
            status = "accepted",
            acceptedAt = "2026-12-23T08:00:00Z"
        )
        val orders = listOf(
            order("current", "shop-one", "2026-12-23T08:01:00Z", "2026-12-23T08:00:00Z"),
            order("stale", "shop-one", "2026-12-23T08:02:00Z", "2026-12-22T08:00:00Z"),
            order("other-shop", "shop-two", "2026-12-23T08:03:00Z", "2026-12-23T08:00:00Z")
        )

        assertEquals(
            listOf("current"),
            riderShopDeliveryOrdersForMemberships(orders, listOf(membership)).map { it.orderId }
        )
    }

    @Test
    fun preRevocationAssignedWorkRemainsVisibleAfterRevocation() {
        val membership = RiderShopMembership(
            shopId = "shop-one",
            shopName = "ร้านหนึ่ง",
            status = "revoked",
            acceptedAt = "2026-12-20T08:00:00Z",
            lastRevokedAt = "2026-12-23T08:00:00Z"
        )
        val orders = listOf(
            order("before-revoke", "shop-one", "2026-12-23T07:59:00Z", "2026-12-20T08:00:00Z"),
            order("after-revoke", "shop-one", "2026-12-23T08:01:00Z", "2026-12-20T08:00:00Z")
        )

        assertEquals(
            listOf("before-revoke"),
            riderShopDeliveryOrdersForMemberships(orders, listOf(membership)).map { it.orderId }
        )
    }

    @Test
    fun revokedGapAssignmentsStayHiddenAfterReinvitation() {
        val membership = RiderShopMembership(
            shopId = "shop-one",
            shopName = "ร้านหนึ่ง",
            status = "accepted",
            acceptedAt = "2026-12-23T09:00:00Z",
            lastRevokedAt = "2026-12-23T08:00:00Z"
        )
        val orders = listOf(
            order("old-work", "shop-one", "2026-12-23T07:59:00Z", "2026-12-20T08:00:00Z"),
            order("revoked-gap", "shop-one", "2026-12-23T08:30:00Z", "2026-12-20T08:00:00Z"),
            order("new-work", "shop-one", "2026-12-23T09:01:00Z", "2026-12-23T09:00:00Z")
        )

        assertEquals(
            listOf("old-work", "new-work"),
            riderShopDeliveryOrdersForMemberships(orders, listOf(membership)).map { it.orderId }
        )
    }

    @Test
    fun noMembershipOrInvalidEpochTimestampsFailClosed() {
        val orders = listOf(
            order("no-membership", "shop-one", "2026-12-23T08:01:00Z", "2026-12-23T08:00:00Z"),
            order("invalid-epoch", "shop-two", "2026-12-23T08:01:00Z", "2026-12-23T08:00:00Z")
        )
        val memberships = listOf(
            RiderShopMembership("shop-two", "ร้านสอง", "accepted", "not-a-time")
        )

        assertEquals(
            emptyList<RiderShopDeliveryOrder>(),
            riderShopDeliveryOrdersForMemberships(orders, memberships)
        )
    }

    private fun order(
        id: String,
        shopId: String,
        assignedAt: String,
        epoch: String
    ) = RiderShopDeliveryOrder(
        orderId = id,
        shopId = shopId,
        orderNumber = id,
        shopName = "ร้านค้า",
        status = "rider_assigned",
        deliveryAddress = null,
        riderPayout = 35.0,
        assignedAt = assignedAt,
        membershipAcceptedAt = epoch
    )

}
