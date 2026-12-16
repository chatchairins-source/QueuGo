package com.queuego.merchant

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

/**
 * Durable, app-private retry journal for merchant batch assignment.
 *
 * Only the request UUID and canonical payload fingerprint are persisted. Both
 * preference keys and values are encrypted; the scope key is partitioned by
 * authenticated user and canonical shop. A decryption/key failure propagates so
 * callers fail closed instead of silently issuing a new request.
 */
internal object MerchantDeliveryPendingJournal {
    private const val FILE_NAME = "qg_merchant_delivery_pending_v2"
    private const val LEGACY_FILE_NAME = "qg_merchant_delivery_pending_v1"

    @Suppress("DEPRECATION")
    private fun preferences(context: Context) =
        EncryptedSharedPreferences.create(
            context,
            FILE_NAME,
            MasterKey.Builder(context)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build(),
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )

    fun read(context: Context, scopeKey: String): Pair<String, String>? {
        require(scopeKey.isNotBlank())
        val prefs = preferences(context)
        val encryptedRequestId = prefs.getString("$scopeKey.request_id", null)
        if (encryptedRequestId != null) {
            val fingerprint = prefs.getString("$scopeKey.fingerprint", null)
                ?: throw IllegalStateException("ข้อมูลกู้คืนคำขอมอบหมายไม่ครบถ้วน")
            return encryptedRequestId to fingerprint
        }

        // Upgrade an unresolved v1 plaintext receipt in-place before removing it.
        // If encryption fails, leave the legacy record untouched and fail closed.
        val legacy = context.getSharedPreferences(LEGACY_FILE_NAME, Context.MODE_PRIVATE)
        val legacyRequestId = legacy.getString("$scopeKey.request_id", null) ?: return null
        val legacyFingerprint = legacy.getString("$scopeKey.fingerprint", null)
            ?: throw IllegalStateException("ข้อมูลกู้คืนคำขอเดิมไม่ครบถ้วน กรุณาให้ QA ตรวจสอบ")
        check(prefs.edit()
            .putString("$scopeKey.request_id", legacyRequestId)
            .putString("$scopeKey.fingerprint", legacyFingerprint)
            .commit()) { "ไม่สามารถย้ายคำขอเดิมไปยังพื้นที่เข้ารหัสได้" }
        check(legacy.edit()
            .remove("$scopeKey.request_id")
            .remove("$scopeKey.fingerprint")
            .commit()) { "ย้ายคำขอเดิมแล้ว แต่ล้างสำเนาเดิมไม่สำเร็จ" }
        return legacyRequestId to legacyFingerprint
    }

    fun write(context: Context, scopeKey: String, requestId: String, fingerprint: String) {
        require(scopeKey.isNotBlank() && requestId.isNotBlank() && fingerprint.isNotBlank())
        check(preferences(context).edit()
            .putString("$scopeKey.request_id", requestId)
            .putString("$scopeKey.fingerprint", fingerprint)
            .commit()) { "ไม่สามารถบันทึกคำขอมอบหมายแบบเข้ารหัสได้" }
    }

    fun clear(context: Context, scopeKey: String) {
        require(scopeKey.isNotBlank())
        check(preferences(context).edit()
            .remove("$scopeKey.request_id")
            .remove("$scopeKey.fingerprint")
            .commit()) { "ไม่สามารถล้างข้อมูลคำขอมอบหมายที่ยืนยันแล้วได้" }
    }
}
