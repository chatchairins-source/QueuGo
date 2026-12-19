package com.queuego.merchant

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Device-local, authenticated journal for an ambiguous shop assignment request.
 * The stable key is device-bound; AAD additionally binds each envelope to the
 * authenticated QueueGo user and canonical shop scope.
 */
internal object MerchantDeliveryPendingJournal {
    private const val V2_PREFS = "qg_merchant_delivery_pending_v2"
    private const val LEGACY_PREFS = "qg_merchant_delivery_pending_v1"
    private const val KEY_ALIAS = "queuego.merchant.delivery.pending.v2"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val IV_BYTES = 12
    private const val TAG_BITS = 128

    /**
     * Preference names are visible in the XML/index even when values are encrypted.
     * Persist only a domain-separated digest; keep original IDs in authenticated AAD.
     */
    private fun storageKey(userId: String, shopId: String): String {
        val user = userId.toByteArray(Charsets.UTF_8)
        val shop = shopId.toByteArray(Charsets.UTF_8)
        val bytes = java.io.ByteArrayOutputStream().use { buffer ->
            java.io.DataOutputStream(buffer).use { out ->
                out.writeUTF("queuego|merchant-delivery-pending-storage-key|v2")
                out.writeInt(user.size)
                out.write(user)
                out.writeInt(shop.size)
                out.write(shop)
            }
            buffer.toByteArray()
        }
        val digest = java.security.MessageDigest.getInstance("SHA-256").digest(bytes)
        return "pending." + Base64.encodeToString(
            digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
        )
    }

    private fun aad(userId: String, shopId: String): ByteArray =
        "queuego|merchant-delivery-pending|v2|${userId.length}:$userId|${shopId.length}:$shopId"
            .toByteArray(Charsets.UTF_8)

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    private fun encode(userId: String, shopId: String, requestId: String, fingerprint: String): String {
        val plaintext = "$requestId|$fingerprint".toByteArray(Charsets.UTF_8)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(aad(userId, shopId))
        val ciphertext = cipher.doFinal(plaintext)
        val iv = cipher.iv
        check(iv.size == IV_BYTES) { "Android Keystore returned an unexpected GCM IV" }
        return "v2.${Base64.encodeToString(iv, Base64.NO_WRAP)}.${Base64.encodeToString(ciphertext, Base64.NO_WRAP)}"
    }

