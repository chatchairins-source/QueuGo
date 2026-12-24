package com.queuego.merchant

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.queuego.shared.NativeAuth
import com.queuego.shared.QgMuted
import com.queuego.shared.QueueGoNativeApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.UUID
import kotlin.math.abs
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties

internal const val MERCHANT_SHOP_DELIVERY_BATCH_LIMIT = 20
private const val MERCHANT_DELIVERY_PENDING_PREFS = "qg_merchant_delivery_pending_v2"
private const val MERCHANT_DELIVERY_LEGACY_PREFS = "qg_merchant_delivery_pending_v1"
private const val MERCHANT_DELIVERY_KEY_ALIAS = "qg.merchant.delivery.pending.v2"
private const val MERCHANT_DELIVERY_GCM_TAG_BITS = 128

internal fun merchantShopDeliveryPendingStorageKey(userId: String, shopId: String): String =
    "pending.${userId.length}:$userId.${shopId.length}:$shopId"

internal object MerchantDeliveryPendingCrypto {
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(MERCHANT_DELIVERY_KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                MERCHANT_DELIVERY_KEY_ALIAS,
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

    private fun aad(userId: String, shopId: String): ByteArray =
        "qg-merchant-delivery-v2|${userId.length}:$userId|${shopId.length}:$shopId"
            .toByteArray(StandardCharsets.UTF_8)

    fun encrypt(plainText: String, userId: String, shopId: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(aad(userId, shopId))
        val encrypted = cipher.doFinal(plainText.toByteArray(StandardCharsets.UTF_8))
        require(cipher.iv.size == 12) { "Invalid AES-GCM IV" }
        return "v2." + Base64.encodeToString(cipher.iv + encrypted, Base64.NO_WRAP)
    }

    fun decrypt(envelope: String, userId: String, shopId: String): String {
        require(envelope.startsWith("v2.")) { "Unsupported pending journal version" }
        val packed = Base64.decode(envelope.removePrefix("v2."), Base64.NO_WRAP)
        require(packed.size > 12 + MERCHANT_DELIVERY_GCM_TAG_BITS / 8) { "Invalid pending journal" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.DECRYPT_MODE,
            key(),
            GCMParameterSpec(MERCHANT_DELIVERY_GCM_TAG_BITS, packed.copyOfRange(0, 12))
        )
        cipher.updateAAD(aad(userId, shopId))
        return String(cipher.doFinal(packed.copyOfRange(12, packed.size)), StandardCharsets.UTF_8)
    }
}

private fun decodeMerchantShopDeliveryPending(decoded: String): Pair<String, String> {
    val separator = decoded.indexOf('\n')
    require(separator > 0) { "Invalid pending delivery payload" }
    val requestId = decoded.substring(0, separator)
    val fingerprint = decoded.substring(separator + 1)
    require(runCatching { UUID.fromString(requestId) }.isSuccess) { "Invalid pending request ID" }
    require(merchantShopDeliveryRequestPayload(fingerprint) != null) { "Invalid pending delivery fingerprint" }
    return requestId to fingerprint
}

internal fun decodeMerchantShopDeliveryLegacy(
    requestId: String?,
    fingerprint: String?
): Pair<String, String>? {
    if (requestId == null && fingerprint == null) return null
    require(requestId != null && fingerprint != null) {
        "Incomplete legacy pending request; retain and block new assignment until reconciled"
    }
    require(runCatching { UUID.fromString(requestId) }.isSuccess) { "Invalid legacy pending request ID" }
    require(merchantShopDeliveryRequestPayload(fingerprint) != null) {
        "Invalid legacy pending delivery fingerprint"
    }
    return requestId to fingerprint
}

internal fun readMerchantShopDeliveryPending(context: Context, userId: String, shopId: String): Pair<String, String>? {
    require(userId.isNotBlank() && shopId.isNotBlank()) { "Missing merchant delivery scope" }
    val key = merchantShopDeliveryPendingStorageKey(userId, shopId)
    val encryptedPrefs = context.getSharedPreferences(MERCHANT_DELIVERY_PENDING_PREFS, Context.MODE_PRIVATE)
    val legacy = context.getSharedPreferences(MERCHANT_DELIVERY_LEGACY_PREFS, Context.MODE_PRIVATE)
    encryptedPrefs.getString(key, null)?.let { envelope ->
        // Authentication failures must block a new assignment, never silently discard an ambiguous request.
        val pending = decodeMerchantShopDeliveryPending(
            MerchantDeliveryPendingCrypto.decrypt(envelope, userId, shopId)
        )
        // If a prior migration committed v2 but failed while deleting v1, finish cleanup
        // only after v2 has been authenticated and validated.
        if (legacy.contains("$key.request_id") || legacy.contains("$key.fingerprint")) {
            check(legacy.edit().remove("$key.request_id").remove("$key.fingerprint").commit()) {
                "กู้คืนคำขอที่เข้ารหัสแล้ว แต่ยังล้างสำเนาเดิมไม่สำเร็จ"
            }
        }
        return pending
    }

    // Lossless one-time migration: commit the authenticated v2 envelope before removing either v1 field.
    // A fully absent legacy record means no pending request. A partial record is ambiguous:
    // fail closed and retain it rather than minting a new assignment request ID.
    val legacyPending = decodeMerchantShopDeliveryLegacy(
        legacy.getString("$key.request_id", null),
        legacy.getString("$key.fingerprint", null)
    ) ?: return null
    val (requestId, fingerprint) = legacyPending
    val envelope = MerchantDeliveryPendingCrypto.encrypt("$requestId\n$fingerprint", userId, shopId)
    check(encryptedPrefs.edit().putString(key, envelope).commit()) {
        "ไม่สามารถเข้ารหัสคำขอมอบหมายเดิมได้ กรุณาลองใหม่"
    }
    check(legacy.edit().remove("$key.request_id").remove("$key.fingerprint").commit()) {
        "เข้ารหัสคำขอเดิมแล้ว แต่ยังล้างสำเนาเดิมไม่สำเร็จ"
    }
    return requestId to fingerprint
}

internal fun persistMerchantShopDeliveryPending(
    context: Context, userId: String, shopId: String, requestId: String, fingerprint: String
) {
    require(userId.isNotBlank() && shopId.isNotBlank()) { "Missing merchant delivery scope" }
    require(runCatching { UUID.fromString(requestId) }.isSuccess) { "รหัสคำขอมอบหมายไม่ถูกต้อง" }
    require(merchantShopDeliveryRequestPayload(fingerprint) != null) { "ข้อมูลคำขอมอบหมายไม่สมบูรณ์" }
    val envelope = MerchantDeliveryPendingCrypto.encrypt("$requestId\n$fingerprint", userId, shopId)
    val key = merchantShopDeliveryPendingStorageKey(userId, shopId)
    check(context.getSharedPreferences(MERCHANT_DELIVERY_PENDING_PREFS, Context.MODE_PRIVATE).edit()
        .putString(key, envelope)
        .commit()) { "ไม่สามารถบันทึกคำขอมอบหมายเพื่อกู้คืนได้ กรุณาลองใหม่" }
}

internal fun clearMerchantShopDeliveryPending(context: Context, userId: String, shopId: String) {
    val key = merchantShopDeliveryPendingStorageKey(userId, shopId)
    check(context.getSharedPreferences(MERCHANT_DELIVERY_PENDING_PREFS, Context.MODE_PRIVATE).edit()
        .remove(key)
        .commit()) { "ไม่สามารถล้างข้อมูลคำขอมอบหมายที่ยืนยันแล้วได้" }
}

/** A missing or mismatched server-resolved shop must never authorize shop delivery access. */
internal fun merchantShopDeliveryScopeMatches(expectedShopId: String, canonicalShopId: String?): Boolean =
    expectedShopId.isNotBlank() && canonicalShopId == expectedShopId

internal data class MerchantShopRiderMember(
    val membershipId: String,
    val riderId: String,
    val name: String,
    val phone: String?,
    val status: String
)

internal data class MerchantShopDeliveryOrder(
    val id: String,
    val number: String,
    val status: String,
    val subtotal: Double,
    val deliveryFee: Double,
    val riderPayout: Double,
    val gpRate: Double,
    val gpAmount: Double,
    val paymentStatus: String
) {
    val gpSnapshotValid: Boolean
        get() = abs(gpRate - 10.0) < 0.0001 &&
            abs(gpAmount - subtotal * 10.0 / 100.0) < 0.02

    val paymentCanBeRepriced: Boolean
        get() = paymentStatus.lowercase() in setOf("", "unpaid", "pending", "created", "awaiting_payment")

    val selectable: Boolean
        get() = gpSnapshotValid && riderPayout > 0.0
}

internal data class MerchantShopAssignedOrder(
    val orderId: String,
    val number: String,
    val status: String,
    val riderName: String,
    val gpAmount: Double,
    val shopSubsidy: Double
)

internal data class MerchantShopDeliverySettings(
    val enabled: Boolean,
    val minimumOrderAmount: Double,
    val maxSubsidyAmount: Double?
)

internal data class MerchantShopDeliveryState(
    val riders: List<MerchantShopRiderMember>,
    val readyOrders: List<MerchantShopDeliveryOrder>,
    val assignedOrders: List<MerchantShopAssignedOrder>,
    val settings: MerchantShopDeliverySettings = MerchantShopDeliverySettings(false, 0.0, null),
    val batchLimit: Int = 20,
    val deliveryEnabled: Boolean
)

internal fun merchantShopDeliveryRequestFingerprint(
    riderId: String,
    orderIds: List<String>,
    storeFundedFreeDelivery: Boolean
): String = buildString {
    append(riderId.trim())
    append('|')
    append(orderIds.distinct().sorted().joinToString(","))
    append('|')
    append(storeFundedFreeDelivery)
}

internal data class MerchantShopDeliveryRequestPayload(
    val riderId: String,
    val orderIds: List<String>,
    val storeFundedFreeDelivery: Boolean
)

internal data class MerchantShopDeliveryBatch(
    val requestId: String,
    val orderIds: List<String>
)

/**
 * Each transport chunk receives a deterministic receipt ID derived from the
 * parent request. Replaying the same saved payload therefore replays every
 * chunk with the same receipt ID, including after process recreation.
 */
internal fun merchantShopDeliveryBatches(
    requestId: String,
    orderIds: List<String>
): List<MerchantShopDeliveryBatch> {
    require(runCatching { UUID.fromString(requestId) }.isSuccess) {
        "รหัสคำขอมอบหมายไม่ถูกต้อง"
    }
    require(orderIds.isNotEmpty()) { "กรุณาเลือกออเดอร์อย่างน้อยหนึ่งรายการ" }
    require(orderIds.all { it.isNotBlank() && it == it.trim() }) {
        "รายการออเดอร์มีรหัสว่างหรือมีช่องว่างส่วนเกิน"
    }
    val normalizedOrderIds = orderIds.distinct().sorted()
    return normalizedOrderIds.chunked(MERCHANT_SHOP_DELIVERY_BATCH_LIMIT).mapIndexed { index, chunk ->
        MerchantShopDeliveryBatch(
            requestId = UUID.nameUUIDFromBytes(
                "$requestId:$index".toByteArray(Charsets.UTF_8)
            ).toString(),
            orderIds = chunk
        )
    }
}

/**
 * The persisted fingerprint is also the minimal durable retry payload. It lets
 * an Android process recreated after an ambiguous network result replay the
 * exact same idempotent batch without depending on transient Compose state.
 */
internal fun merchantShopDeliveryRequestPayload(
    fingerprint: String?
): MerchantShopDeliveryRequestPayload? {
    val parts = fingerprint?.split('|', limit = 3) ?: return null
    if (parts.size != 3) return null
    val riderId = parts[0].trim()
    val orderIds = parts[1].split(',').filter { it.isNotBlank() }
    val storeFundedFreeDelivery = when (parts[2]) {
        "true" -> true
        "false" -> false
        else -> return null
    }
    if (riderId.isBlank() || orderIds.isEmpty()) return null
    val payload = MerchantShopDeliveryRequestPayload(
        riderId = riderId,
        orderIds = orderIds,
        storeFundedFreeDelivery = storeFundedFreeDelivery
    )
    return payload.takeIf {
        merchantShopDeliveryRequestFingerprint(
            it.riderId, it.orderIds, it.storeFundedFreeDelivery
        ) == fingerprint
    }
}

internal class MerchantShopDeliveryApi(
    private val http: QueueGoNativeApi = QueueGoNativeApi()
) {
    private suspend fun readAll(path: String, token: String, pageSize: Int = 100): JSONArray {
        val result = JSONArray()
        var offset = 0
        while (true) {
            val page = http.array(http.get("$path&limit=$pageSize&offset=$offset", token))
            for (index in 0 until page.length()) result.put(page.get(index))
            if (page.length() < pageSize) break
            offset += pageSize
        }
        return result
    }

    private suspend fun requireCanonicalShop(auth: NativeAuth, shopId: String) {
        require(shopId.isNotBlank()) { "ไม่พบรหัสร้านที่เลือก" }
        val settings = http.obj(
            http.rpc("qg_shop_delivery_settings", auth.session.accessToken, JSONObject())
        )
        check(merchantShopDeliveryScopeMatches(shopId, settings.optString("shop_id").takeIf { it.isNotBlank() })) {
            "ร้านที่เลือกไม่ตรงกับร้านที่ระบบกำหนดสำหรับการจัดส่ง กรุณาโหลดข้อมูลร้านใหม่"
        }
    }

    suspend fun load(auth: NativeAuth, shop: MerchantShop): MerchantShopDeliveryState {
        val token = auth.session.accessToken
        // Resolve canonical scope before reading any membership or order data.
        val settingsJson = http.obj(http.rpc("qg_shop_delivery_settings", token, JSONObject()))
        check(merchantShopDeliveryScopeMatches(shop.id, settingsJson.optString("shop_id").takeIf { it.isNotBlank() })) {
            "ร้านที่เลือกไม่ตรงกับร้านที่ระบบกำหนดสำหรับการจัดส่ง กรุณาออกจากระบบและเข้าสู่ระบบร้านที่ถูกต้อง"
        }
        val memberRows = http.array(
            http.rpc("qg_shop_rider_memberships", token, JSONObject())
        )
        val riders = buildList {
            for (index in 0 until memberRows.length()) {
                val row = memberRows.optJSONObject(index) ?: continue
                val membershipId = row.textOrNull("membership_id") ?: continue
                val riderId = row.textOrNull("rider_id") ?: continue
                add(
                    MerchantShopRiderMember(
                        membershipId = membershipId,
                        riderId = riderId,
                        name = row.textOrNull("rider_name") ?: "Queue Rider",
                        phone = row.textOrNull("phone"),
                        status = row.optString("status")
                    )
                )
            }
        }

        val readyRows = readAll(
            "orders?select=id,order_number,status,subtotal,delivery_fee,rider_delivery_payout,gp_rate,gp_amount,payment_status" +
                "&shop_id=eq." + http.enc(shop.id) +
                "&order_type=eq.shopping&sales_channel=eq.QUEUEGO_DELIVERY" +
                "&fulfillment_vertical=in.(food,grocery)" +
                "&delivery_assignment_source=eq.central&market_order_id=is.null&route_bundle_id=is.null" +
                "&rider_id=is.null&status=eq.searching_rider&order=created_at.asc,id.asc",
            token
        )
        val readyOrders = buildList {
            for (index in 0 until readyRows.length()) {
                val row = readyRows.optJSONObject(index) ?: continue
                val id = row.textOrNull("id") ?: continue
                val subtotal = row.optDouble("subtotal", 0.0)
                val deliveryFee = row.optDouble("delivery_fee", 0.0)
                add(
                    MerchantShopDeliveryOrder(
                        id = id,
                        number = row.textOrNull("order_number") ?: id.take(8),
                        status = row.optString("status"),
                        subtotal = subtotal,
                        deliveryFee = deliveryFee,
                        riderPayout = row.optDouble("rider_delivery_payout", deliveryFee),
                        gpRate = row.optDouble("gp_rate", 0.0),
                        gpAmount = row.optDouble("gp_amount", 0.0),
                        paymentStatus = row.textOrNull("payment_status") ?: ""
                    )
                )
            }
        }

        val assignedRows = readAll(
            "orders?select=id,order_number,status,rider_id,gp_amount,merchant_delivery_subsidy_amount" +
                "&shop_id=eq." + http.enc(shop.id) +
                "&delivery_assignment_source=eq.merchant" +
                "&status=in.(rider_assigned,preparing,ready,assigned,picked_up,in_progress)" +
                "&order=created_at.desc,id.asc",
            token
        )
        val riderNames = riders.associate { it.riderId to it.name }
        val assignedOrders = buildList {
            for (index in 0 until assignedRows.length()) {
                val row = assignedRows.optJSONObject(index) ?: continue
                val id = row.textOrNull("id") ?: continue
                val riderId = row.textOrNull("rider_id")
                add(
                    MerchantShopAssignedOrder(
                        orderId = id,
                        number = row.textOrNull("order_number") ?: id.take(8),
                        status = row.optString("status"),
                        riderName = riderId?.let { riderNames[it] } ?: "Queue Rider",
                        gpAmount = row.optDouble("gp_amount", 0.0),
                        shopSubsidy = row.optDouble("merchant_delivery_subsidy_amount", 0.0)
                    )
                )
            }
        }

        val maxSubsidyValue = settingsJson.opt("max_subsidy_amount")
        val settings = MerchantShopDeliverySettings(
            enabled = settingsJson.optBoolean("enabled", false),
            minimumOrderAmount = settingsJson.optDouble("minimum_order_amount", 0.0),
            maxSubsidyAmount = if (maxSubsidyValue == null || maxSubsidyValue == JSONObject.NULL) {
                null
            } else {
                settingsJson.optDouble("max_subsidy_amount", 0.0)
            }
        )

        return MerchantShopDeliveryState(
            riders = riders,
            readyOrders = readyOrders,
            assignedOrders = assignedOrders,
            settings = settings,
            batchLimit = MERCHANT_SHOP_DELIVERY_BATCH_LIMIT,
            deliveryEnabled = shop.deliveryEnabled
        )
    }

    suspend fun updateSettings(
        auth: NativeAuth,
        shop: MerchantShop,
        enabled: Boolean,
        minimumOrderAmount: Double,
        maxSubsidyAmount: Double?
    ) {
        require(minimumOrderAmount.isFinite() && minimumOrderAmount in 0.0..999999.99) {
            "ยอดสั่งซื้อขั้นต่ำไม่ถูกต้อง"
        }
        require(maxSubsidyAmount == null || (
            maxSubsidyAmount.isFinite() && maxSubsidyAmount in 0.0..999999.99
        )) { "วงเงินอุดหนุนไม่ถูกต้อง" }
        requireCanonicalShop(auth, shop.id)
        http.rpc(
            "qg_shop_update_delivery_settings",
            auth.session.accessToken,
            JSONObject()
                .put("p_enabled", enabled)
                .put("p_minimum_order_amount", minimumOrderAmount)
                .put("p_max_subsidy_amount", maxSubsidyAmount ?: JSONObject.NULL)
        )
    }

    suspend fun invite(auth: NativeAuth, shop: MerchantShop, phone: String) {
        val rawDigits = phone.filter(Char::isDigit)
        val digits = if (rawDigits.length == 11 && rawDigits.startsWith("66")) {
            "0" + rawDigits.drop(2)
        } else rawDigits
        require(digits.length in 9..10) { "กรุณากรอกเบอร์โทรของบัญชี Queue Rider ให้ครบ" }
        requireCanonicalShop(auth, shop.id)
        http.rpc(
            "qg_shop_invite_rider",
            auth.session.accessToken,
            JSONObject().put("p_phone", digits)
        )
    }

    suspend fun revoke(auth: NativeAuth, shop: MerchantShop, riderId: String) {
        requireCanonicalShop(auth, shop.id)
        http.rpc(
            "qg_shop_revoke_rider",
            auth.session.accessToken,
            JSONObject().put("p_rider_id", riderId)
        )
    }

    suspend fun assign(
        auth: NativeAuth,
        shop: MerchantShop,
        requestId: String,
        riderId: String,
        orderIds: List<String>,
        storeFundedFreeDelivery: Boolean
    ) {
        merchantShopDeliveryBatches(requestId, orderIds).forEach { batch ->
            // Revalidate immediately before every chunk, including receipt replay.
            requireCanonicalShop(auth, shop.id)
            http.rpc(
                "qg_shop_assign_orders",
                auth.session.accessToken,
                JSONObject()
                    .put("p_request_id", batch.requestId)
                    .put("p_rider_id", riderId)
                    .put("p_order_ids", JSONArray(batch.orderIds))
                    .put("p_store_funded_free_delivery", storeFundedFreeDelivery)
            )
        }
    }
}

@Composable
internal fun MerchantShopDeliveryScreen(auth: NativeAuth, shop: MerchantShop) {
    val api = remember { MerchantShopDeliveryApi() }
    val context = LocalContext.current
    val restoredPending = remember(context, auth.user.id, shop.id) {
        readMerchantShopDeliveryPending(context, auth.user.id, shop.id)
    }
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var state by remember(auth.user.id, shop.id) { mutableStateOf<MerchantShopDeliveryState?>(null) }
    var loading by remember(auth.user.id, shop.id) { mutableStateOf(true) }
    var busy by remember(auth.user.id, shop.id) { mutableStateOf(false) }
    var phone by remember(auth.user.id, shop.id) { mutableStateOf("") }
    var selectedRiderId by remember(auth.user.id, shop.id) { mutableStateOf("") }
    var selectedOrderIds by remember(auth.user.id, shop.id) { mutableStateOf<Set<String>>(emptySet()) }
    var storeFundedFreeDelivery by remember(auth.user.id, shop.id) { mutableStateOf(false) }
    var freeDeliveryEnabled by rememberSaveable(auth.user.id, shop.id) { mutableStateOf(false) }
    var freeDeliveryMinimum by rememberSaveable(auth.user.id, shop.id) { mutableStateOf("0") }
    var freeDeliveryMaxSubsidy by rememberSaveable(auth.user.id, shop.id) { mutableStateOf("") }
    var settingsDraftDirty by rememberSaveable(auth.user.id, shop.id) { mutableStateOf(false) }
    var pendingRequestId by remember(auth.user.id, shop.id) { mutableStateOf(restoredPending?.first) }
    var pendingRequestFingerprint by remember(auth.user.id, shop.id) { mutableStateOf(restoredPending?.second) }
    var message by remember(auth.user.id, shop.id) { mutableStateOf<String?>(null) }
    var error by remember(auth.user.id, shop.id) { mutableStateOf<String?>(null) }

    suspend fun refresh() {
        try {
            val loaded = api.load(auth, shop)
            state = loaded
            if (!settingsDraftDirty) {
                freeDeliveryEnabled = loaded.settings.enabled
                freeDeliveryMinimum = loaded.settings.minimumOrderAmount.toString()
                freeDeliveryMaxSubsidy = loaded.settings.maxSubsidyAmount?.toString().orEmpty()
            }
            error = null
            val accepted = state?.riders.orEmpty().firstOrNull { it.status == "accepted" }
            if (selectedRiderId.isBlank() ||
                state?.riders.orEmpty().none { it.riderId == selectedRiderId && it.status == "accepted" }) {
                selectedRiderId = accepted?.riderId.orEmpty()
            }
            val selectableIds = state?.readyOrders.orEmpty()
                .filter { it.selectable && (!storeFundedFreeDelivery || it.paymentCanBeRepriced) }
                .map { it.id }.toSet()
            // Keep the exact original selection while a request receipt is unresolved.
            // Retrying the same idempotency key must replay even if the first attempt
            // already assigned some/all orders before the client lost the response.
            if (pendingRequestId == null) {
                selectedOrderIds = selectedOrderIds.intersect(selectableIds)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Never leave stale shop data or mutation controls usable after a scope failure.
            state = null
            error = e.message ?: "โหลดข้อมูลไรเดอร์ของร้านไม่สำเร็จ"
        } finally {
            loading = false
        }
    }

    LaunchedEffect(auth.user.id, auth.session.accessToken, shop.id, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                if (!busy) refresh()
                delay(15_000)
            }
        }
    }

