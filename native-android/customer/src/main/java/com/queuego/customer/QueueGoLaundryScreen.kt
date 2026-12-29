package com.queuego.customer

import com.queuego.shared.queueGoUserMessage

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.unit.sp
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.material3.Icon
import com.queuego.shared.QgIcon
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.queuego.shared.NativeAuth
import com.queuego.shared.QgCard
import com.queuego.shared.QgMuted
import com.queuego.shared.QgRed
import com.queuego.shared.QgSectionTitle
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
fun LaundryNativeScreen(
    auth: NativeAuth,
    location: CustomerLocation?,
    address: String,
    onAddress: (String) -> Unit,
    onGps: () -> Unit,
    onBack: () -> Unit,
    onDone: () -> Unit
) {
    val api = remember { CustomerLaundryApi() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val journal = remember(auth.user.id) { LaundryCheckoutJournal(context, auth.user.id) }
    val contentCache = remember(context.applicationContext) {
        CustomerLaundryContentCache(context.applicationContext)
    }
    val checkout = remember(auth.user.id) { CustomerCheckoutRecovery<PendingLaundryCheckout, org.json.JSONObject>(journal) }
    var checkoutPending by remember(auth.user.id) { mutableStateOf(false) }
    var catalog by remember { mutableStateOf<LaundryCatalog?>(null) }
    var selectedHub by remember { mutableStateOf<LaundryHub?>(null) }
    var services by remember { mutableStateOf<List<LaundryService>>(emptyList()) }
    var selectedService by remember { mutableStateOf<LaundryService?>(null) }
    var quantity by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var catalogFailed by remember { mutableStateOf(false) }
    var catalogReload by remember { mutableStateOf(0) }

    LaunchedEffect(auth.user.id, catalogReload) {
        loading = catalog == null
        catalogFailed = false
        checkoutPending = withContext(Dispatchers.IO) { journal.hasPending() }

        val cached = if (catalogReload == 0 && catalog == null) {
            withContext(Dispatchers.IO) { contentCache.read() }
        } else null
        if (cached != null) {
            catalog = cached.value
            loading = false
            if (cached.fresh) {
                return@LaunchedEffect
            }
        }

        runCatching { api.catalog(auth) }
            .onSuccess { fresh ->
                catalog = fresh
                withContext(Dispatchers.IO) { contentCache.write(fresh) }
                val selectedId = selectedHub?.id
                if (selectedId != null) {
                    val refreshedHub = fresh.hubs.firstOrNull { it.id == selectedId }
                    if (refreshedHub == null) {
                        selectedHub = null
                        services = emptyList()
                        selectedService = null
                    } else {
                        selectedHub = refreshedHub
                        services = fresh.servicesByHub[selectedId].orEmpty()
                        selectedService = selectedService?.let { old ->
                            services.firstOrNull { it.id == old.id }
                        } ?: services.firstOrNull()
                    }
                }
                message = null
            }
            .onFailure {
                if (it is CancellationException) throw it
                if (catalog == null) {
                    catalogFailed = true
                    message = queueGoUserMessage(it, "โหลดบริการฝากซักไม่สำเร็จ")
                }
            }
        loading = false
    }

    fun chooseHub(hub: LaundryHub) {
        if (busy || checkoutPending) return
        selectedHub = hub
        services = catalog?.servicesByHub?.get(hub.id).orEmpty()
        selectedService = services.firstOrNull()
        quantity = ""
    }

    fun submitCheckout() {
        if (busy) return
        busy = true
        scope.launch {
            var confirmedAbsent = false
            try {
                checkout.submit(
                    create = {
                        val hub = selectedHub ?: error("กรุณาเลือกร้าน")
                        val service = selectedService ?: error("กรุณาเลือกบริการ")
                        val loc = location?.copy(address = address.trim()) ?: error("กรุณาเลือกตำแหน่งรับผ้า")
                        val qty = quantity.takeIf { it.isNotBlank() }?.let {
                            it.toDoubleOrNull()?.takeIf { value -> value.isFinite() && value > 0 && value <= 1000 }
                                ?: error("กรุณาระบุจำนวนมากกว่า 0 และไม่เกิน 1,000")
                        }
                        api.prepareCheckout(hub, service, loc, qty, note)
                    },
                    send = { api.sendCheckout(auth, it) },
                    recover = { pending -> api.recoverCheckout(auth, pending).also { confirmedAbsent = it == null } },
                    definitiveRejection = { isDefinitiveLaundryRejection(it, confirmedAbsent) }
                )
                message = "ส่งคำขอฝากซักแล้ว"
                onDone()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (e: Exception) {
                message = laundryCheckoutMessage(e.message)
            } finally {
                checkoutPending = withContext(Dispatchers.IO) { journal.hasPending() }
                busy = false
            }
        }
    }

    val cfg = selectedHub?.let { catalog?.settings?.get(it.id) }
    val svc = selectedService
    val qty = quantity.toDoubleOrNull()?.takeIf { it > 0 }
    val serviceAmount = when {
        svc == null -> null
        svc.pricingType == "fixed" -> maxOf(svc.price, cfg?.minimumOrder ?: 0.0)
        qty != null -> maxOf(svc.price * qty, cfg?.minimumOrder ?: 0.0)
        else -> null
    }
    val deliveryFee = cfg?.deliveryFee ?: 0.0
    val estimatedTotal = serviceAmount?.plus(deliveryFee)

    Column(Modifier.fillMaxSize().background(Color(0xFFF6F7F9))) {
        Row(Modifier.fillMaxWidth().background(Color.White).padding(start = 18.dp, end = 18.dp, top = 18.dp, bottom = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(42.dp).clip(RoundedCornerShape(14.dp)).background(Color(0xFFF2F3F5)).clickable { onBack() }, contentAlignment = Alignment.Center) {
                QgIcon("back", Modifier.size(25.dp), Color(0xFF17181A))
            }
            Spacer(Modifier.width(14.dp))
            Text("ฝากซัก", fontSize = 23.sp, fontWeight = FontWeight.ExtraBold)
        }
        HorizontalDivider(color = Color(0xFFEEEEEE))
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 680.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(18.dp)) {
        if (selectedHub == null) {
            CustomerServiceBanner(
                banner = null,
                fallbackDrawable = R.drawable.qg_laundry_banner,
                fallbackTitle = "ฝากซัก",
                fallbackSubtitle = "เลือกร้านและบริการ ร้านยืนยันก่อน แล้ว Rider ไปรับผ้าถึงที่และส่งคืนเมื่อเสร็จ",
                darkScrim = true
            )
            Spacer(Modifier.height(18.dp))
        }

        if (!message.isNullOrBlank()) {
            Spacer(Modifier.height(8.dp))
            Text(message!!, color = MaterialTheme.colorScheme.error)
        }

        if (checkoutPending) {
            Text("มีคำขอฝากซักที่รอตรวจผล ระบบจะใช้คำขอเดิมเพื่อป้องกันรายการซ้ำ", color = QgMuted)
            Button(enabled = !busy, onClick = { submitCheckout() }, modifier = Modifier.fillMaxWidth()) {
                Text(if (busy) "กำลังตรวจผล..." else "ตรวจผลคำขอเดิม")
            }
        }
        Spacer(Modifier.height(14.dp))
        when {
            loading -> Unit
            catalogFailed -> OutlinedButton(onClick = { catalogReload++ }) { Text("ลองโหลดร้านอีกครั้ง") }
            catalog?.featureEnabled == false -> QgCard(Modifier.fillMaxWidth()) {
                Column {
                    Text("ฝากซักยังปิดทดสอบ", fontWeight = FontWeight.ExtraBold)
                    Text("Admin ยังไม่ได้เปิด feature สำหรับลูกค้า", color = QgMuted)
                }
            }
            catalog?.hubs.isNullOrEmpty() -> QgCard(Modifier.fillMaxWidth()) {
                Text("ยังไม่มีร้านฝากซักเปิดให้บริการ", color = QgMuted)
            }
            selectedHub == null -> {
                QgSectionTitle("เลือกร้านฝากซัก")
                Spacer(Modifier.height(8.dp))
                catalog!!.hubs.forEach { hub ->
                    QgCard(Modifier.fillMaxWidth().padding(bottom = 8.dp).clickable { chooseHub(hub) }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(
                                Modifier.size(54.dp).background(Color(0xFFFFF0F2), RoundedCornerShape(17.dp)),
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(painterResource(R.drawable.qg_laundry_washer), "ร้านฝากซัก", Modifier.size(30.dp), tint = QgRed)
                            }
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(hub.name, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold)
                                Text("Rider รับผ้าและส่งคืนถึงที่", color = QgMuted, style = MaterialTheme.typography.bodySmall)
                            }
                            Text("›", color = QgMuted, style = MaterialTheme.typography.headlineSmall)
                        }
                    }
                }
            }
            else -> {
                OutlinedButton(enabled = !busy && !checkoutPending, onClick = { selectedHub = null; services = emptyList(); selectedService = null }) {
                    Text("เปลี่ยนร้าน")
                }
                Spacer(Modifier.height(10.dp))
                QgSectionTitle(selectedHub!!.name, "เลือกบริการ")
                Spacer(Modifier.height(8.dp))

                if (services.isEmpty()) {
                    QgCard(Modifier.fillMaxWidth()) { Text("ร้านนี้ยังไม่มีบริการที่เปิดขาย", color = QgMuted) }
                } else services.forEach { service ->
                    QgCard(Modifier.fillMaxWidth().padding(bottom = 8.dp).clickable {
                        if (!busy && !checkoutPending) { selectedService = service; quantity = "" }
                    }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(
                                selected = selectedService?.id == service.id,
                                enabled = !busy && !checkoutPending,
                                onClick = { selectedService = service; quantity = "" }
                            )
                            Column(Modifier.weight(1f)) {
                                Text(service.name, fontWeight = FontWeight.ExtraBold)
                                if (!service.description.isNullOrBlank()) {
                                    Text(service.description!!, color = QgMuted, style = MaterialTheme.typography.bodySmall)
                                }
                                if (service.estimatedMinutes != null) {
                                    Text("ประมาณ " + service.estimatedMinutes + " นาที", color = QgMuted, style = MaterialTheme.typography.labelSmall)
                                }
                            }
                            Text(
                                laundryMoney(service.price) +
                                    if (service.pricingType == "fixed") "" else " / " + laundryUnit(service.pricingType),
                                fontWeight = FontWeight.Black
                            )
                        }
                    }
                }

                if (svc != null && svc.pricingType != "fixed") {
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        enabled = !busy && !checkoutPending,
                        value = quantity,
                        onValueChange = { quantity = it.filter { ch -> ch.isDigit() || ch == '.' } },
                        label = { Text(laundryQuantityLabel(svc.pricingType)) },
                        supportingText = { Text("ใช้ประมาณราคาเท่านั้น ร้านจะชั่ง/นับจริงก่อนสรุปยอด") },
                        modifier = Modifier.fillMaxWidth()
                    )
                }

                Spacer(Modifier.height(10.dp))
                QgCard(Modifier.fillMaxWidth()) {
                    Column {
                        Text("สรุปราคา", fontWeight = FontWeight.ExtraBold)
                        if (cfg?.deliveryFeeMode == "round_trip") {
                            LaundrySummary("ค่ารับ-ส่งรวม", cfg.roundTripFee)
                        } else {
                            LaundrySummary("ค่ารับผ้า", cfg?.pickupFee ?: 0.0)
                            LaundrySummary("ค่าส่งคืน", cfg?.returnFee ?: 0.0)
                        }
                        LaundrySummary(if (serviceAmount == null) "ค่าบริการ (สรุปตามจำนวนจริง)" else "ค่าบริการ", serviceAmount, serviceAmount == null)
                        HorizontalDivider(Modifier.padding(vertical = 8.dp))
                        LaundrySummary("ยอดประมาณ", estimatedTotal, estimatedTotal == null, true)
                    }
                }

                Spacer(Modifier.height(10.dp))
                QgCard(Modifier.fillMaxWidth()) {
                    Column {
                        Text("จุดรับผ้า", fontWeight = FontWeight.ExtraBold)
                        Text(
                            if (location == null) "ยังไม่ได้ระบุตำแหน่ง GPS"
                            else "%.5f, %.5f".format(location.latitude, location.longitude),
                            color = QgMuted,
                            style = MaterialTheme.typography.bodySmall
                        )
                        Spacer(Modifier.height(8.dp))
                        OutlinedButton(enabled = !busy && !checkoutPending, onClick = onGps, modifier = Modifier.fillMaxWidth()) { Text("ใช้ตำแหน่งปัจจุบัน") }
                        Spacer(Modifier.height(8.dp))
                        OutlinedTextField(
                            enabled = !busy && !checkoutPending,
                            value = address,
                            onValueChange = onAddress,
                            label = { Text("ที่อยู่ / จุดสังเกต") },
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(Modifier.height(8.dp))
                        OutlinedTextField(
                            enabled = !busy && !checkoutPending,
                            minLines = 3,
                            value = note,
                            onValueChange = { note = it.take(500) },
                            label = { Text("หมายเหตุ เช่น โทรก่อนถึง / มีผ้าสีตก") },
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                }

                Spacer(Modifier.height(10.dp))
                Button(
                    onClick = { submitCheckout() },
                    enabled = !busy && !checkoutPending && selectedService != null && location != null && address.isNotBlank(),
                    modifier = Modifier.fillMaxWidth().height(56.dp)
                ) {
                    if (busy) CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                    else Text("ส่งคำขอฝากซัก", fontWeight = FontWeight.Black)
                }
                Text("ราคาและค่ารับส่งจะถูกบันทึกกับออเดอร์ทันที ร้านเปลี่ยนราคาในภายหลังจะไม่ย้อนมาเปลี่ยนออเดอร์นี้", color = QgMuted, style = MaterialTheme.typography.bodySmall)
            }
        }
        Spacer(Modifier.height(40.dp))
        }
        }
    }
}

@Composable
private fun LaundrySummary(label: String, value: Double?, pending: Boolean = false, strong: Boolean = false) {
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Text(label, Modifier.weight(1f), fontWeight = if (strong) FontWeight.ExtraBold else FontWeight.Normal)
        Text(
            if (pending || value == null) "รอสรุป" else laundryMoney(value),
            fontWeight = if (strong) FontWeight.Black else FontWeight.Bold
        )
    }
}

private fun laundryUnit(type: String): String = when (type) {
    "per_kg" -> "กก."
    "per_item" -> "ชิ้น"
    "per_set" -> "ชุด"
    else -> ""
}

private fun laundryQuantityLabel(type: String): String = when (type) {
    "per_kg" -> "น้ำหนักโดยประมาณ (กก.)"
    "per_item" -> "จำนวนชิ้นโดยประมาณ"
    "per_set" -> "จำนวนชุดโดยประมาณ"
    else -> "จำนวนโดยประมาณ"
}
