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
    @Test
    fun largeBatchUsesStableIndependentReceiptIdsAcrossRetries() {
        val parentRequestId = "7a5e9a8e-6f30-4c70-95d1-0c2b7f7b7d11"
        val orderIds = (1..41).map { "order-${it.toString().padStart(3, '0')}" }

        val firstAttempt = merchantShopDeliveryBatches(parentRequestId, orderIds + orderIds.first())
        val retry = merchantShopDeliveryBatches(parentRequestId, orderIds.reversed())

        assertEquals(3, firstAttempt.size)
        assertEquals(20, firstAttempt[0].orderIds.size)
        assertEquals(20, firstAttempt[1].orderIds.size)
        assertEquals(listOf("order-041"), firstAttempt[2].orderIds)
        assertEquals(orderIds.sorted(), firstAttempt.flatMap { it.orderIds })
        assertEquals(firstAttempt, retry)
        assertNotEquals(firstAttempt[0].requestId, firstAttempt[1].requestId)
    }
    @Test
    fun invalidOrderIdentifiersAreRejectedBeforeBatchCreation() {
        val requestId = "7a5e9a8e-6f30-4c70-95d1-0c2b7f7b7d11"

        assertEquals(true, runCatching {
            merchantShopDeliveryBatches(requestId, emptyList())
        }.isFailure)
        assertEquals(true, runCatching {
            merchantShopDeliveryBatches(requestId, listOf("order-a", ""))
        }.isFailure)
        assertEquals(true, runCatching {
            merchantShopDeliveryBatches(requestId, listOf("order-a", "   "))
        }.isFailure)
        assertEquals(true, runCatching {
            merchantShopDeliveryBatches(requestId, listOf(" order-a"))
        }.isFailure)
        assertEquals(true, runCatching {
            merchantShopDeliveryBatches(requestId, listOf("order-a "))
        }.isFailure)
    }

    @Test
    fun invalidParentRequestIdIsRejectedBeforeBatchCreation() {
        assertEquals(true, runCatching {
            merchantShopDeliveryBatches("not-a-uuid", listOf("order-a"))
        }.isFailure)
    }

}
