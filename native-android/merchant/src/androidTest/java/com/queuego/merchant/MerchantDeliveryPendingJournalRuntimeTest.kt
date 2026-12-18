package com.queuego.merchant

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.UUID

/** Exercises the real Android SharedPreferences + Android Keystore journal. */
class MerchantDeliveryPendingJournalRuntimeTest {
    @Test
    fun preferenceIndexDoesNotPersistUserOrShopIdentifiersAndScopeRemainsBound() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val userId = "qa-user-private-7f41"
        val shopId = "qa-shop-private-9b32"
        val requestId = UUID.randomUUID().toString()
        val fingerprint = merchantShopDeliveryRequestFingerprint(
            riderId = "qa-rider",
            orderIds = listOf("qa-order-1", "qa-order-2"),
            storeFundedFreeDelivery = true
        )
        val prefs = context.getSharedPreferences(
            "qg_merchant_delivery_pending_v2",
            android.content.Context.MODE_PRIVATE
        )
        try {
            MerchantDeliveryPendingJournal.write(context, userId, shopId, requestId, fingerprint)
            val serialized = prefs.all.entries.joinToString("|") { "${it.key}=${it.value}" }
            assertFalse(serialized.contains(userId))
            assertFalse(serialized.contains(shopId))
            assertFalse(serialized.contains(requestId))
            assertFalse(serialized.contains(fingerprint))
            assertEquals(requestId to fingerprint, MerchantDeliveryPendingJournal.read(context, userId, shopId))
            assertNull(MerchantDeliveryPendingJournal.read(context, "different-user", shopId))
            assertNull(MerchantDeliveryPendingJournal.read(context, userId, "different-shop"))
            assertNotNull(prefs.all.keys.singleOrNull())
        } finally {
            MerchantDeliveryPendingJournal.clear(context, userId, shopId)
        }
        assertNull(MerchantDeliveryPendingJournal.read(context, userId, shopId))
    }
}
