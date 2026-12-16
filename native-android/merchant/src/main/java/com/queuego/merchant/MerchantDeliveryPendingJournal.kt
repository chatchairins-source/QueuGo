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
        val requestId = prefs.getString("$scopeKey.request_id", null) ?: return null
        val fingerprint = prefs.getString("$scopeKey.fingerprint", null)
            ?: throw IllegalStateException("ข้อมูลกู้คืนคำขอมอบหมายไม่ครบถ้วน")
        return requestId to fingerprint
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
