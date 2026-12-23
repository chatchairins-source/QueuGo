package com.queuego.merchant

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure contract tests for merchant-managed delivery boundaries.
 * Backend/RLS remains authoritative; these assertions protect the native
 * client from accidentally widening the selected shop scope or batch size.
 */
class MerchantShopDeliveryScopeTest {
    @Test
    fun selectedShopMustMatchServerResolvedCanonicalShop() {
        assertTrue(merchantShopDeliveryScopeMatches("shop-a", "shop-a"))
        assertFalse(merchantShopDeliveryScopeMatches("shop-a", "shop-b"))
        assertFalse(merchantShopDeliveryScopeMatches("shop-a", null))
        assertFalse(merchantShopDeliveryScopeMatches("", "shop-a"))
    }

    @Test
    fun nativeBatchChunkRemainsTwentyOrders() {
        assertEquals(20, MERCHANT_SHOP_DELIVERY_BATCH_LIMIT)
    }
}
