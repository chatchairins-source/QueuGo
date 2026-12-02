package com.queuego.merchant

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

internal data class MerchantShopRiderCapacity(
    val riderId: String,
    val activeOrderCount: Int,
    val maxActiveOrders: Int,
    val remainingCapacity: Int,
    val hasActiveOtherWork: Boolean,
    val maxBatchOrders: Int
) {
    fun canAccept(orderCount: Int): Boolean =
        orderCount > 0 && !hasActiveOtherWork && orderCount <= remainingCapacity

    val canAcceptMore: Boolean
        get() = canAccept(1)
}

internal fun merchantShopRiderCapacityFromValues(
    riderId: String,
    activeOrderCount: Int,
    maxActiveOrders: Int,
    remainingCapacity: Int,
    hasActiveOtherWork: Boolean,
    maxBatchOrders: Int
): MerchantShopRiderCapacity {
    require(riderId.isNotBlank()) { "Rider capacity response has no Rider identity" }
    require(activeOrderCount >= 0) { "Rider active-order count is invalid" }
    require(maxActiveOrders >= 1) { "Rider active-order limit is invalid" }
    require(maxBatchOrders in 1..500) { "Rider batch limit is invalid" }
    val expectedRemaining = if (hasActiveOtherWork) {
        0
    } else {
        (maxActiveOrders - activeOrderCount).coerceAtLeast(0)
    }
    require(remainingCapacity == expectedRemaining) {
        "Rider capacity response is inconsistent"
    }
    return MerchantShopRiderCapacity(
        riderId = riderId,
        activeOrderCount = activeOrderCount,
        maxActiveOrders = maxActiveOrders,
        remainingCapacity = remainingCapacity,
        hasActiveOtherWork = hasActiveOtherWork,
        maxBatchOrders = maxBatchOrders
    )
}

internal data class MerchantShopDeliveryState(
    val riders: List<MerchantShopRiderMember>,
    val readyOrders: List<MerchantShopDeliveryOrder>,
    val assignedOrders: List<MerchantShopAssignedOrder>,
    val settings: MerchantShopDeliverySettings = MerchantShopDeliverySettings(false, 0.0, null),
    val deliveryEnabled: Boolean
)

/**
 * A Merchant session can own more than one shop profile. Until the backend
 * RPCs resolve the same current shop as MerchantApi.loadShop(), fail closed
 * rather than mixing one shop's roster/settings with another shop's orders.
 */
internal fun merchantShopDeliveryScopeMatches(selectedShopId: String, resolvedShopId: String?): Boolean =
    selectedShopId.isNotBlank() && resolvedShopId?.trim() == selectedShopId.trim()

/** Normalize Thai local or +66 Rider phone input to the backend's local digit format. */
internal fun normalizeShopRiderInvitePhone(phone: String): String {
    val input = phone.trim()
    require(input.isNotEmpty()) { "กรุณากรอกเบอร์โทรของบัญชี Queue Rider ให้ครบ" }
    require(input.all { it.isDigit() || it == '+' || it == '-' || it == ' ' }) {
        "รูปแบบเบอร์โทรไม่ถูกต้อง"
    }
    require(input.count { it == '+' } <= 1 && ( '+' !in input || input.startsWith('+') )) {
        "ตำแหน่งรหัสประเทศไม่ถูกต้อง"
    }

    // Convert Thai and other Unicode decimal digits to ASCII before interpreting
    // the country prefix. Thai local input and E.164-style +66 / 0066 input
    // both resolve to the backend's canonical leading-zero representation.
    val rawDigits = buildString {
        input.forEach { character ->
            character.digitToIntOrNull()?.let { digit -> append(('0'.code + digit).toChar()) }
        }
    }
    val hasInternationalPrefix = rawDigits.startsWith("0066") || rawDigits.startsWith("66")
    val nationalDigits = when {
        rawDigits.startsWith("0066") -> rawDigits.drop(4)
        rawDigits.startsWith("66") -> rawDigits.drop(2)
        else -> rawDigits
    }
    val localDigits = if (hasInternationalPrefix && !nationalDigits.startsWith('0')) {
        "0$nationalDigits"
    } else {
        nationalDigits
    }

    val validMobile = localDigits.length == 10 &&
        localDigits.startsWith('0') && localDigits[1] in "689"
    val validLandline = localDigits.length == 9 &&
        localDigits.startsWith('0') && localDigits[1] in "23457"
    require(validMobile || validLandline) {
        "กรุณากรอกเบอร์มือถือหรือโทรศัพท์พื้นฐานของไทยให้ถูกต้อง"
    }
    return localDigits
}

