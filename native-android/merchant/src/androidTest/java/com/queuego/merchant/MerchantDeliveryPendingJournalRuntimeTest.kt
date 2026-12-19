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
    @Test
    fun retriesLegacyCleanupWhenProcessPreviouslyStoppedAfterV2Commit() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val userId = "interrupted-user-private"
        val shopId = "interrupted-shop-private"
        val requestId = UUID.randomUUID().toString()
        val fingerprint = merchantShopDeliveryRequestFingerprint(
            riderId = "interrupted-rider",
            orderIds = listOf("interrupted-order-1", "interrupted-order-2"),
            storeFundedFreeDelivery = true
        )
        val legacyKey = "pending.${userId.length}:$userId.${shopId.length}:$shopId"
        val legacy = context.getSharedPreferences("qg_merchant_delivery_pending_v1", android.content.Context.MODE_PRIVATE)
        val unrelatedKey = "pending.unrelated-interrupted-sentinel"
        try {
            // Simulate process death after v2 was committed but before v1 cleanup.
            MerchantDeliveryPendingJournal.write(context, userId, shopId, requestId, fingerprint)
            assertEquals(true, legacy.edit()
                .putString("$legacyKey.request_id", requestId)
                .putString("$legacyKey.fingerprint", fingerprint)
                .putString(unrelatedKey, "preserve-me")
                .commit())

            assertEquals(requestId to fingerprint, MerchantDeliveryPendingJournal.read(context, userId, shopId))
            assertNull(legacy.getString("$legacyKey.request_id", null))
            assertNull(legacy.getString("$legacyKey.fingerprint", null))
            assertEquals("preserve-me", legacy.getString(unrelatedKey, null))
        } finally {
            MerchantDeliveryPendingJournal.clear(context, userId, shopId)
            legacy.edit().remove(unrelatedKey).commit()
        }
    }
    @Test
    fun legacyPlaintextEntryMigratesToOpaqueV2KeyAndIsRemovedOnlyAfterWrite() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val userId = "legacy-user-private"
        val shopId = "legacy-shop-private"
        val requestId = UUID.randomUUID().toString()
        val fingerprint = merchantShopDeliveryRequestFingerprint(
            riderId = "legacy-rider",
            orderIds = listOf("legacy-order"),
            storeFundedFreeDelivery = true
        )
        val legacyKey = "pending.${userId.length}:$userId.${shopId.length}:$shopId"
        val legacy = context.getSharedPreferences("qg_merchant_delivery_pending_v1", android.content.Context.MODE_PRIVATE)
        val current = context.getSharedPreferences("qg_merchant_delivery_pending_v2", android.content.Context.MODE_PRIVATE)
        // Prove migration removes only this user's/shop's legacy keys.
        val unrelatedKey = "pending.unrelated-qa-sentinel"
        try {
            assertEquals(true, legacy.edit()
                .putString("$legacyKey.request_id", requestId)
                .putString("$legacyKey.fingerprint", fingerprint)
                .putString(unrelatedKey, "preserve-me")
                .commit())
            assertEquals(requestId to fingerprint, MerchantDeliveryPendingJournal.read(context, userId, shopId))
            val serialized = current.all.entries.joinToString("|") { "${it.key}=${it.value}" }
            assertFalse(serialized.contains(userId))
            assertFalse(serialized.contains(shopId))
            assertFalse(serialized.contains(requestId))
            assertNull(legacy.getString("$legacyKey.request_id", null))
            assertNull(legacy.getString("$legacyKey.fingerprint", null))
            assertEquals("preserve-me", legacy.getString(unrelatedKey, null))
        } finally {
            MerchantDeliveryPendingJournal.clear(context, userId, shopId)
            legacy.edit().remove(unrelatedKey).commit()
        }
    }

}
