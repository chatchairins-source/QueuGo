package com.queuego.rider

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.queuego.shared.QgMuted
import java.util.Locale

internal data class RiderShopMembershipRow(
    val shopId: String?,
    val shopName: String?,
    val status: String?
)

internal data class RiderShopMembership(
    val shopId: String,
    val shopName: String,
    val status: String
)

/** Normalize the authenticated Rider roster without trusting malformed or unknown rows. */
internal fun riderShopMembershipsFromRows(rows: List<RiderShopMembershipRow>): List<RiderShopMembership> {
    val seenShopIds = mutableSetOf<String>()
    val allowedStatuses = setOf("pending", "accepted", "rejected", "revoked")
    return rows.mapNotNull { row ->
        val shopId = row.shopId?.trim()?.takeIf { it.isNotEmpty() && it != "null" }
            ?: return@mapNotNull null
        val status = row.status?.trim()?.lowercase(Locale.US)
            ?.takeIf { it in allowedStatuses }
            ?: return@mapNotNull null
        if (!seenShopIds.add(shopId)) return@mapNotNull null
        val shopName = row.shopName?.trim()?.takeIf { it.isNotEmpty() && it != "null" } ?: "ร้านค้า"
        RiderShopMembership(shopId = shopId, shopName = shopName, status = status)
    }
}

internal data class RiderInviteCardModel(
    val id: String,
    val title: String,
    val subtitle: String
)

@Composable
internal fun RiderInviteCards(
    invites: List<RiderInviteCardModel>,
    busy: Boolean,
    onAction: (String, Boolean) -> Unit
) {
    invites.forEach { invite ->
        Card(
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
            shape = RoundedCornerShape(12.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)
        ) {
            Column(Modifier.fillMaxWidth().padding(12.dp)) {
                Text(invite.title, fontWeight = FontWeight.SemiBold)
                Text(invite.subtitle, color = QgMuted, style = MaterialTheme.typography.bodySmall)
                Row(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                    Button(onClick = { onAction(invite.id, true) }, enabled = !busy, modifier = Modifier.weight(1f)) {
                        Text("ตอบรับ")
                    }
                    Spacer(Modifier.width(8.dp))
                    OutlinedButton(onClick = { onAction(invite.id, false) }, enabled = !busy, modifier = Modifier.weight(1f)) {
                        Text("ปฏิเสธ")
                    }
                }
            }
        }
    }
}

internal data class RiderShopDeliveryInvite(
    val inviteId: String,
    val shopName: String,
    val createdAt: String?
)

internal data class RiderShopDeliveryOrder(
    val orderId: String,
    /** Canonical shop ID used for fail-closed membership projection. */
    val shopId: String,
    val orderNumber: String,
    val shopName: String,
    val status: String,
    val deliveryAddress: String?,
    val riderPayout: Double,
    val assignedAt: String?
)

/**
 * Defense in depth only. Supabase RLS remains authoritative for acceptance and
 * revocation epochs, including any RLS-approved pre-revocation assignments.
 */
internal fun riderShopDeliveryOrdersForMembershipShops(
    orders: List<RiderShopDeliveryOrder>,
    membershipShopIds: Set<String>
): List<RiderShopDeliveryOrder> {
    if (membershipShopIds.isEmpty()) return emptyList()
    return orders.filter { it.shopId in membershipShopIds }
}

/**
 * Pending and rejected invitations do not grant delivery-order visibility.
 * Revoked memberships are retained only as candidate scope for assignments
 * that the authoritative backend RLS explicitly permits from before revocation.
 */
internal fun riderShopDeliveryMembershipShopIds(
    memberships: List<RiderShopMembership>
): Set<String> = memberships.asSequence()
    .filter { it.status == "accepted" || it.status == "revoked" }
    .map { it.shopId }
    .toSet()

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
    val shopInvites = state?.invites.orEmpty()
    val inviteById = shopInvites.associateBy { it.inviteId }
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
            RiderInviteCards(
                invites = shopInvites.map { RiderInviteCardModel(it.inviteId, it.shopName, "คำเชิญจัดส่งโดยร้านค้า") },
                busy = busy,
                onAction = { inviteId, accept ->
                    shopInvites.firstOrNull { it.inviteId == inviteId }?.let { onInviteAction(it, accept) }
                }
            )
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