/** Keep the Compose invite-button guard aligned with the canonical Unicode-aware normalizer. */
internal fun isValidShopRiderInvitePhoneInput(phone: String): Boolean {
    if (phone.isBlank() || phone.any { !it.isDigit() && it != '+' && it != '-' && it != ' ' }) {
        return false
    }
    return runCatching { normalizeShopRiderInvitePhone(phone) }.isSuccess
}

internal class MerchantShopDeliveryScopeMismatchException :
    IllegalStateException("ขอบเขตจัดส่งของร้านไม่ตรงกับร้านที่เปิดอยู่ ระบบปิดการดำเนินการเพื่อป้องกันการข้ามร้าน")

internal fun merchantShopDeliveryRequestFingerprint(
    riderId: String,
    orderIds: List<String>,
    storeFundedFreeDelivery: Boolean,
    maxBatchOrders: Int = 500
): String = buildString {
    require(maxBatchOrders in 1..500) { "ขีดจำกัดต่อคำขอไม่ถูกต้อง" }
    append(riderId.trim())
    append('|')
    append(orderIds.distinct().sorted().joinToString(","))
    append('|')
    append(storeFundedFreeDelivery)
    append('|')
    append(maxBatchOrders)
}

internal data class MerchantShopDeliveryRequestPayload(
    val riderId: String,
    val orderIds: List<String>,
    val storeFundedFreeDelivery: Boolean,
    val maxBatchOrders: Int = 500
)

internal data class MerchantShopDeliveryBatch(
    val requestId: String,
    val orderIds: List<String>
)

/**
 * Each transport chunk receives a deterministic receipt ID derived from the
 * parent request. The server-configured chunk size is persisted with the
 * retry payload so process recreation replays identical receipt boundaries.
 */
internal fun merchantShopDeliveryBatches(
    requestId: String,
    orderIds: List<String>,
    maxBatchOrders: Int = 500
): List<MerchantShopDeliveryBatch> {
    require(runCatching { UUID.fromString(requestId) }.isSuccess) {
        "รหัสคำขอมอบหมายไม่ถูกต้อง"
    }
    require(maxBatchOrders in 1..500) { "ขีดจำกัดต่อคำขอไม่ถูกต้อง" }
    val normalizedOrderIds = orderIds.distinct().sorted()
    require(normalizedOrderIds.isNotEmpty()) { "กรุณาเลือกออเดอร์อย่างน้อยหนึ่งรายการ" }
    return normalizedOrderIds.chunked(maxBatchOrders).mapIndexed { index, chunk ->
        MerchantShopDeliveryBatch(
            requestId = UUID.nameUUIDFromBytes(
                "$requestId:$index".toByteArray(Charsets.UTF_8)
            ).toString(),
            orderIds = chunk
        )
    }
}

/**
 * The persisted fingerprint is also the minimal durable retry payload. Older
 * three-part fingerprints remain readable and retain their original 500-order
 * transport chunk size; new requests persist the authoritative server limit.
 */
