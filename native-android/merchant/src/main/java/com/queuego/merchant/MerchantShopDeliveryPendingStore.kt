package com.queuego.merchant

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val MERCHANT_DELIVERY_PENDING_V2_PREFS = "qg_merchant_delivery_pending_v2"
private const val MERCHANT_DELIVERY_PENDING_V1_PREFS = "qg_merchant_delivery_pending_v1"
private const val MERCHANT_DELIVERY_PENDING_KEY_ALIAS = "queuego_merchant_delivery_pending_v2"
private const val MERCHANT_DELIVERY_PENDING_MAX_BYTES = 8 * 1024
private val merchantDeliveryPendingLocks = ConcurrentHashMap<String, Any>()

internal fun merchantShopDeliveryPendingStorageKey(userId: String, shopId: String): String =
    "pending.\${userId.length}:$userId.\${shopId.length}:$shopId"

/** AAD binds ciphertext to the exact authenticated user/shop storage scope. */
internal fun merchantShopDeliveryPendingAssociatedData(userId: String, shopId: String): ByteArray =
    merchantShopDeliveryPendingStorageKey(userId, shopId).toByteArray(Charsets.UTF_8)

/**
 * Durable idempotency journal for ambiguous batch assignment requests.
 * AES-GCM uses a non-exportable AndroidKeyStore key and user/shop-scoped AAD.
 * Legacy plaintext is removed only after the encrypted replacement commits.
 */
internal class MerchantShopDeliveryPendingStore(context: Context) {
    private val appContext = context.applicationContext
    private val encryptedPrefs = appContext.getSharedPreferences(MERCHANT_DELIVERY_PENDING_V2_PREFS, Context.MODE_PRIVATE)
    private val legacyPrefs = appContext.getSharedPreferences(MERCHANT_DELIVERY_PENDING_V1_PREFS, Context.MODE_PRIVATE)
    private val alias = "${MERCHANT_DELIVERY_PENDING_KEY_ALIAS}_${appContext.packageName}"
    private val lock = merchantDeliveryPendingLocks.getOrPut(appContext.packageName) { Any() }

    fun read(userId: String, shopId: String): Pair<String, String>? = synchronized(lock) {
        if (userId.isBlank() || shopId.isBlank()) return@synchronized null
        val storageKey = merchantShopDeliveryPendingStorageKey(userId, shopId)
        val encrypted = encryptedPrefs.getString("$storageKey.payload", null)
        if (encrypted != null) {
            // Never fall back to plaintext if an authenticated v2 record exists but fails verification.
            return@synchronized runCatching {
                decode(decrypt(encrypted, merchantShopDeliveryPendingAssociatedData(userId, shopId)), userId, shopId)
            }.getOrNull()
        }
        val requestId = legacyPrefs.getString("$storageKey.request_id", null) ?: return@synchronized null
        val fingerprint = legacyPrefs.getString("$storageKey.fingerprint", null) ?: return@synchronized null
        val legacy = validate(requestId, fingerprint) ?: return@synchronized null
        writeEncrypted(userId, shopId, legacy.first, legacy.second)
        check(legacyPrefs.edit().remove("$storageKey.request_id").remove("$storageKey.fingerprint").commit()) {
            "ไม่สามารถยืนยันการย้ายข้อมูลคำขอมอบหมายที่เข้ารหัสแล้วได้"
        }
        legacy
    }

    fun write(userId: String, shopId: String, requestId: String, fingerprint: String) = synchronized(lock) {
        require(userId.isNotBlank() && shopId.isNotBlank()) { "ไม่พบขอบเขตผู้ใช้และร้านค้า" }
        val valid = validate(requestId, fingerprint) ?: throw IllegalArgumentException("ข้อมูลคำขอมอบหมายไม่ถูกต้อง")
        writeEncrypted(userId, shopId, valid.first, valid.second)
    }

    fun clear(userId: String, shopId: String) = synchronized(lock) {
        require(userId.isNotBlank() && shopId.isNotBlank()) { "ไม่พบขอบเขตผู้ใช้และร้านค้า" }
        val storageKey = merchantShopDeliveryPendingStorageKey(userId, shopId)
        check(encryptedPrefs.edit().remove("$storageKey.payload").commit()) {
            "ไม่สามารถล้างข้อมูลคำขอมอบหมายที่ยืนยันแล้วได้"
        }
        check(legacyPrefs.edit().remove("$storageKey.request_id").remove("$storageKey.fingerprint").commit()) {
            "ไม่สามารถล้างข้อมูลคำขอมอบหมายเดิมได้"
        }
    }

    private fun validate(requestId: String, fingerprint: String): Pair<String, String>? {
        if (runCatching { UUID.fromString(requestId) }.isFailure) return null
        if (merchantShopDeliveryRequestPayload(fingerprint) == null) return null
        return requestId to fingerprint
    }

    private fun decode(plaintext: String, expectedUserId: String, expectedShopId: String): Pair<String, String>? {
        val json = JSONObject(plaintext)
        if (json.optString("user_id") != expectedUserId || json.optString("shop_id") != expectedShopId) return null
        return validate(json.optString("request_id"), json.optString("fingerprint"))
    }

    private fun writeEncrypted(userId: String, shopId: String, requestId: String, fingerprint: String) {
        val plaintext = JSONObject().put("user_id", userId).put("shop_id", shopId)
            .put("request_id", requestId).put("fingerprint", fingerprint).toString()
        require(plaintext.toByteArray(Charsets.UTF_8).size <= MERCHANT_DELIVERY_PENDING_MAX_BYTES) {
            "ข้อมูลคำขอมอบหมายมีขนาดใหญ่เกินกำหนด"
        }
        val encrypted = encrypt(plaintext, merchantShopDeliveryPendingAssociatedData(userId, shopId))
        val storageKey = merchantShopDeliveryPendingStorageKey(userId, shopId)
        check(encryptedPrefs.edit().putString("$storageKey.payload", encrypted).commit()) {
            "ไม่สามารถบันทึกคำขอมอบหมายแบบเข้ารหัสเพื่อกู้คืนได้ กรุณาลองใหม่"
        }
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).build())
        return generator.generateKey()
    }

    private fun encrypt(value: String, associatedData: ByteArray): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(associatedData)
        return Base64.encodeToString(cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
    }

    private fun decrypt(value: String, associatedData: ByteArray): String {
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        require(bytes.size > 12)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        cipher.updateAAD(associatedData)
        return cipher.doFinal(bytes.copyOfRange(12, bytes.size)).toString(Charsets.UTF_8)
    }
}
