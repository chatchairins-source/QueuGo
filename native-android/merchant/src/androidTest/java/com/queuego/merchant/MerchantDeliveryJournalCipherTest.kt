package com.queuego.merchant

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.UUID

class MerchantDeliveryJournalCipherTest {
    @Test
    fun roundTripIsAuthenticatedAndDoesNotPersistPlaintext() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val prefs = context.getSharedPreferences("qg_merchant_delivery_pending_v1", Context.MODE_PRIVATE)
        val scope = "pending.${UUID.randomUUID()}.shop-${UUID.randomUUID()}"
        val plaintext = "${UUID.randomUUID()}|rider,order-1,order-2|true"

        try {
            assertFalse(prefs.contains("$scope.encrypted"))
            assertEquals(true, MerchantDeliveryJournalCipher.encryptAndStore(context, scope, plaintext))
            val stored = requireNotNull(prefs.getString("$scope.encrypted", null))
            assertFalse(stored.contains(plaintext))
            assertEquals(plaintext, MerchantDeliveryJournalCipher.decrypt(context, scope, stored))
            assertNull(MerchantDeliveryJournalCipher.decrypt(context, "$scope.other-shop", stored))

            val mutationIndex = "v1:".length + 4
            val replacement = if (stored[mutationIndex] == 'A') 'B' else 'A'
            val tampered = stored.replaceRange(mutationIndex, mutationIndex + 1, replacement.toString())
            assertNull(MerchantDeliveryJournalCipher.decrypt(context, scope, tampered))
        } finally {
            prefs.edit().remove("$scope.encrypted")
                .remove("$scope.request_id")
                .remove("$scope.fingerprint")
                .commit()
        }
    }
}
