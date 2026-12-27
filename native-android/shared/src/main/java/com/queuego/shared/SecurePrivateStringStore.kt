package com.queuego.shared

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val SECURE_PRIVATE_STRING_MAX_BYTES = 64 * 1024
private const val SECURE_PRIVATE_STRING_MAX_CHARS = 96 * 1024
private val securePrivateStringLocks = ConcurrentHashMap<String, Any>()

/**
 * Small app-private values protected by an Android Keystore AES-256-GCM key.
 * Writes are synchronous so an idempotency receipt is durable before a network
 * request can be sent. Authentication/role scoping remains the caller's job.
 */
class SecurePrivateStringStore(
    context: Context,
    preferencesName: String,
    private val keyAlias: String
) {
    private val prefs = context.getSharedPreferences(preferencesName, Context.MODE_PRIVATE)
    private val lock = securePrivateStringLocks.getOrPut(context.packageName + ":" + preferencesName) { Any() }

    init {
        require(preferencesName.matches(Regex("[A-Za-z0-9_.-]{1,80}")))
        require(keyAlias.matches(Regex("[A-Za-z0-9_.-]{1,120}")))
    }

    fun put(name: String, value: String): Boolean = synchronized(lock) {
        require(name.matches(Regex("[A-Za-z0-9_.:-]{1,240}")))
        require(value.toByteArray(Charsets.UTF_8).size <= SECURE_PRIVATE_STRING_MAX_BYTES) {
            "ข้อมูลที่ต้องเข้ารหัสมีขนาดใหญ่เกินกำหนด"
        }
        val encrypted = encrypt(value)
        require(encrypted.length <= SECURE_PRIVATE_STRING_MAX_CHARS)
        prefs.edit().putString("enc:$name", encrypted).commit()
    }

    /**
     * Returns null only when no value exists. Corrupt ciphertext, a lost key,
     * or failed GCM authentication must remain distinguishable from absence:
     * callers may hold an unresolved idempotency receipt and must fail closed.
     * Never delete unreadable ciphertext automatically.
     */
    fun get(name: String): String? = synchronized(lock) {
        require(name.matches(Regex("[A-Za-z0-9_.:-]{1,240}")))
        val raw = prefs.getString("enc:$name", null) ?: return@synchronized null
        check(raw.length <= SECURE_PRIVATE_STRING_MAX_CHARS) {
            "ข้อมูลเข้ารหัสเสียหายหรือมีขนาดเกินกำหนด กรุณาติดต่อ QA ก่อนส่งคำขอใหม่"
        }
        try {
            decrypt(raw)
        } catch (error: Exception) {
            throw IllegalStateException(
                "ไม่สามารถกู้คืนข้อมูลคำขอที่เข้ารหัสไว้ได้ ระบบระงับการมอบหมายใหม่เพื่อป้องกันรายการซ้ำ",
                error
            )
        }
    }

    fun remove(name: String): Boolean = synchronized(lock) {
        require(name.matches(Regex("[A-Za-z0-9_.:-]{1,240}")))
        prefs.edit().remove("enc:$name").commit()
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(keyAlias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                keyAlias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        )
        return generator.generateKey()
    }

    private fun encrypt(value: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(keyAlias.toByteArray(Charsets.UTF_8))
        val ciphertext = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(cipher.iv + ciphertext, Base64.NO_WRAP)
    }

    private fun decrypt(value: String): String {
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        require(bytes.size > 12)
        val iv = bytes.copyOfRange(0, 12)
        val ciphertext = bytes.copyOfRange(12, bytes.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
        cipher.updateAAD(keyAlias.toByteArray(Charsets.UTF_8))
        return cipher.doFinal(ciphertext).toString(Charsets.UTF_8)
    }
}