internal fun merchantShopDeliveryRequestPayload(
    fingerprint: String?
): MerchantShopDeliveryRequestPayload? {
    val parts = fingerprint?.split('|', limit = 4) ?: return null
    if (parts.size !in 3..4) return null
    val riderId = parts[0].trim()
    val orderIds = parts[1].split(',').filter { it.isNotBlank() }
    val storeFundedFreeDelivery = when (parts[2]) {
        "true" -> true
        "false" -> false
        else -> return null
    }
    val maxBatchOrders = if (parts.size == 4) {
        parts[3].toIntOrNull() ?: return null
    } else {
        500
    }
    if (riderId.isBlank() || orderIds.isEmpty() || maxBatchOrders !in 1..500) return null
    val normalizedOrderIds = orderIds.distinct().sorted()
    val expectedFingerprint = if (parts.size == 3) {
        listOf(riderId, normalizedOrderIds.joinToString(","), storeFundedFreeDelivery.toString())
            .joinToString("|")
    } else {
        merchantShopDeliveryRequestFingerprint(
            riderId, normalizedOrderIds, storeFundedFreeDelivery, maxBatchOrders
        )
    }
    if (expectedFingerprint != fingerprint) return null
    return MerchantShopDeliveryRequestPayload(
        riderId = riderId,
        orderIds = normalizedOrderIds,
        storeFundedFreeDelivery = storeFundedFreeDelivery,
        maxBatchOrders = maxBatchOrders
    )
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

    private suspend fun assertShopScope(auth: NativeAuth, shopId: String): JSONObject {
        require(shopId.isNotBlank()) { "ไม่พบรหัสร้านที่กำลังเปิดอยู่" }
        val settings = http.obj(
            http.rpc("qg_shop_delivery_settings", auth.session.accessToken, JSONObject())
        )
        val resolvedShopId = settings.textOrNull("shop_id")
        if (!merchantShopDeliveryScopeMatches(shopId, resolvedShopId)) {
            throw MerchantShopDeliveryScopeMismatchException()
        }
        return settings
    }

    suspend fun load(auth: NativeAuth, shop: MerchantShop): MerchantShopDeliveryState {
        val token = auth.session.accessToken
        val settingsJson = assertShopScope(auth, shop.id)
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
            deliveryEnabled = shop.deliveryEnabled
        )
    }

    suspend fun loadRiderCapacity(auth: NativeAuth, shopId: String, riderId: String): MerchantShopRiderCapacity {
        assertShopScope(auth, shopId)
        val token = auth.session.accessToken
        val response = http.obj(
            http.rpc(
                "qg_shop_rider_capacity",
                token,
                JSONObject().put("p_rider_id", riderId)
            )
        )
        val returnedRiderId = response.optString("rider_id")
        require(returnedRiderId == riderId) { "ข้อมูลคิวไรเดอร์ไม่ตรงกับบัญชีที่เลือก" }
        require(response.has("has_active_other_work")) { "ข้อมูลคิวไรเดอร์ไม่ครบ" }
        return merchantShopRiderCapacityFromValues(
            riderId = returnedRiderId,
            activeOrderCount = response.optInt("active_order_count", -1),
            maxActiveOrders = response.optInt("max_active_orders", 0),
            remainingCapacity = response.optInt("remaining_capacity", -1),
            hasActiveOtherWork = response.optBoolean("has_active_other_work"),
            maxBatchOrders = response.optInt("max_batch_orders", 0)
        )
    }

    suspend fun updateSettings(
        auth: NativeAuth,
        shopId: String,
        enabled: Boolean,
        minimumOrderAmount: Double,
        maxSubsidyAmount: Double?
    ) {
        assertShopScope(auth, shopId)
        require(minimumOrderAmount.isFinite() && minimumOrderAmount in 0.0..999999.99) {
            "ยอดสั่งซื้อขั้นต่ำไม่ถูกต้อง"
        }
        require(maxSubsidyAmount == null || (
            maxSubsidyAmount.isFinite() && maxSubsidyAmount in 0.0..999999.99
        )) { "วงเงินอุดหนุนไม่ถูกต้อง" }
        http.rpc(
            "qg_shop_update_delivery_settings",
            auth.session.accessToken,
            JSONObject()
                .put("p_enabled", enabled)
                .put("p_minimum_order_amount", minimumOrderAmount)
                .put("p_max_subsidy_amount", maxSubsidyAmount ?: JSONObject.NULL)
        )
    }

    suspend fun invite(auth: NativeAuth, shopId: String, phone: String) {
        assertShopScope(auth, shopId)
        val digits = normalizeShopRiderInvitePhone(phone)
        http.rpc(
            "qg_shop_invite_rider",
            auth.session.accessToken,
            JSONObject().put("p_phone", digits)
        )
    }

    suspend fun revoke(auth: NativeAuth, shopId: String, riderId: String) {
        assertShopScope(auth, shopId)
        http.rpc(
            "qg_shop_revoke_rider",
            auth.session.accessToken,
            JSONObject().put("p_rider_id", riderId)
        )
    }

    suspend fun assign(
        auth: NativeAuth,
        shopId: String,
        requestId: String,
        riderId: String,
        orderIds: List<String>,
        storeFundedFreeDelivery: Boolean,
        maxBatchOrders: Int = 500
    ) {
        merchantShopDeliveryBatches(requestId, orderIds, maxBatchOrders).forEach { batch ->
            assertShopScope(auth, shopId)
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
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var state by remember(auth.user.id, shop.id) { mutableStateOf<MerchantShopDeliveryState?>(null) }
    var scopeReady by remember(auth.user.id, shop.id) { mutableStateOf(false) }
    var loading by remember(auth.user.id, shop.id) { mutableStateOf(true) }
    var busy by remember(auth.user.id, shop.id) { mutableStateOf(false) }
    var phone by remember(auth.user.id, shop.id) { mutableStateOf("") }
    var selectedRiderId by remember(auth.user.id, shop.id) { mutableStateOf("") }
    var riderCapacity by remember(auth.user.id, shop.id) { mutableStateOf<MerchantShopRiderCapacity?>(null) }
    var capacityLoading by remember(auth.user.id, shop.id) { mutableStateOf(false) }
    var capacityError by remember(auth.user.id, shop.id) { mutableStateOf<String?>(null) }
    var capacityRefresh by remember(auth.user.id, shop.id) { mutableStateOf(0) }
    var selectedOrderIds by remember(auth.user.id, shop.id) { mutableStateOf<Set<String>>(emptySet()) }
    var storeFundedFreeDelivery by remember(auth.user.id, shop.id) { mutableStateOf(false) }
    var freeDeliveryEnabled by rememberSaveable(auth.user.id, shop.id) { mutableStateOf(false) }
    var freeDeliveryMinimum by rememberSaveable(auth.user.id, shop.id) { mutableStateOf("0") }
    var freeDeliveryMaxSubsidy by rememberSaveable(auth.user.id, shop.id) { mutableStateOf("") }
    var settingsDraftDirty by rememberSaveable(auth.user.id, shop.id) { mutableStateOf(false) }
    var pendingRequestId by rememberSaveable(auth.user.id, shop.id) { mutableStateOf<String?>(null) }
    var pendingRequestFingerprint by rememberSaveable(auth.user.id, shop.id) { mutableStateOf<String?>(null) }
    var message by remember(auth.user.id, shop.id) { mutableStateOf<String?>(null) }
    var error by remember(auth.user.id, shop.id) { mutableStateOf<String?>(null) }

    suspend fun refresh() {
        try {
            val loaded = api.load(auth, shop)
            state = loaded
            scopeReady = true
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
            capacityRefresh += 1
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
            state = null
            scopeReady = false
            if (pendingRequestId == null) selectedOrderIds = emptySet()
            riderCapacity = null
            capacityError = e.message ?: "โหลดข้อมูลคิวไรเดอร์ไม่สำเร็จ"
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

    val selectedRiderStatus = state?.riders?.firstOrNull { it.riderId == selectedRiderId }?.status
    LaunchedEffect(
        auth.user.id,
        auth.session.accessToken,
        shop.id,
        selectedRiderId,
        selectedRiderStatus,
        scopeReady,
        capacityRefresh
    ) {
        if (!scopeReady || selectedRiderId.isBlank() || selectedRiderStatus != "accepted") {
            riderCapacity = null
            capacityError = null
            capacityLoading = false
            return@LaunchedEffect
        }
        val riderId = selectedRiderId
        riderCapacity = null
        capacityLoading = true
        capacityError = null
        try {
            val loadedCapacity = api.loadRiderCapacity(auth, shop.id, riderId)
            if (selectedRiderId == riderId) riderCapacity = loadedCapacity
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is MerchantShopDeliveryScopeMismatchException) {
                state = null
                scopeReady = false
                riderCapacity = null
                if (pendingRequestId == null) selectedOrderIds = emptySet()
            }
            if (selectedRiderId == riderId) {
                capacityError = e.message ?: "ตรวจสอบคิวไรเดอร์ไม่สำเร็จ"
            }
        } finally {
            if (selectedRiderId == riderId) capacityLoading = false
        }
    }

    fun mutate(successMessage: String, action: suspend () -> Unit) {
        if (busy || !scopeReady) return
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
                if (e is MerchantShopDeliveryScopeMismatchException) {
                    state = null
                    scopeReady = false
                    riderCapacity = null
                    if (pendingRequestId == null) selectedOrderIds = emptySet()
                }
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
        val selectedCapacity = riderCapacity?.takeIf { it.riderId == selectedRiderId }
        val capacityAllowsBatch = selectedCapacity?.canAccept(selectedOrderIds.size) == true
        val capacityAllowsAnotherOrder = selectedCapacity?.canAccept(selectedOrderIds.size + 1) == true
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
                    singleLine = true,
                    enabled = !busy && scopeReady
                )
                Spacer(Modifier.height(8.dp))
                Button(
                    enabled = !busy && scopeReady && shop.deliveryEnabled && isValidShopRiderInvitePhoneInput(phone),
                    onClick = {
                        mutate("ส่งคำเชิญแล้ว") {
                            api.invite(auth, shop.id, phone)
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
                                enabled = !busy && scopeReady,
                                onClick = { mutate("ถอนสิทธิ์ร้านแล้ว") { api.revoke(auth, shop.id, rider.riderId) } }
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
                        enabled = !busy && scopeReady && pendingRequestId == null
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
                    enabled = !busy && scopeReady && pendingRequestId == null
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
                    enabled = !busy && scopeReady && pendingRequestId == null
                )
                Button(
                    enabled = !busy && scopeReady && pendingRequestId == null,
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
                            api.updateSettings(auth, shop.id, freeDeliveryEnabled, minimum, cap)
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
                    "เลือกออเดอร์ได้ตามคิวว่างของไรเดอร์ · ระบบแบ่งคำขอตามขีดจำกัดที่เซิร์ฟเวอร์กำหนด",
                    color = QgMuted,
                    style = MaterialTheme.typography.bodySmall
                )
                state?.riders.orEmpty().filter { it.status == "accepted" }.forEach { rider ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(
                            selected = selectedRiderId == rider.riderId,
                            onClick = {
                                if (selectedRiderId != rider.riderId) {
                                    selectedRiderId = rider.riderId
                                    selectedOrderIds = emptySet()
                                }
                            },
                            enabled = !busy && scopeReady && pendingRequestId == null
                        )
                        Text(rider.name + (rider.phone?.let { " · " + it } ?: ""))
                    }
                }
                if (state?.riders.orEmpty().none { it.status == "accepted" }) {
                    Text("ต้องรอให้ไรเดอร์ตอบรับคำเชิญก่อน", color = QgMuted, style = MaterialTheme.typography.bodySmall)
                }
                when {
                    selectedRiderId.isBlank() -> Text(
                        "เลือกไรเดอร์ที่ตอบรับแล้วเพื่อดูจำนวนงานที่รับเพิ่มได้",
                        color = QgMuted,
                        style = MaterialTheme.typography.bodySmall
                    )
                    capacityLoading -> Text(
                        "กำลังตรวจสอบคิวและกำลังรับงานของไรเดอร์…",
                        color = QgMuted,
                        style = MaterialTheme.typography.bodySmall
                    )
                    capacityError != null -> Column {
                        Text(
                            "ตรวจสอบคิวไม่สำเร็จ: " + capacityError + " · ปิดการมอบหมายไว้จนกว่าจะตรวจสอบได้",
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall
                        )
                        TextButton(
                            onClick = { capacityRefresh += 1 },
                            enabled = !busy && scopeReady && !capacityLoading
                        ) {
                            Text("ลองตรวจสอบคิวอีกครั้ง")
                        }
                    }
                    selectedCapacity?.hasActiveOtherWork == true -> Text(
                        "ไรเดอร์มีงานจากระบบจัดส่งกลางหรือร้านอื่นอยู่ จึงยังรับงานจากร้านนี้เพิ่มไม่ได้",
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall
                    )
                    selectedCapacity != null -> Column {
                        Text(
                            "คิวร้านนี้ " + selectedCapacity.activeOrderCount + "/" + selectedCapacity.maxActiveOrders +
                                " งาน · รับเพิ่มได้ " + selectedCapacity.remainingCapacity +
                                " งาน · แบ่งคำขอไม่เกิน " + selectedCapacity.maxBatchOrders + " ออเดอร์/คำขอ",
                            color = QgMuted,
                            style = MaterialTheme.typography.bodySmall
                        )
                        TextButton(
                            onClick = { capacityRefresh += 1 },
                            enabled = !busy && scopeReady && !capacityLoading
                        ) {
                            Text("รีเฟรชคิวไรเดอร์")
                        }
                    }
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
                        enabled = !busy && scopeReady && pendingRequestId == null && policyReady && selectedOrderIds.isNotEmpty()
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
                            enabled = !busy && scopeReady && pendingRequestId == null && eligible &&
                                (order.id in selectedOrderIds || capacityAllowsAnotherOrder)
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
                        selectedOrderIds.isNotEmpty() && capacityAllowsBatch &&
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
                    enabled = !busy && scopeReady && canSubmitBatch,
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
                                storeFundedFreeDelivery = storeFundedFreeDelivery,
                                maxBatchOrders = selectedCapacity?.maxBatchOrders ?: 500
                            )
                        }
                        val requestId = existingRequestId ?: UUID.randomUUID().toString().also { id ->
                            pendingRequestId = id
                            pendingRequestFingerprint = merchantShopDeliveryRequestFingerprint(
                                payload.riderId,
                                payload.orderIds,
                                payload.storeFundedFreeDelivery,
                                payload.maxBatchOrders
                            )
                        }
                        mutate("มอบหมาย " + payload.orderIds.size + " ออเดอร์แล้ว · GP แยกรายออเดอร์") {
                            api.assign(
                                auth,
                                shop.id,
                                requestId,
                                payload.riderId,
                                payload.orderIds,
                                payload.storeFundedFreeDelivery,
                                payload.maxBatchOrders
                            )
                            if (pendingRequestId == requestId) {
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
