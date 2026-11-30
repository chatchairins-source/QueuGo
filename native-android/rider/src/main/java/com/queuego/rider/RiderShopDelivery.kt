package com.queuego.rider

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.queuego.shared.QgMuted
import com.queuego.shared.QgRed

@Composable
internal fun RiderShopInvitations(
    invitations: List<RiderShopInvitation>,
    busy: Boolean,
    error: String?,
    onAction: (RiderShopInvitation, Boolean) -> Unit
) {
    if (invitations.isEmpty() && error.isNullOrBlank()) return
    Column(Modifier.fillMaxWidth().padding(top = 10.dp)) {
        Text("คำเชิญจัดส่งจากร้าน", fontSize = 12.sp, fontWeight = FontWeight.Black)
        if (!error.isNullOrBlank()) {
            Text(error, color = QgMuted, fontSize = 9.sp, modifier = Modifier.padding(vertical = 5.dp))
        }
        invitations.forEach { invite ->
            Card(
                Modifier.fillMaxWidth().padding(top = 7.dp),
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, Color(0xFFEEE6E8))
            ) {
                Column(Modifier.padding(12.dp)) {
                    Text(invite.shopName.ifBlank { "ร้านค้า QueueGo" }, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    Text(invite.shopPhone?.takeIf { it.isNotBlank() } ?: "คำเชิญจากร้านค้า", color = QgMuted, fontSize = 9.sp)
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = { onAction(invite, true) },
                            enabled = !busy,
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(12.dp),
                            colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = QgRed)
                        ) { Text("ยอมรับ", fontWeight = FontWeight.Black, fontSize = 11.sp) }
                        OutlinedButton(
                            onClick = { onAction(invite, false) },
                            enabled = !busy,
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(12.dp)
                        ) { Text("ปฏิเสธ", fontWeight = FontWeight.Bold, fontSize = 11.sp) }
                    }
                }
            }
        }
    }
}

@Composable
internal fun RiderShopDeliveryQueue(
    orders: List<RiderShopDeliveryQueueItem>,
    loading: Boolean,
    error: String?,
    onRefresh: () -> Unit,
    onOpenHome: () -> Unit
) {
    if (orders.isEmpty() && !loading && error.isNullOrBlank()) return
    Card(
        Modifier.fillMaxWidth().padding(top = 10.dp),
        shape = RoundedCornerShape(17.dp),
        colors = CardDefaults.cardColors(containerColor = Color.White),
        border = BorderStroke(1.dp, Color(0xFFEEE6E8))
    ) {
        Column(Modifier.padding(12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Column(Modifier.weight(1f)) {
                    Text("คิวจัดส่งจากร้าน", fontSize = 13.sp, fontWeight = FontWeight.Black)
                    Text("งานที่ร้านมอบหมายให้บัญชีของคุณ · ทำงานตามลำดับในหน้าแรก", color = QgMuted, fontSize = 8.sp)
                }
                TextButton(onClick = onRefresh, enabled = !loading) { Text("↻", color = QgRed, fontWeight = FontWeight.Black) }
            }
            if (loading) Text("กำลังโหลดคิวจัดส่ง...", color = QgMuted, fontSize = 9.sp)
            if (!error.isNullOrBlank()) Text(error, color = QgMuted, fontSize = 9.sp)
            if (orders.isEmpty() && !loading) Text("ยังไม่มีงานจากร้านที่มอบหมายให้คุณ", color = QgMuted, fontSize = 10.sp)
            orders.forEach { order ->
                Row(
                    Modifier.fillMaxWidth().padding(vertical = 7.dp).background(Color(0xFFFAF8F9), RoundedCornerShape(12.dp)).padding(9.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(order.orderNumber?.takeIf { it.isNotBlank() } ?: order.orderId.take(8), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        Text(order.statusLabel, color = QgMuted, fontSize = 9.sp)
                        order.deliveryAddress?.takeIf { it.isNotBlank() }?.let {
                            Text(it, color = QgMuted, fontSize = 8.sp, maxLines = 2)
                        }
                        if (order.storeFundedFreeDelivery) {
                            Text("ร้านรับภาระค่าส่ง " + riderMoneyBaht(order.subsidy), color = QgRed, fontSize = 9.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                    Spacer(Modifier.height(1.dp))
                    Text(riderMoneyBaht(order.riderPayout), color = QgRed, fontSize = 12.sp, fontWeight = FontWeight.Black)
                }
            }
            if (orders.isNotEmpty()) {
                Button(
                    onClick = onOpenHome,
                    modifier = Modifier.fillMaxWidth().padding(top = 7.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = QgRed)
                ) { Text("ไปยังงานที่ต้องส่ง", fontWeight = FontWeight.Black) }
            }
        }
    }
}