    private fun decode(userId: String, shopId: String, envelope: String): Pair<String, String> {
        val parts = envelope.split('.', limit = 3)
        check(parts.size == 3 && parts[0] == "v2") { "Unsupported merchant delivery journal envelope" }
        val iv = Base64.decode(parts[1], Base64.NO_WRAP)
        val ciphertext = Base64.decode(parts[2], Base64.NO_WRAP)
        check(iv.size == IV_BYTES && ciphertext.size >= 16) { "Invalid merchant delivery journal envelope" }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, iv))
        cipher.updateAAD(aad(userId, shopId))
        val value = String(cipher.doFinal(ciphertext), Charsets.UTF_8)
        val separator = value.indexOf('|')
        check(separator > 0 && separator < value.lastIndex) { "Invalid merchant delivery journal payload" }
        return value.substring(0, separator) to value.substring(separator + 1)
    }

    fun read(context: Context, userId: String, shopId: String): Pair<String, String>? {
        require(userId.isNotBlank() && shopId.isNotBlank()) { "Missing merchant delivery journal scope" }
        val key = storageKey(userId, shopId)
        val v2 = context.getSharedPreferences(V2_PREFS, Context.MODE_PRIVATE)
        val envelope = v2.getString(key, null)
        if (envelope != null) {
            // A prior process may have stopped after the v2 commit but before v1 cleanup.
            val decoded = decode(userId, shopId, envelope)
            removeLegacyAfterVerifiedV2(context, userId, shopId, decoded)
            return decoded
        }

        // One-way, write-before-delete migration from the legacy plaintext journal.
        val legacy = context.getSharedPreferences(LEGACY_PREFS, Context.MODE_PRIVATE)
        // Legacy v1 used the original, unhashed user/shop key; preserve it only for migration.
        val legacyKey = "pending.${userId.length}:$userId.${shopId.length}:$shopId"
        val requestId = legacy.getString("$legacyKey.request_id", null) ?: return null
        val fingerprint = legacy.getString("$legacyKey.fingerprint", null)
            ?: error("Legacy merchant delivery journal is incomplete; refusing a new assignment")
        check(runCatching { java.util.UUID.fromString(requestId) }.isSuccess) {
            "Legacy merchant delivery request ID is invalid"
        }
        check(merchantShopDeliveryRequestPayload(fingerprint) != null) {
            "Legacy merchant delivery payload is invalid; refusing a new assignment"
        }
        write(context, userId, shopId, requestId, fingerprint)
        val persistedEnvelope = v2.getString(key, null)
            ?: error("Encrypted merchant delivery journal was not persisted")
        val verified = decode(userId, shopId, persistedEnvelope)
        check(verified == (requestId to fingerprint)) {
            "Encrypted merchant delivery journal verification failed; legacy record retained"
        }
        removeLegacyAfterVerifiedV2(context, userId, shopId, verified)
        return verified
    }

    /**
     * Cleanup is safe only after the v2 envelope authenticates and matches
     * the legacy payload. Re-running this after process death recovers a
     * write-before-delete migration whose first cleanup did not complete.
     */
    private fun removeLegacyAfterVerifiedV2(
        context: Context,
        userId: String,
        shopId: String,
        verified: Pair<String, String>
    ) {
        val legacyKey = "pending.${userId.length}:$userId.${shopId.length}:$shopId"
        val legacy = context.getSharedPreferences(LEGACY_PREFS, Context.MODE_PRIVATE)
        val legacyRequestId = legacy.getString("$legacyKey.request_id", null)
        val legacyFingerprint = legacy.getString("$legacyKey.fingerprint", null)
        if (legacyRequestId == null && legacyFingerprint == null) return
        check(legacyRequestId == verified.first && legacyFingerprint == verified.second) {
            "Legacy merchant delivery journal conflicts with authenticated v2; refusing cleanup"
        }
        check(legacy.edit().remove("$legacyKey.request_id").remove("$legacyKey.fingerprint").commit()) {
            "Encrypted journal verified but legacy cleanup failed; retry recovery before assigning"
        }
    }

    fun write(context: Context, userId: String, shopId: String, requestId: String, fingerprint: String) {
        require(userId.isNotBlank() && shopId.isNotBlank())
        require(runCatching { java.util.UUID.fromString(requestId) }.isSuccess) {
            "รหัสคำขอมอบหมายไม่ถูกต้อง"
        }
        require(merchantShopDeliveryRequestPayload(fingerprint) != null) {
            "ข้อมูลคำขอมอบหมายไม่สมบูรณ์"
        }
        val envelope = encode(userId, shopId, requestId, fingerprint)
        check(context.getSharedPreferences(V2_PREFS, Context.MODE_PRIVATE).edit()
            .putString(storageKey(userId, shopId), envelope).commit()) {
            "ไม่สามารถบันทึกคำขอมอบหมายแบบเข้ารหัสเพื่อกู้คืนได้ กรุณาลองใหม่"
        }
    }

    fun clear(context: Context, userId: String, shopId: String) {
        val key = storageKey(userId, shopId)
        check(context.getSharedPreferences(V2_PREFS, Context.MODE_PRIVATE).edit().remove(key).commit()) {
            "ไม่สามารถล้างข้อมูลคำขอมอบหมายที่ยืนยันแล้วได้"
        }
        val legacyKey = "pending.${userId.length}:$userId.${shopId.length}:$shopId"
        check(context.getSharedPreferences(LEGACY_PREFS, Context.MODE_PRIVATE).edit()
            .remove("$legacyKey.request_id").remove("$legacyKey.fingerprint").commit()) {
            "ไม่สามารถล้างข้อมูลคำขอเดิมได้"
        }
    }
}
