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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.queuego.shared.NativeAuth
import com.queuego.shared.QgMuted
import com.queuego.shared.QueueGoNativeApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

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
    val riderPayout: Double,
    val deliveryFee: Double
)

internal data class MerchantShopAssignedOrder(
    val orderId: String,
    val number: String,
    val status: String,
    val riderName: String,
    val gpAmount: Double,
    val shopSubsidy: Double
)

internal data class MerchantShopDeliveryState(
    val riders: List<MerchantShopRiderMember>,
    val readyOrders: List<MerchantShopDeliveryOrder>,
    val assignedOrders: List<MerchantShopAssignedOrder>,
    val batchLimit: Int = 20,
    val deliveryEnabled: Boolean = false
)

internal class MerchantShopDeliveryApi(
    private val http: QueueGoNativeApi = QueueGoNativeApi()
) {
    suspend fun load(auth: NativeAuth): MerchantShopDeliveryState {
        val raw = http.rpc("queuego_shop_delivery_state", auth.session.accessToken, JSONObject())
        val root = when (raw) {
            is JSONObject -> raw
            is JSONArray -> raw.optJSONObject(0) ?: JSONObject()
            else -> JSONObject()
        }
        val ridersRaw = root.optJSONArray("riders") ?: JSONArray()
        val riders = buildList {
            for (i in 0 until ridersRaw.length()) {
                val row = ridersRaw.optJSONObject(i) ?: continue
                val id = row.optString("membership_id").ifBlank { row.optString("id") }
                val riderId = row.optString("rider_id")
                if (id.isBlank() || riderId.isBlank()) continue
                add(MerchantShopRiderMember(
                    membershipId = id,
                    riderId = riderId,
                    name = row.optString("rider_name").ifBlank { "Queue Rider" },
                    phone = row.optString("phone").takeIf { it.isNotBlank() && it != "null" },
                    status = row.optString("status")
                ))
            }
        }
        val ordersRaw = root.optJSONArray("orders") ?: JSONArray()
        val readyOrders = buildList {
            for (i in 0 until ordersRaw.length()) {
                val row = ordersRaw.optJSONObject(i) ?: continue
                val id = row.optString("order_id").ifBlank { row.optString("id") }
                if (id.isBlank()) continue
                add(MerchantShopDeliveryOrder(
                    id = id,
                    number = row.optString("order_number").ifBlank { id.take(8) },
                    status = row.optString("status"),
                    subtotal = row.optDouble("subtotal", 0.0),
                    riderPayout = row.optDouble("rider_delivery_payout", 0.0),
                    deliveryFee = row.optDouble("delivery_fee", 0.0)
                ))
            }
        }
        val assignedRaw = root.optJSONArray("assigned_orders") ?: JSONArray()
        val assigned = buildList {
            for (i in 0 until assignedRaw.length()) {
                val row = assignedRaw.optJSONObject(i) ?: continue
                val id = row.optString("order_id").ifBlank { row.optString("id") }
                if (id.isBlank()) continue
                add(MerchantShopAssignedOrder(
                    orderId = id,
                    number = row.optString("order_number").ifBlank { id.take(8) },
                    status = row.optString("status"),
                    riderName = row.optString("rider_name").ifBlank { "Queue Rider" },
                    gpAmount = row.optDouble("gp_amount", 0.0),
                    shopSubsidy = row.optDouble("shop_delivery_subsidy", 0.0)
                ))
            }
        }
        return MerchantShopDeliveryState(
            riders = riders,
            readyOrders = readyOrders,
            assignedOrders = assigned,
            batchLimit = root.optInt("batch_limit", 20).coerceIn(1, 20),
            deliveryEnabled = root.optBoolean("delivery_enabled", false)
        )
    }

    suspend fun invite(auth: NativeAuth, phone: String) {
        val rawDigits = phone.filter(Char::isDigit)
        val digits = if (rawDigits.length == 11 && rawDigits.startsWith("66")) "0" + rawDigits.drop(2) else rawDigits
        require(digits.length in 9..10) { "กรุณากรอกเบอร์โทรของบัญชี Queue Rider ให้ครบ" }
        http.rpc(
            "queuego_shop_delivery_invite",
            auth.session.accessToken,
            JSONObject().put("p_phone", digits)
        )
    }

    suspend fun revoke(auth: NativeAuth, membershipId: String) {
        http.rpc(
            "queuego_shop_delivery_revoke",
            auth.session.accessToken,
            JSONObject().put("p_membership_id", membershipId)
        )
    }

    suspend fun assign(auth: NativeAuth, membershipId: String, orderIds: List<String>) {
        require(orderIds.size in 1..20) { "เลือกออเดอร์ได้ 1–20 รายการต่อชุด" }
        http.rpc(
            "queuego_shop_delivery_assign",
            auth.session.accessToken,
            JSONObject()
                .put("p_membership_id", membershipId)
                .put("p_order_ids", JSONArray(orderIds))
        )
    }
}