    fun mutate(successMessage: String, action: suspend () -> Unit) {
        if (busy) return
        if (state == null) {
            error = "ยังยืนยันสิทธิ์ร้านไม่ได้ กรุณาโหลดข้อมูลใหม่ก่อนดำเนินการ"
            return
        }
        busy = true
        message = null
        scope.launch {
            try {
                action()
                refresh()
                message = successMessage
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.message ?: "ดำเนินการไม่สำเร็จ"
            } finally {
                busy = false
            }
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp)) {
        val savedPolicy = state?.settings
        val policyReady = savedPolicy?.enabled == true && freeDeliveryEnabled && !settingsDraftDirty
        val policyMinimum = savedPolicy?.minimumOrderAmount ?: 0.0
        val policyCap = savedPolicy?.maxSubsidyAmount
        val selectedOrders = state?.readyOrders.orEmpty().filter { it.id in selectedOrderIds }
        val freeEligible = selectedOrders.isNotEmpty() && selectedOrders.all { order ->
            order.paymentCanBeRepriced &&
                order.subtotal >= policyMinimum &&
                (policyCap == null || order.riderPayout <= policyCap)
        }
        Text("จัดส่งโดยร้านค้า", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Black)
        Text(
            "ใช้บัญชี Queue Rider เดิม · จำกัดสิทธิ์ตามร้าน · ใช้คิวและระบบนำทางเดิม",
            color = QgMuted,
            style = MaterialTheme.typography.bodySmall
        )
        if (!shop.deliveryEnabled) {
            Spacer(Modifier.height(6.dp))
            Text(
                "ร้านยังไม่ได้เปิด Delivery ใน POS จึงยังเชิญหรือมอบหมายออเดอร์ไม่ได้",
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall
            )
        }
        Spacer(Modifier.height(10.dp))
        message?.takeIf { it.isNotBlank() }?.let { Text(it, color = MaterialTheme.colorScheme.primary) }
        error?.takeIf { it.isNotBlank() }?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (loading && state == null) {
            Text("กำลังโหลดข้อมูลร้านและไรเดอร์…", color = QgMuted)
            return
        }

        Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(Modifier.padding(14.dp)) {
                Text("เชิญไรเดอร์ที่มีบัญชีอยู่แล้ว", fontWeight = FontWeight.Bold)
                Text(
                    "กรอกเบอร์โทรของบัญชี Queue Rider รวมถึงบัญชีไรเดอร์ที่เจ้าของร้านใช้อยู่",
                    color = QgMuted,
                    style = MaterialTheme.typography.bodySmall
                )
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = phone,
                    onValueChange = { phone = it.filter { ch -> ch.isDigit() || ch == '+' || ch == '-' || ch == ' ' }.take(20) },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("เบอร์โทร Queue Rider") },
                    singleLine = true
                )
                Spacer(Modifier.height(8.dp))
                Button(
                    enabled = !busy && shop.deliveryEnabled && phone.filter(Char::isDigit).let { it.length in 9..10 || (it.length == 11 && it.startsWith("66")) },
                    onClick = {
                        mutate("ส่งคำเชิญแล้ว") {
                            api.invite(auth, shop, phone)
                            phone = ""
                        }
                    }
                ) { Text(if (busy) "กำลังดำเนินการ…" else "ส่งคำเชิญ") }
            }
        }

        Spacer(Modifier.height(10.dp))
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp)) {
                Text("ไรเดอร์ของร้าน", fontWeight = FontWeight.Bold)
                if (state?.riders.orEmpty().isEmpty()) {
                    Text("ยังไม่มีคำเชิญหรือไรเดอร์ที่ตอบรับ", color = QgMuted, style = MaterialTheme.typography.bodySmall)
                }
                Text(
                    "ถอนสิทธิ์จะหยุดการมอบหมายงานใหม่ งานที่มอบหมายอยู่แล้วจะยังอยู่ในคิวของไรเดอร์จนส่งสำเร็จ",
                    color = QgMuted,
                    style = MaterialTheme.typography.bodySmall
                )
                state?.riders.orEmpty().forEach { rider ->
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(rider.name, fontWeight = FontWeight.SemiBold)
                            Text(
                                listOfNotNull(rider.phone, merchantShopRiderStatus(rider.status)).joinToString(" · "),
                                color = QgMuted,
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                        if (rider.status == "accepted" || rider.status == "pending") {
                            TextButton(
                                enabled = !busy,
                                onClick = { mutate("ถอนสิทธิ์ร้านแล้ว") { api.revoke(auth, shop, rider.riderId) } }
                            ) { Text("ถอนสิทธิ์") }
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(10.dp))
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp)) {
                Text("นโยบายส่งฟรีของร้าน", fontWeight = FontWeight.Bold)
                Text(
                    "กำหนดยอดขั้นต่ำและเพดานอุดหนุนต่อออเดอร์ ระบบจะตรวจสอบซ้ำที่ Server ก่อนมอบหมาย",
                    color = QgMuted,
                    style = MaterialTheme.typography.bodySmall
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(
                        checked = freeDeliveryEnabled,
                        onCheckedChange = {
                            freeDeliveryEnabled = it
                            settingsDraftDirty = true
                            storeFundedFreeDelivery = false
                        },
                        enabled = !busy && pendingRequestId == null
                    )
                    Text("เปิดใช้งานร้านออกค่าส่งแทนลูกค้า")
                }
                OutlinedTextField(
                    value = freeDeliveryMinimum,
                    onValueChange = {
                        freeDeliveryMinimum = it
                        settingsDraftDirty = true
                        storeFundedFreeDelivery = false
                    },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("ยอดสั่งซื้อขั้นต่ำ (บาท)") },
                    singleLine = true,
                    enabled = !busy && pendingRequestId == null
                )
                OutlinedTextField(
                    value = freeDeliveryMaxSubsidy,
                    onValueChange = {
                        freeDeliveryMaxSubsidy = it
                        settingsDraftDirty = true
                        storeFundedFreeDelivery = false
                    },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("วงเงินอุดหนุนสูงสุดต่อออเดอร์ (บาท)") },
                    placeholder = { Text("เว้นว่าง = ไม่จำกัด") },
                    singleLine = true,
                    enabled = !busy && pendingRequestId == null
                )
                Button(
                    enabled = !busy && pendingRequestId == null,
                    onClick = {
                        val minimum = freeDeliveryMinimum.trim().toDoubleOrNull()
                        val capText = freeDeliveryMaxSubsidy.trim()
                        val cap = if (capText.isBlank()) null else capText.toDoubleOrNull()
                        val capValid = capText.isBlank() ||
                            (cap != null && cap.isFinite() && cap in 0.0..999999.99)
                        if (minimum == null || !minimum.isFinite() ||
                            minimum !in 0.0..999999.99 || !capValid
                        ) {
                            error = "กรุณาตรวจสอบยอดขั้นต่ำและวงเงินอุดหนุน"
                            return@Button
                        }
                        mutate("บันทึกนโยบายส่งฟรีแล้ว") {
                            api.updateSettings(auth, shop, freeDeliveryEnabled, minimum, cap)
                            settingsDraftDirty = false
                            storeFundedFreeDelivery = false
                        }
                    }
                ) { Text("บันทึกนโยบายส่งฟรี") }
                Text(
                    if (savedPolicy?.enabled == true) {
                        "นโยบายที่บันทึกแล้ว: ขั้นต่ำ ฿" +
                            merchantShopDeliveryMoney(savedPolicy.minimumOrderAmount) +
                            " · เพดาน " +
                            (savedPolicy.maxSubsidyAmount?.let { "฿" + merchantShopDeliveryMoney(it) } ?: "ไม่จำกัด")
                    } else {
                        "ยังไม่ได้เปิดใช้นโยบายส่งฟรี ลูกค้าจะยังชำระค่าส่งตามปกติ"
                    },
                    color = QgMuted,
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }

        Spacer(Modifier.height(10.dp))
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp)) {
                Text("มอบหมายออเดอร์เป็นชุด", fontWeight = FontWeight.Bold)
                Text(
                    "เลือกได้ตามกำลังร้าน · ระบบแบ่งคำขออัตโนมัติชุดละไม่เกิน " + (state?.batchLimit ?: MERCHANT_SHOP_DELIVERY_BATCH_LIMIT) + " ออเดอร์",
                    color = QgMuted,
                    style = MaterialTheme.typography.bodySmall
                )
                state?.riders.orEmpty().filter { it.status == "accepted" }.forEach { rider ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(
                            selected = selectedRiderId == rider.riderId,
                            onClick = { selectedRiderId = rider.riderId },
                            enabled = !busy && pendingRequestId == null
                        )
                        Text(rider.name + (rider.phone?.let { " · " + it } ?: ""))
                    }
                }
                if (state?.riders.orEmpty().none { it.status == "accepted" }) {
                    Text("ต้องรอให้ไรเดอร์ตอบรับคำเชิญก่อน", color = QgMuted, style = MaterialTheme.typography.bodySmall)
                }

                Spacer(Modifier.height(8.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(
                        checked = storeFundedFreeDelivery,
                        onCheckedChange = { checked ->
                            storeFundedFreeDelivery = checked
                            if (checked) {
                                val eligible = state?.readyOrders.orEmpty()
                                    .filter {
                                        it.selectable &&
                                            it.paymentCanBeRepriced &&
                                            it.subtotal >= policyMinimum &&
                                            (policyCap == null || it.riderPayout <= policyCap)
                                    }
                                    .map { it.id }.toSet()
                                selectedOrderIds = selectedOrderIds.intersect(eligible)
                            }
                        },
                        enabled = !busy && pendingRequestId == null && policyReady && selectedOrderIds.isNotEmpty()
                    )
                    Column(Modifier.weight(1f)) {
                        Text("ร้านสนับสนุนค่าส่ง ลูกค้าจ่ายค่าส่ง 0 บาท", fontWeight = FontWeight.SemiBold)
                        Text(
                            if (policyReady) {
                                "ขั้นต่ำ ฿" + merchantShopDeliveryMoney(policyMinimum) +
                                    " · เพดานอุดหนุน " +
                                    (policyCap?.let { "฿" + merchantShopDeliveryMoney(it) } ?: "ไม่จำกัด") +
                                    " · ใช้ได้ก่อนชำระเงินเท่านั้น"
                            } else {
                                "ต้องเปิดและบันทึกนโยบายส่งฟรีก่อน · ระบบคงค่าตอบแทนไรเดอร์เดิม"
                            },
                            color = QgMuted,
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                }

                state?.readyOrders.orEmpty().forEach { order ->
                    val eligible = order.selectable && (
                        !storeFundedFreeDelivery ||
                            (policyReady && order.paymentCanBeRepriced &&
                                order.subtotal >= policyMinimum &&
                                (policyCap == null || order.riderPayout <= policyCap))
                    )
                    Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(
                            checked = order.id in selectedOrderIds,
                            onCheckedChange = { checked ->
                                selectedOrderIds = if (checked) {
                                    selectedOrderIds + order.id
                                } else selectedOrderIds - order.id
                            },
                            enabled = !busy && pendingRequestId == null && eligible
                        )
                        Column(Modifier.weight(1f)) {
                            Text("ออเดอร์ " + order.number, fontWeight = FontWeight.SemiBold)
                            Text(
                                "ยอดสินค้า ฿" + merchantShopDeliveryMoney(order.subtotal) +
                                    " · GP 10% ฿" + merchantShopDeliveryMoney(order.gpAmount),
                                color = QgMuted,
                                style = MaterialTheme.typography.bodySmall
                            )
                            Text(
                                if (storeFundedFreeDelivery) {
                                    "ลูกค้าค่าส่ง ฿0 · ร้านสนับสนุนไรเดอร์ ฿" + merchantShopDeliveryMoney(order.riderPayout)
                                } else {
                                    "ลูกค้าค่าส่ง ฿" + merchantShopDeliveryMoney(order.deliveryFee) +
                                        " · ค่าตอบแทนไรเดอร์ ฿" + merchantShopDeliveryMoney(order.riderPayout)
                                },
                                color = MaterialTheme.colorScheme.primary,
                                style = MaterialTheme.typography.bodySmall
                            )
                            if (!order.gpSnapshotValid) {
                                Text("GP ของออเดอร์นี้ไม่ตรง snapshot 10% จึงมอบหมายไม่ได้", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                            } else if (storeFundedFreeDelivery && !order.paymentCanBeRepriced) {
                                Text("ออเดอร์ชำระแล้ว จึงไม่สามารถเปลี่ยนค่าส่งเป็นฟรีได้", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                            } else if (storeFundedFreeDelivery && order.subtotal < policyMinimum) {
                                Text("ยอดสินค้าไม่ถึงยอดขั้นต่ำของนโยบายส่งฟรี", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                            } else if (storeFundedFreeDelivery && policyCap != null && order.riderPayout > policyCap) {
                                Text("ค่าตอบแทนไรเดอร์เกินเพดานอุดหนุนต่อออเดอร์", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                            } else if (storeFundedFreeDelivery && !policyReady) {
                                Text("กรุณาบันทึกนโยบายส่งฟรีก่อนมอบหมาย", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
                if (state?.readyOrders.orEmpty().isEmpty()) {
                    Text(
                        "ยังไม่มีออเดอร์ QueueGo Delivery ที่รอรับไรเดอร์และผ่านเงื่อนไข GP",
                        color = QgMuted,
                        style = MaterialTheme.typography.bodySmall
                    )
                }

                val pendingPayload = merchantShopDeliveryRequestPayload(pendingRequestFingerprint)
                val hasPendingRequest = pendingRequestId != null
                val canSubmitBatch = if (hasPendingRequest) {
                    // A replay is authorized by the existing receipt and must not
                    // depend on current POS/settings/rider controls being unchanged.
                    pendingPayload != null
                } else {
                    shop.deliveryEnabled && selectedRiderId.isNotBlank() &&
                        selectedOrderIds.isNotEmpty() &&
                        (!storeFundedFreeDelivery || (policyReady && freeEligible))
                }
                if (hasPendingRequest) {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        if (pendingPayload != null) {
                            "มีคำขอมอบหมายเดิม ${pendingPayload.orderIds.size} ออเดอร์ที่ยังไม่ได้รับการยืนยัน " +
                                "กดปุ่มด้านล่างเพื่อส่งคำขอเดิมซ้ำด้วยรหัสเดิม ระบบจะคืนผลเดิมหากบันทึกสำเร็จแล้ว"
                        } else {
                            "ข้อมูลคำขอมอบหมายเดิมไม่สมบูรณ์ จึงปิดการส่งคำขอใหม่เพื่อป้องกันการมอบหมายซ้ำ"
                        },
                        color = if (pendingPayload != null) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall
                    )
                }
                Spacer(Modifier.height(8.dp))
                Button(
                    enabled = !busy && canSubmitBatch,
                    onClick = {
                        val existingRequestId = pendingRequestId
                        val payload = if (existingRequestId != null) {
                            pendingPayload ?: run {
                                error = "ไม่สามารถกู้คืนข้อมูลคำขอเดิมได้ กรุณาให้ QA ตรวจสอบก่อนส่งคำขอใหม่"
                                return@Button
                            }
                        } else {
                            val ids = selectedOrderIds.sorted()
                            if (selectedRiderId.isBlank() || ids.isEmpty()) {
                                error = "กรุณาเลือกไรเดอร์และออเดอร์ก่อนมอบหมาย"
                                return@Button
                            }
                            MerchantShopDeliveryRequestPayload(
                                riderId = selectedRiderId,
                                orderIds = ids,
                                storeFundedFreeDelivery = storeFundedFreeDelivery
                            )
                        }
                        val fingerprint = existingRequestId?.let { pendingRequestFingerprint }
                            ?: merchantShopDeliveryRequestFingerprint(
                                payload.riderId, payload.orderIds, payload.storeFundedFreeDelivery
                            )
                        val requestId = existingRequestId ?: UUID.randomUUID().toString()
                        if (existingRequestId == null) {
                            persistMerchantShopDeliveryPending(context, auth.user.id, shop.id, requestId, fingerprint!!)
                            pendingRequestId = requestId
                            pendingRequestFingerprint = fingerprint
                        }
                        mutate("มอบหมาย " + payload.orderIds.size + " ออเดอร์แล้ว · GP แยกรายออเดอร์") {
                            api.assign(
                                auth,
                                shop,
                                requestId,
                                payload.riderId,
                                payload.orderIds,
                                payload.storeFundedFreeDelivery
                            )
                            if (pendingRequestId == requestId) {
                                clearMerchantShopDeliveryPending(context, auth.user.id, shop.id)
                                pendingRequestId = null
                                pendingRequestFingerprint = null
                            }
                            selectedOrderIds = emptySet()
                        }
                    }
                ) {
                    Text(
                        if (hasPendingRequest) {
                            "ลองยืนยันคำขอเดิม (${pendingPayload?.orderIds?.size ?: 0} ออเดอร์)"
                        } else {
                            "มอบหมาย " + selectedOrderIds.size + " ออเดอร์"
                        }
                    )
                }
                Text(
                    "GP 10% ใช้ snapshot เดิมของแต่ละออเดอร์ ไม่รวมยอดเป็นก้อนเดียว · ไม่มีการชำระเงินจริง",
                    color = QgMuted,
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }

        Spacer(Modifier.height(10.dp))
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp)) {
                Text("งานที่ร้านมอบหมายแล้ว", fontWeight = FontWeight.Bold)
                if (state?.assignedOrders.orEmpty().isEmpty()) {
                    Text("ยังไม่มีงานที่ร้านมอบหมาย", color = QgMuted, style = MaterialTheme.typography.bodySmall)
                }
                state?.assignedOrders.orEmpty().forEach { order ->
                    Column(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                        Text("ออเดอร์ " + order.number + " · " + order.riderName, fontWeight = FontWeight.SemiBold)
                        Text(
                            order.status + " · GP ฿" + merchantShopDeliveryMoney(order.gpAmount) +
                                " · ร้านสนับสนุนค่าส่ง ฿" + merchantShopDeliveryMoney(order.shopSubsidy),
                            color = QgMuted,
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                }
                Text(
                    "สถานะจัดส่งและการนำทางยังใช้ Queue Rider เดิม งานส่วนกลางไม่ถูกย้ายหรือรวมกับคิวของร้าน",
                    color = QgMuted,
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }
    }
}

private fun JSONObject.textOrNull(key: String): String? =
    optString(key).takeIf { it.isNotBlank() && it != "null" }

private fun merchantShopRiderStatus(status: String): String = when (status) {
    "accepted" -> "ตอบรับแล้ว"
    "pending" -> "รอตอบรับ"
    "rejected" -> "ปฏิเสธ"
    "revoked" -> "ถอนสิทธิ์แล้ว"
    else -> status
}

private fun merchantShopDeliveryMoney(amount: Double): String =
    String.format(Locale.US, "%.2f", amount)
