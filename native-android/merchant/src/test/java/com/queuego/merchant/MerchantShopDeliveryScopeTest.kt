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
}