@Composable
internal fun MerchantShopDeliveryScreen(auth: NativeAuth, shop: MerchantShop) {
    val api = remember { MerchantShopDeliveryApi() }
    val scope = rememberCoroutineScope()
    var state by remember(auth.user.id, shop.id) { mutableStateOf<MerchantShopDeliveryState?>(null) }
    var loading by remember(auth.user.id, shop.id) { mutableStateOf(true) }
    var busy by remember(auth.user.id, shop.id) { mutableStateOf(false) }
    var phone by remember(auth.user.id, shop.id) { mutableStateOf("") }
    var selectedMembershipId by remember(auth.user.id, shop.id) { mutableStateOf("") }
    var selectedOrderIds by remember(auth.user.id, shop.id) { mutableStateOf<Set<String>>(emptySet()) }
    var message by remember(auth.user.id, shop.id) { mutableStateOf<String?>(null) }
    var error by remember(auth.user.id, shop.id) { mutableStateOf<String?>(null) }

    suspend fun refresh() {
        try {
            state = api.load(auth)
            error = null
            val accepted = state?.riders.orEmpty().firstOrNull { it.status == "accepted" }
            if (selectedMembershipId.isBlank() || state?.riders.orEmpty().none { it.membershipId == selectedMembershipId && it.status == "accepted" }) {
                selectedMembershipId = accepted?.membershipId.orEmpty()
            }
            val validIds = state?.readyOrders.orEmpty().map { it.id }.toSet()
            selectedOrderIds = selectedOrderIds.intersect(validIds).take(20).toSet()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.message ?: "โหลดข้อมูลไรเดอร์ของร้านไม่สำเร็จ"
        } finally {
            loading = false
        }
    }

    LaunchedEffect(auth.user.id, auth.session.accessToken, shop.id) {
        while (true) {
            if (!busy) refresh()
            delay(15_000)
        }
    }

    fun mutate(successMessage: String, action: suspend () -> Unit) {
        if (busy) return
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

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp)
    ) {
        Text("จัดส่งโดยร้านค้า", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Black)
        Text(
            "เชิญบัญชี Queue Rider ที่มีอยู่แล้ว · จำกัดเฉพาะออเดอร์ร้านนี้ · ไม่สร้างระบบรับสมัครใหม่",
            color = QgMuted,
            style = MaterialTheme.typography.bodySmall
        )
        if (state?.deliveryEnabled == false) {
            Text(
                "ร้านยังไม่ได้เปิด Delivery ต้องเปิด Delivery ก่อนจึงจะส่งคำเชิญหรือมอบหมายออเดอร์ใหม่ได้",
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall
            )
        }
        Spacer(Modifier.height(10.dp))
        if (!message.isNullOrBlank()) Text(message!!, color = MaterialTheme.colorScheme.primary)
        if (!error.isNullOrBlank()) Text(error!!, color = MaterialTheme.colorScheme.error)
        if (loading && state == null) {
            Text("กำลังโหลดข้อมูลร้านและไรเดอร์…", color = QgMuted)
            return
        }

        Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            Column(Modifier.padding(14.dp)) {
                Text("เชิญไรเดอร์ที่มีบัญชีอยู่แล้ว", fontWeight = FontWeight.Bold)
                Text("ใส่เบอร์โทรของบัญชี Queue Rider ได้ รวมถึงบัญชีไรเดอร์ที่เจ้าของร้านใช้อยู่", color = QgMuted, style = MaterialTheme.typography.bodySmall)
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
                    enabled = !busy && state?.deliveryEnabled == true && phone.filter(Char::isDigit).length in 9..10,
                    onClick = { mutate("ส่งคำเชิญแล้ว") { api.invite(auth, phone); phone = "" } }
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
                Text("ถอนสิทธิ์จะหยุดการมอบหมายงานใหม่ งานที่มอบหมายอยู่แล้วต้องส่งให้เสร็จก่อน", color = QgMuted, style = MaterialTheme.typography.bodySmall)
                state?.riders.orEmpty().forEach { rider ->
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(rider.name, fontWeight = FontWeight.SemiBold)
                            Text(
                                listOfNotNull(rider.phone, if (rider.status == "accepted") "ตอบรับแล้ว" else "รอตอบรับ").joinToString(" · "),
                                color = QgMuted,
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                        TextButton(
                            enabled = !busy,
                            onClick = { mutate("ถอนสิทธิ์ร้านแล้ว") { api.revoke(auth, rider.membershipId) } }
                        ) { Text("ถอนสิทธิ์") }
                    }
                }
            }
        }

        Spacer(Modifier.height(10.dp))
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp)) {
                Text("มอบหมายออเดอร์พร้อมส่ง", fontWeight = FontWeight.Bold)
                Text("เลือกไรเดอร์ที่ตอบรับแล้ว และเลือกได้ไม่เกิน 20 ออเดอร์ต่อชุด", color = QgMuted, style = MaterialTheme.typography.bodySmall)
                state?.riders.orEmpty().filter { it.status == "accepted" }.forEach { rider ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(
                            selected = selectedMembershipId == rider.membershipId,
                            onClick = { selectedMembershipId = rider.membershipId },
                            enabled = !busy
                        )
                        Text(rider.name + (rider.phone?.let { " · $it" } ?: ""))
                    }
                }
                if (state?.riders.orEmpty().none { it.status == "accepted" }) {
                    Text("ต้องรอให้ไรเดอร์ตอบรับคำเชิญก่อน", color = QgMuted, style = MaterialTheme.typography.bodySmall)
                }
                Spacer(Modifier.height(6.dp))
                state?.readyOrders.orEmpty().forEach { order ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(
                            checked = order.id in selectedOrderIds,
                            onCheckedChange = { checked ->
                                selectedOrderIds = if (checked) {
                                    if (selectedOrderIds.size >= 20) selectedOrderIds else selectedOrderIds + order.id
                                } else selectedOrderIds - order.id
                            },
                            enabled = !busy
                        )
                        Column(Modifier.weight(1f)) {
                            Text("ออเดอร์ ${order.number}", fontWeight = FontWeight.SemiBold)
                            Text(
                                "ยอดสินค้า ฿${merchantShopDeliveryMoney(order.subtotal)} · GP 10% ฿${merchantShopDeliveryMoney(order.subtotal * 0.10)}",
                                color = QgMuted,
                                style = MaterialTheme.typography.bodySmall
                            )
                            Text(
                                "ลูกค้าค่าส่ง ฿0 · ร้านสนับสนุนค่าส่งไรเดอร์ ฿${merchantShopDeliveryMoney(order.riderPayout)}",
                                color = MaterialTheme.colorScheme.primary,
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                    }
                }
                if (state?.readyOrders.orEmpty().isEmpty()) {
                    Text("ยังไม่มีออเดอร์พร้อมส่งที่ตั้งค่าส่งฟรีและมีค่าจัดส่งจากร้านรองรับ", color = QgMuted, style = MaterialTheme.typography.bodySmall)
                }
                Spacer(Modifier.height(8.dp))
                Button(
                    enabled = !busy && state?.deliveryEnabled == true && selectedMembershipId.isNotBlank() && selectedOrderIds.isNotEmpty(),
                    onClick = {
                        val ids = selectedOrderIds.toList()
                        mutate("มอบหมาย ${ids.size} ออเดอร์แล้ว · GP ถูกบันทึกแยกรายออเดอร์") {
                            api.assign(auth, selectedMembershipId, ids)
                            selectedOrderIds = emptySet()
                        }
                    }
                ) { Text("มอบหมาย ${selectedOrderIds.size} ออเดอร์") }
                Text(
                    "การมอบหมายบันทึก GP 10% ต่อออเดอร์และยอดสนับสนุนค่าส่งเป็น snapshot เท่านั้น ยังไม่มีการตัดเงินจริงหรือชำระเงินจริง",
                    color = QgMuted,
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }

        Spacer(Modifier.height(10.dp))
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp)) {
                Text("งานที่ร้านมอบหมายแล้ว", fontWeight = FontWeight.Bold)
                state?.assignedOrders.orEmpty().forEach { order ->
                    Column(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                        Text("ออเดอร์ ${order.number} · ${order.riderName}", fontWeight = FontWeight.SemiBold)
                        Text(
                            "${order.status} · GP ฿${merchantShopDeliveryMoney(order.gpAmount)} · ร้านสนับสนุนค่าส่ง ฿${merchantShopDeliveryMoney(order.shopSubsidy)}",
                            color = QgMuted,
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                }
                if (state?.assignedOrders.orEmpty().isEmpty()) {
                    Text("ยังไม่มีออเดอร์ที่กำลังจัดส่งโดยไรเดอร์ของร้าน", color = QgMuted, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}

private fun merchantShopDeliveryMoney(amount: Double): String = String.format(Locale.US, "%.2f", amount)
