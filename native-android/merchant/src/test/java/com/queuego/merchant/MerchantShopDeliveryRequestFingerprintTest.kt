package com.queuego.merchant

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class MerchantShopDeliveryRequestFingerprintTest {
    @Test
    fun selectionOrderAndDuplicateIdsDoNotChangeRetryIdentity() {
        val first = merchantShopDeliveryRequestFingerprint(
            riderId = "rider-1",
            orderIds = listOf("order-b", "order-a", "order-a"),
            storeFundedFreeDelivery = true
        )
        val retry = merchantShopDeliveryRequestFingerprint(
            riderId = "rider-1",
            orderIds = listOf("order-a", "order-b"),
            storeFundedFreeDelivery = true
        )

        assertEquals(first, retry)
    }

    @Test
    fun changingRiderOrdersOrFundingCreatesANewRetryIdentity() {
        val baseline = merchantShopDeliveryRequestFingerprint(
            riderId = "rider-1",
            orderIds = listOf("order-a", "order-b"),
            storeFundedFreeDelivery = true
        )

        assertNotEquals(
            baseline,
            merchantShopDeliveryRequestFingerprint("rider-2", listOf("order-a", "order-b"), true)
        )
        assertNotEquals(
            baseline,
            merchantShopDeliveryRequestFingerprint("rider-1", listOf("order-a", "order-c"), true)
        )
        assertNotEquals(
            baseline,
            merchantShopDeliveryRequestFingerprint("rider-1", listOf("order-a", "order-b"), false)
        )
    }
}
