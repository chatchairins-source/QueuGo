package com.queuego.merchant

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.util.UUID

class MerchantDeliveryPendingCryptoTest {
    private val userA = "merchant-user-a"
    private val shopA = "shop-a"

    @Test
    fun decryptsForOriginalUserAndShopOnly() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val payload = "${UUID.randomUUID()}\nrider-1|order-1,order-2|true"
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
        val payload = "${UUID.randomUUID()}\nrider-1|order-1|false"
        val envelope = MerchantDeliveryPendingCrypto.encrypt(payload, userA, shopA)
        val bytes = android.util.Base64.decode(envelope.removePrefix("v2."), android.util.Base64.NO_WRAP)
        bytes[bytes.lastIndex] = (bytes.last().toInt() xor 0x01).toByte()
        val tampered = "v2." + android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)

        assertThrows(Exception::class.java) {
            MerchantDeliveryPendingCrypto.decrypt(tampered, userA, shopA)
        }
    }
}
