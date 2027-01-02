package com.queuego.merchant

import androidx.test.runner.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class MerchantShopDeliveryPendingStoreTest {
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun journalIsEncryptedScopedAndRecoverableAcrossStoreInstances() {
        val user = "instrumented-user"
        val shop = "instrumented-shop"
        val requestId = UUID.fromString("2b8f7e31-2a8c-4c41-9e25-3a5f0f4d6c10").toString()
        val fingerprint = merchantShopDeliveryRequestFingerprint("rider-17", listOf("order-b", "order-a"), true)
        val store = MerchantShopDeliveryPendingStore(context)
        store.clear(user, shop)

        store.write(user, shop, requestId, fingerprint)

        val storageKey = merchantShopDeliveryPendingStorageKey(user, shop)
        val ciphertext = context.getSharedPreferences("qg_merchant_delivery_pending_v2", 0)
            .getString("$storageKey.payload", null)
        assertNotNull(ciphertext)
        assertFalse(ciphertext!!.contains(requestId))
        assertFalse(ciphertext.contains(fingerprint))
        assertEquals(requestId to fingerprint, MerchantShopDeliveryPendingStore(context).read(user, shop))
        assertNull(store.read(user, "another-shop"))

        // Copying ciphertext into another scope must fail GCM authentication because AAD differs.
        val otherKey = merchantShopDeliveryPendingStorageKey(user, "another-shop")
        context.getSharedPreferences("qg_merchant_delivery_pending_v2", 0).edit()
            .putString("$otherKey.payload", ciphertext).commit()
        assertNull(store.read(user, "another-shop"))
        context.getSharedPreferences("qg_merchant_delivery_pending_v2", 0).edit()
            .remove("$otherKey.payload").commit()

        store.clear(user, shop)
        assertNull(store.read(user, shop))
    }

    @Test fun legacyPlaintextIsMigratedOnlyAfterEncryptedCommit() {
        val user = "legacy-user"
        val shop = "legacy-shop"
        val requestId = UUID.fromString("2b8f7e31-2a8c-4c41-9e25-3a5f0f4d6c10").toString()
        val fingerprint = merchantShopDeliveryRequestFingerprint("rider-legacy", listOf("order-legacy"), false)
        val key = merchantShopDeliveryPendingStorageKey(user, shop)
        MerchantShopDeliveryPendingStore(context).clear(user, shop)
        context.getSharedPreferences("qg_merchant_delivery_pending_v1", 0).edit()
            .putString("$key.request_id", requestId)
            .putString("$key.fingerprint", fingerprint)
            .commit()

        assertEquals(requestId to fingerprint, MerchantShopDeliveryPendingStore(context).read(user, shop))
        assertNotNull(context.getSharedPreferences("qg_merchant_delivery_pending_v2", 0)
            .getString("$key.payload", null))
        val legacy = context.getSharedPreferences("qg_merchant_delivery_pending_v1", 0)
        assertNull(legacy.getString("$key.request_id", null))
        assertNull(legacy.getString("$key.fingerprint", null))
    }
}
