package com.queuego.merchant

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Authenticated encryption for the small idempotent merchant delivery retry journal.
 * The AES key is non-exportable and held by Android Keystore; the preference file
 * stores only versioned nonce+ciphertext. The preference key is authenticated as AAD
 * so ciphertext cannot be moved between user/shop scopes.
 */
internal object MerchantDeliveryJournalCipher {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "queuego.merchant.delivery.retry.v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val VERSION = "v1:"

    private fun keyForEncryption(): SecretKey {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }

    /**
     * Decryption must never create a replacement key. If the original Keystore entry
     * is missing or invalidated, the journal is unrecoverable and must fail closed;
     * silently generating a new key would disguise key loss as ordinary bad ciphertext.
     */
    private fun existingKeyForDecryption(): SecretKey {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        return store.getKey(KEY_ALIAS, null) as? SecretKey
            ?: throw IllegalStateException("Merchant delivery journal key is missing or invalidated")
    }

    fun encryptAndStore(context: Context, scopeKey: String, plaintext: String): Boolean = runCatching {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, keyForEncryption())
        cipher.updateAAD(scopeKey.toByteArray(StandardCharsets.UTF_8))
        val ciphertext = cipher.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
        val packed = VERSION + Base64.encodeToString(cipher.iv + ciphertext, Base64.NO_WRAP)
        context.getSharedPreferences("qg_merchant_delivery_pending_v1", Context.MODE_PRIVATE)
            .edit().putString("$scopeKey.encrypted", packed).commit()
    }.getOrDefault(false)

    fun decrypt(context: Context, scopeKey: String, packed: String): String? = runCatching {
        require(packed.startsWith(VERSION)) { "Unsupported journal version" }
        val bytes = Base64.decode(packed.removePrefix(VERSION), Base64.NO_WRAP)
        require(bytes.size > 12 + 16) { "Invalid encrypted journal payload" }
        val nonce = bytes.copyOfRange(0, 12)
        val ciphertext = bytes.copyOfRange(12, bytes.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, existingKeyForDecryption(), GCMParameterSpec(128, nonce))
        cipher.updateAAD(scopeKey.toByteArray(StandardCharsets.UTF_8))
        String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8)
    }.getOrNull()
}
