package com.queuego.merchant

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MerchantShopDeliveryRequestFingerprintTest {
    @Test
    fun normalizesThaiLocalCountryCodeAndThaiDigitPhoneInputs() {
        assertEquals("0812345678", normalizeShopRiderInvitePhone("081-234-5678"))
        assertEquals("0812345678", normalizeShopRiderInvitePhone("+66 81 234 5678"))
        assertEquals("0612345678", normalizeShopRiderInvitePhone("+66 6 1234 5678"))
        assertEquals("0812345678", normalizeShopRiderInvitePhone("๐๘๑-๒๓๔-๕๖๗๘"))
        assertEquals("021234567", normalizeShopRiderInvitePhone("02-123-4567"))
    }

    @Test
    fun normalizesInternationalLandlineAndMobileCountryCodePrefixes() {
        assertEquals("021234567", normalizeShopRiderInvitePhone("+66 2 123 4567"))
        assertEquals("021234567", normalizeShopRiderInvitePhone("0066 2 123 4567"))
        assertEquals("021234567", normalizeShopRiderInvitePhone("+66 02 123 4567"))
        assertEquals("021234567", normalizeShopRiderInvitePhone("0066 02 123 4567"))
        assertEquals("0812345678", normalizeShopRiderInvitePhone("0066 81 234 5678"))
        assertEquals("0612345678", normalizeShopRiderInvitePhone("0066 6 1234 5678"))
        assertEquals("021234567", normalizeShopRiderInvitePhone("+๖๖ ๒ ๑๒๓ ๔๕๖๗"))
    }

    @Test
    fun normalizesRegionalThaiLandlineAndMobilePrefixes() {
        assertEquals("031234567", normalizeShopRiderInvitePhone("+66 3 123 4567"))
        assertEquals("041234567", normalizeShopRiderInvitePhone("0066 4 123 4567"))
        assertEquals("051234567", normalizeShopRiderInvitePhone("+66 5 123 4567"))
        assertEquals("071234567", normalizeShopRiderInvitePhone("0066 7 123 4567"))
        assertEquals("0912345678", normalizeShopRiderInvitePhone("+66 9 1234 5678"))
    }

    @Test
    fun rejectsMissingOrOutOfRangeRiderPhoneDigits() {
        assertTrue(runCatching { normalizeShopRiderInvitePhone("") }.isFailure)
        assertTrue(runCatching { normalizeShopRiderInvitePhone("081-234") }.isFailure)
        assertTrue(runCatching { normalizeShopRiderInvitePhone("081234567890") }.isFailure)
        assertTrue(runCatching { normalizeShopRiderInvitePhone("+66 2 123 456") }.isFailure)
        assertTrue(runCatching { normalizeShopRiderInvitePhone("0066 81 234 567") }.isFailure)
        assertTrue(runCatching { normalizeShopRiderInvitePhone("+66 1 123 4567") }.isFailure)
        assertTrue(runCatching { normalizeShopRiderInvitePhone("0212345678") }.isFailure)
        assertTrue(runCatching { normalizeShopRiderInvitePhone("0812345678+") }.isFailure)
        assertTrue(runCatching { normalizeShopRiderInvitePhone("+66+81 234 5678") }.isFailure)
    }

    @Test
    fun inviteButtonAcceptsThaiDigitCountryCodeUsingTheSameNormalizer() {
        assertTrue(isValidShopRiderInvitePhoneInput("081-234-5678"))
        assertTrue(isValidShopRiderInvitePhoneInput("๐๘๑-๒๓๔-๕๖๗๘"))
        assertTrue(isValidShopRiderInvitePhoneInput("+66 81 234 5678"))
        assertTrue(isValidShopRiderInvitePhoneInput("+๖๖ ๘๑ ๒๓๔ ๕๖๗๘"))
        assertTrue(isValidShopRiderInvitePhoneInput("+66 2 123 4567"))
        assertTrue(isValidShopRiderInvitePhoneInput("0066 2 123 4567"))
    }

    @Test
    fun inviteButtonRejectsMalformedOrUnsupportedPhoneInput() {
        assertFalse(isValidShopRiderInvitePhoneInput(""))
        assertFalse(isValidShopRiderInvitePhoneInput("081-234"))
        assertFalse(isValidShopRiderInvitePhoneInput("rider0812345678"))
        assertFalse(isValidShopRiderInvitePhoneInput("+66 81 234 567890"))
        assertFalse(isValidShopRiderInvitePhoneInput("0812345678+"))
        assertFalse(isValidShopRiderInvitePhoneInput("+66+81 234 5678"))
        assertFalse(isValidShopRiderInvitePhoneInput("+66 1 123 4567"))
    }

    @Test
    fun deliveryActionsRequireTheBackendCurrentShopToMatchTheSelectedShop() {
        assertTrue(merchantShopDeliveryScopeMatches("shop-1", "shop-1"))
        assertFalse(merchantShopDeliveryScopeMatches("shop-1", "shop-2"))
        assertFalse(merchantShopDeliveryScopeMatches("shop-1", null))
        assertFalse(merchantShopDeliveryScopeMatches("", "shop-1"))
    }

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
        val orderIds = (1..501).map { "order-${it.toString().padStart(3, '0')}" }

        val firstAttempt = merchantShopDeliveryBatches(parentRequestId, orderIds + orderIds.first())
        val retry = merchantShopDeliveryBatches(parentRequestId, orderIds.reversed())

        assertEquals(2, firstAttempt.size)
        assertEquals(500, firstAttempt[0].orderIds.size)
        assertEquals(listOf("order-501"), firstAttempt[1].orderIds)
        assertEquals(orderIds.sorted(), firstAttempt.flatMap { it.orderIds })
        assertEquals(firstAttempt, retry)
        assertNotEquals(firstAttempt[0].requestId, firstAttempt[1].requestId)
    }
    @Test
    fun configuredTransportLimitIsPersistedAndReplayedExactly() {
        val requestId = "8a5e9a8e-6f30-4c70-95d1-0c2b7f7b7d11"
        val orderIds = (1..45).map { "order-${it.toString().padStart(3, '0')}" }
        val fingerprint = merchantShopDeliveryRequestFingerprint(
            riderId = "rider-1",
            orderIds = orderIds,
            storeFundedFreeDelivery = false,
            maxBatchOrders = 20
        )

        val payload = requireNotNull(merchantShopDeliveryRequestPayload(fingerprint))
        assertEquals(
            MerchantShopDeliveryRequestPayload(
                riderId = "rider-1",
                orderIds = orderIds,
                storeFundedFreeDelivery = false,
                maxBatchOrders = 20
            ),
            payload
        )

        val firstAttempt = merchantShopDeliveryBatches(requestId, payload.orderIds, payload.maxBatchOrders)
        val retry = merchantShopDeliveryBatches(requestId, payload.orderIds.reversed(), payload.maxBatchOrders)
        assertEquals(listOf(20, 20, 5), firstAttempt.map { it.orderIds.size })
        assertEquals(firstAttempt, retry)
    }

    @Test
    fun legacyPendingFingerprintKeepsItsOriginalFiveHundredOrderChunkSize() {
        val payload = merchantShopDeliveryRequestPayload("rider-1|order-a,order-b|true")
        assertEquals(
            MerchantShopDeliveryRequestPayload(
                riderId = "rider-1",
                orderIds = listOf("order-a", "order-b"),
                storeFundedFreeDelivery = true,
                maxBatchOrders = 500
            ),
            payload
        )
    }

    @Test
    fun riderCapacityPreviewEnforcesRemainingShopQueueAndOtherWorkGuard() {
        val available = merchantShopRiderCapacityFromValues(
            riderId = "rider-1",
            activeOrderCount = 17,
            maxActiveOrders = 20,
            remainingCapacity = 3,
            hasActiveOtherWork = false,
            maxBatchOrders = 30
        )
        assertEquals(3, available.remainingCapacity)
        assertTrue(available.canAccept(3))
        assertFalse(available.canAccept(4))

        val blocked = merchantShopRiderCapacityFromValues(
            riderId = "rider-1",
            activeOrderCount = 5,
            maxActiveOrders = 20,
            remainingCapacity = 0,
            hasActiveOtherWork = true,
            maxBatchOrders = 30
        )
        assertFalse(blocked.canAcceptMore)
        assertFalse(blocked.canAccept(1))
    }

}
