package com.queuego.merchant

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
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

    @Test
    fun savedFingerprintRestoresExactBatchForProcessRecreation() {
        val fingerprint = merchantShopDeliveryRequestFingerprint(
            riderId = "rider-1",
            orderIds = listOf("order-c", "order-a", "order-b"),
            storeFundedFreeDelivery = true
        )

        assertEquals(
            MerchantShopDeliveryRequestPayload(
                riderId = "rider-1",
                orderIds = listOf("order-a", "order-b", "order-c"),
                storeFundedFreeDelivery = true
            ),
            merchantShopDeliveryRequestPayload(fingerprint)
        )
    }

    @Test
    fun malformedFingerprintCannotBecomeAReplayPayload() {
        assertNull(merchantShopDeliveryRequestPayload(null))
        assertNull(merchantShopDeliveryRequestPayload("rider-1||false"))
        assertNull(merchantShopDeliveryRequestPayload("rider-1|order-b,order-a|yes"))
        assertNull(merchantShopDeliveryRequestPayload("rider-1|order-b,order-a,false"))
    }
}
