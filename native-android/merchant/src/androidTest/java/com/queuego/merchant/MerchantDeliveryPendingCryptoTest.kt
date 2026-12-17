package com.queuego.merchant

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.UUID

class MerchantDeliveryPendingCryptoTest {
    private val userA = "merchant-user-a"
    private val shopA = "shop-a"

    @Test
    fun decryptsForOriginalUserAndShopOnly() {
        val payload = "${UUID.randomUUID()}\\nrider-1|order-1,order-2|true"
        val envelope = MerchantDeliveryPendingCrypto.encrypt(payload, userA, shopA)

        assertEquals(payload, MerchantDeliveryPendingCrypto.decrypt(envelope, userA, shopA))
        assertThrows(Exception::class.java) {
            MerchantDeliveryPendingCrypto.decrypt(envelope, "merchant-user-b", shopA)
        }
        assertThrows(Exception::class.java) {
            MerchantDeliveryPendingCrypto.decrypt(envelope, userA, "shop-b")
        }
    }

    @Test
    fun rejectsTamperedCiphertext() {
        val payload = "${UUID.randomUUID()}\\nrider-1|order-1|false"
        val envelope = MerchantDeliveryPendingCrypto.encrypt(payload, userA, shopA)
        val bytes = android.util.Base64.decode(envelope.removePrefix("v2."), android.util.Base64.NO_WRAP)
        bytes[bytes.lastIndex] = (bytes.last().toInt() xor 0x01).toByte()
        val tampered = "v2." + android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)

        assertThrows(Exception::class.java) {
            MerchantDeliveryPendingCrypto.decrypt(tampered, userA, shopA)
        }
    }

    @Test
    fun usesPersistentAndroidKeystoreAesKeyAndFreshIvPerWrite() {
        val keyStore = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val payload = "${UUID.randomUUID()}\\nrider-1|order-1|true"

        val first = MerchantDeliveryPendingCrypto.encrypt(payload, userA, shopA)
        val second = MerchantDeliveryPendingCrypto.encrypt(payload, userA, shopA)

        assertEquals(payload, MerchantDeliveryPendingCrypto.decrypt(first, userA, shopA))
        assertEquals(payload, MerchantDeliveryPendingCrypto.decrypt(second, userA, shopA))
        assert(first != second) { "AES-GCM must use a fresh randomized IV for each journal write" }
        assert(keyStore.containsAlias("qg.merchant.delivery.pending.v2")) {
            "Pending delivery encryption must use an Android Keystore-backed key"
        }
    }

    @Test
    fun rejectsUnknownEnvelopeVersionAndTruncatedCiphertext() {
        assertThrows(Exception::class.java) {
            MerchantDeliveryPendingCrypto.decrypt("v3.invalid", userA, shopA)
        }
        assertThrows(Exception::class.java) {
            MerchantDeliveryPendingCrypto.decrypt("v2.AA==", userA, shopA)
        }
    }

    @Test
    fun legacyJournalRequiresBothFieldsAndPreservesEmptyState() {
        assertEquals(null, decodeMerchantShopDeliveryLegacy(null, null))
        val validId = UUID.randomUUID().toString()
        val validFingerprint = "rider-1|order-1|false"
        assertEquals(
            validId to validFingerprint,
            decodeMerchantShopDeliveryLegacy(validId, validFingerprint)
        )
        assertThrows(IllegalArgumentException::class.java) {
            decodeMerchantShopDeliveryLegacy(validId, null)
        }
        assertThrows(IllegalArgumentException::class.java) {
            decodeMerchantShopDeliveryLegacy(null, validFingerprint)
        }
    }

    @Test
    fun persistsCiphertextAndRejectsDifferentAccountOrShopAfterFreshContextLookup() {
        val originalContext = InstrumentationRegistry.getInstrumentation().targetContext
        val storageKey = merchantShopDeliveryPendingStorageKey(userA, shopA)
        val payload = "${UUID.randomUUID()}\\nrider-1|order-1,order-2|true"
        val envelope = MerchantDeliveryPendingCrypto.encrypt(payload, userA, shopA)
        val prefsName = "qg_merchant_delivery_pending_v2"

        try {
            assertTrue(
                originalContext.getSharedPreferences(prefsName, android.content.Context.MODE_PRIVATE)
                    .edit().putString(storageKey, envelope).commit()
            )

            // Re-resolve the app context and preferences as a cold UI/process re-entry would.
            val reloadedContext = originalContext.createPackageContext(originalContext.packageName, 0)
            val reloaded = reloadedContext
                .getSharedPreferences(prefsName, android.content.Context.MODE_PRIVATE)
                .getString(storageKey, null)

            assertNotNull(reloaded)
            assertFalse(reloaded!!.contains(payload))
            assertEquals(payload, MerchantDeliveryPendingCrypto.decrypt(reloaded, userA, shopA))
            assertThrows(Exception::class.java) {
                MerchantDeliveryPendingCrypto.decrypt(reloaded, "merchant-user-b", shopA)
            }
            assertThrows(Exception::class.java) {
                MerchantDeliveryPendingCrypto.decrypt(reloaded, userA, "shop-b")
            }
            assertNull(
                reloadedContext.getSharedPreferences(prefsName, android.content.Context.MODE_PRIVATE)
                    .getString(merchantShopDeliveryPendingStorageKey("merchant-user-b", shopA), null)
            )
            assertNull(
                reloadedContext.getSharedPreferences(prefsName, android.content.Context.MODE_PRIVATE)
                    .getString(merchantShopDeliveryPendingStorageKey(userA, "shop-b"), null)
            )
        } finally {
            originalContext.getSharedPreferences(prefsName, android.content.Context.MODE_PRIVATE)
                .edit().remove(storageKey).commit()
        }
    }
}
