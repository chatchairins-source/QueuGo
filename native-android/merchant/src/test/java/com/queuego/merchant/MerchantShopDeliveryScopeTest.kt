package com.queuego.merchant

import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class MerchantShopDeliveryScopeTest {
    @Test fun canonicalShopMustBePresentAndMatchExactly() {
        assertTrue(merchantShopDeliveryScopeMatches("shop-a", "shop-a"))
        assertFalse(merchantShopDeliveryScopeMatches("shop-a", "shop-b"))
        assertFalse(merchantShopDeliveryScopeMatches("shop-a", null))
        assertFalse(merchantShopDeliveryScopeMatches("shop-a", ""))
        assertFalse(merchantShopDeliveryScopeMatches("", "shop-a"))
        assertFalse(merchantShopDeliveryScopeMatches("  ", "  "))
    }

    @Test fun twentyOrderChunksAreDeterministicAndNeverExceedLimit() {
        val requestId = UUID.fromString("2b8f7e31-2a8c-4c41-9e25-3a5f0f4d6c10").toString()
        val ids = (1..41).map { "order-%02d".format(it) }
        val first = merchantShopDeliveryBatches(requestId, ids)
        val replay = merchantShopDeliveryBatches(requestId, ids)
        assertEquals(listOf(20, 20, 1), first.map { it.orderIds.size })
        assertEquals(first, replay)
        assertEquals(ids.sorted(), first.flatMap { it.orderIds })
        assertEquals(first.map { it.requestId }.distinct().size, first.size)
    }

    @Test fun invalidScopeAndBatchInputsFailClosed() {
        assertFalse(merchantShopDeliveryScopeMatches("shop-a", null))
        val requestId = UUID.fromString("2b8f7e31-2a8c-4c41-9e25-3a5f0f4d6c10").toString()
        assertThrows(IllegalArgumentException::class.java) {
            merchantShopDeliveryBatches(requestId, listOf("order-a", " order-b"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            merchantShopDeliveryBatches(requestId, emptyList())
        }
    }

    @Test fun persistedFingerprintRestoresExactRetryPayload() {
        val fingerprint = merchantShopDeliveryRequestFingerprint(
            "rider-17", listOf("order-b", "order-a"), true
        )
        val restored = merchantShopDeliveryRequestPayload(fingerprint)
        assertNotNull(restored)
        assertEquals("rider-17", restored!!.riderId)
        assertEquals(listOf("order-a", "order-b"), restored.orderIds)
        assertTrue(restored.storeFundedFreeDelivery)
        assertNull(merchantShopDeliveryRequestPayload("rider-17|order-a|maybe"))
        assertNull(merchantShopDeliveryRequestPayload(null))
    }

    @Test fun pendingRetryStorageIsIsolatedByUserAndShop() {
        val ownerA = merchantShopDeliveryPendingStorageKey("user-a", "shop-a")
        val ownerB = merchantShopDeliveryPendingStorageKey("user-b", "shop-a")
        val shopB = merchantShopDeliveryPendingStorageKey("user-a", "shop-b")
        assertNotEquals(ownerA, ownerB)
        assertNotEquals(ownerA, shopB)
        assertEquals(ownerA, merchantShopDeliveryPendingStorageKey("user-a", "shop-a"))
        assertFalse(merchantShopDeliveryPendingAssociatedData("user-a", "shop-a").contentEquals(
            merchantShopDeliveryPendingAssociatedData("user-b", "shop-a")
        ))
        assertFalse(merchantShopDeliveryPendingAssociatedData("user-a", "shop-a").contentEquals(
            merchantShopDeliveryPendingAssociatedData("user-a", "shop-b")
        ))
    }
}
