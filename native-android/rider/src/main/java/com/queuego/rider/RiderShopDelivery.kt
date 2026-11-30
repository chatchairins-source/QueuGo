package com.queuego.rider

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.queuego.shared.QgMuted
import java.util.Locale

internal data class RiderShopDeliveryInvite(
    val inviteId: String,
    val shopName: String,
    val createdAt: String?
)

internal data class RiderShopDeliveryOrder(
    val orderId: String,
    val orderNumber: String,
    val shopName: String,
    val status: String,
    val deliveryAddress: String?,
    val riderPayout: Double,
    val assignedAt: String?
)

internal data class RiderShopDeliveryState(
    val invites: List<RiderShopDeliveryInvite> = emptyList(),
    val shops: List<String> = emptyList(),
    val orders: List<RiderShopDeliveryOrder> = emptyList()
)

@Composable
internal fun RiderShopDeliverySection(
    state: RiderShopDeliveryState?,
    loading: Boolean,
    busy: Boolean,
    error: String?,
    onInviteAction: (RiderShopDeliveryInvite, Boolean) -> Unit,
    onOpenHome: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
    ) {
        Column(Modifier.fillMaxWidth().padding(14.dp)) {
            Text("ไรเดอร์ประจำร้าน", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
            Text(
                "คำเชิญจากร้านค้าและออเดอร์ที่ร้านมอบหมายให้บัญชี Queue Rider นี้เท่านั้น",
                color = QgMuted,
                style = MaterialTheme.typography.bodySmall
            )
            if (!error.isNullOrBlank()) {
                Spacer(Modifier.height(6.dp))
                Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }
            if (loading && state == null) {
                Spacer(Modifier.height(8.dp))
                Text("กำลังโหลดคำเชิญจากร้านค้า…", color = QgMuted)
            }
            state?.invites.orEmpty().forEach { invite ->
                Spacer(Modifier.height(8.dp))
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                    Column(Modifier.fillMaxWidth().padding(10.dp)) {
                        Text("คำเชิญจาก ${invite.shopName}", fontWeight = FontWeight.SemiBold)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(enabled = !busy, onClick = { onInviteAction(invite, true) }) { Text("ตอบรับ") }
                            TextButton(enabled = !busy, onClick = { onInviteAction(invite, false) }) { Text("ปฏิเสธ") }
                        }
                    }
                }
            }
            if (state?.shops.orEmpty().isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text("ร้านที่คุณตอบรับแล้ว", fontWeight = FontWeight.SemiBold)
                state!!.shops.forEach { shop -> Text("• $shop", color = QgMuted, style = MaterialTheme.typography.bodySmall) }
            }
            if (state?.orders.orEmpty().isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text("ออเดอร์จากร้านที่มอบหมายให้คุณ", fontWeight = FontWeight.SemiBold)
                state!!.orders.forEach { order ->
                    Column(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                        Text("${order.shopName} · ${order.orderNumber}", fontWeight = FontWeight.SemiBold)
                        Text(
                            "${order.status} · ค่าจัดส่งไรเดอร์ ฿${riderShopDeliveryMoney(order.riderPayout)}",
                            color = QgMuted,
                            style = MaterialTheme.typography.bodySmall
                        )
                        order.deliveryAddress?.let {
                            Text(it, color = QgMuted, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                Button(onClick = onOpenHome, enabled = !busy) {
                    Text("เปิดหน้าจัดส่ง Queue Rider")
                }
                Text(
                    "หน้าหลัก Queue Rider ยังคงใช้ขั้นตอนนำทางและหลักฐานส่งงานเดิม งานในชุดจะแสดงตามลำดับที่ระบบรับรอง",
                    color = QgMuted,
                    style = MaterialTheme.typography.bodySmall
                )
            }
            if (state != null && state.invites.isEmpty() && state.orders.isEmpty() && state.shops.isEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text("ยังไม่มีคำเชิญหรือออเดอร์จากร้านค้า", color = QgMuted, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

private fun riderShopDeliveryMoney(amount: Double): String = String.format(Locale.US, "%.2f", amount)
