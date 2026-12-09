package com.queuego.rider

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.queuego.shared.QgAccountDeletionSection
import com.queuego.shared.QgMuted
import com.queuego.shared.QgRemoteImage
import com.queuego.shared.QgRedSoft
import com.queuego.shared.QgRed
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal const val RIDER_PRIVACY_POLICY_URL = "https://chatchairins-source.github.io/QueuGo/docs/privacy.html"

@Composable
fun RiderProfileScreen(
    auth: QueueGoAuth,
    snapshot: RiderSnapshot?,
    history: List<RiderHistoryOrder>,
    api: QueueGoApi,
    onSnapshot: (RiderSnapshot) -> Unit,
    onOpenHome: () -> Unit,
    onNavigationSettings: () -> Unit,
    onLogout: () -> Unit,
    modifier: Modifier = Modifier,
    workSettings: @Composable () -> Unit = {},
    routeSettings: @Composable () -> Unit = {}
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val profile = snapshot?.profile
    val displayName = profile?.riderName ?: auth.user.name
    val displayPhone = profile?.phone ?: auth.user.phone.orEmpty()
    var editing by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var deletionBusy by remember { mutableStateOf(false) }
    var name by remember(auth.user.id) { mutableStateOf(displayName) }
    var phone by remember(auth.user.id) { mutableStateOf(displayPhone) }
    var busy by remember { mutableStateOf(false) }
    var laundryBusy by remember(auth.user.id) { mutableStateOf(false) }
    var shopDeliveryState by remember(auth.user.id) { mutableStateOf<RiderShopDeliveryState?>(null) }
    var shopDeliveryLoading by remember(auth.user.id) { mutableStateOf(true) }
    var shopDeliveryBusy by remember(auth.user.id) { mutableStateOf(false) }
    var shopDeliveryError by remember(auth.user.id) { mutableStateOf<String?>(null) }
    var shopDeliveryState by remember(auth.user.id) { mutableStateOf<RiderShopDeliveryState?>(null) }
    var shopDeliveryLoading by remember(auth.user.id) { mutableStateOf(true) }
    var shopDeliveryBusy by remember(auth.user.id) { mutableStateOf(false) }
    var shopDeliveryError by remember(auth.user.id) { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var showAccountDetails by remember { mutableStateOf(false) }
    var showExtraTools by remember { mutableStateOf(false) }
    var showSupport by remember { mutableStateOf(false) }
    var showSafety by remember { mutableStateOf(false) }
    var showLearning by remember { mutableStateOf(false) }
    var showDiagnostics by remember { mutableStateOf(false) }
    val voiceAssistantState = remember(auth.user.id) {
        RiderVoiceAssistantSettings.state(auth.user.id)
    }
    val voiceAssistantEnabled by voiceAssistantState.collectAsState()
    LaunchedEffect(auth.user.id) {
        RiderVoiceAssistantSettings.hydrate(context, auth.user.id)
    }
    val profilePhotoPicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null && !busy) {
            busy = true
            scope.launch {
                try {
                    api.updateProfilePhoto(context, auth, uri)
                    onSnapshot(api.riderSnapshot(auth))
                    message = "อัปเดตรูปโปรไฟล์แล้ว"
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    message = e.message ?: "อัปเดตรูปโปรไฟล์ไม่สำเร็จ"
                } finally {
                    busy = false
                }
            }
        }
    }
    LaunchedEffect(auth.user.id, auth.session.accessToken, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                try {
                    shopDeliveryState = api.shopDeliveryState(auth)
                    shopDeliveryError = null
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (shopDeliveryState == null) shopDeliveryError = e.message ?: "โหลดคำเชิญจากร้านค้าไม่สำเร็จ"
                } finally {
                    shopDeliveryLoading = false
                }
                delay(15_000)
            }
        }
    }
    LaunchedEffect(auth.user.id, auth.session.accessToken, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                try {
                    shopDeliveryState = api.shopDeliveryState(auth)
                    shopDeliveryError = null
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (shopDeliveryState == null) shopDeliveryError = e.message ?: "โหลดคำเชิญจากร้านค้าไม่สำเร็จ"
                } finally {
                    shopDeliveryLoading = false
                }
                delay(15_000)
            }
        }
    }
    LaunchedEffect(message) {
        if (message != null) { delay(4_000); message = null }
    }

    val smallScreen = LocalConfiguration.current.screenWidthDp <= 360
    Box(modifier.fillMaxSize().background(Color(0xFFF8F7F8))) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = 14.dp).padding(top = 15.dp, bottom = 78.dp)) {
            Row(Modifier.fillMaxWidth().padding(bottom = 14.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Spacer(Modifier.width(44.dp))
                Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                    Text("โปรไฟล์", fontWeight = FontWeight.Bold, fontSize = 26.sp)
                }
                Box(Modifier.widthIn(min = 80.dp), contentAlignment = Alignment.CenterEnd) {
                    Text("Queue Rider", color = QgRed, fontSize = 12.sp, fontWeight = FontWeight.Black)
                }
            }
            Card(
                Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(18.dp),
                border = BorderStroke(1.dp, Color(0xFFEEE6E8)),
                colors = CardDefaults.cardColors(containerColor = Color.White)
            ) {
                Row(
                    Modifier.fillMaxWidth().padding(if (smallScreen) 10.dp else 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(11.dp)
                ) {
                    QgRemoteImage(
                        source = profile?.profilePhoto,
                        modifier = Modifier
                            .size(if (smallScreen) 52.dp else 58.dp)
                            .clickable(enabled = !busy, role = Role.Button) {
                                profilePhotoPicker.launch("image/*")
                            },
                        fallback = displayName,
                        cornerRadius = if (smallScreen) 16.dp else 18.dp
                    )
                    Column(Modifier.weight(1f)) {
                        Text(
                            displayName,
                            fontWeight = FontWeight.Bold,
                            fontSize = if (smallScreen) 17.sp else 19.sp,
                            maxLines = 1
                        )
                        Text(
                            displayPhone.ifBlank { "-" },
                            color = QgMuted,
                            fontSize = 10.sp,
                            modifier = Modifier.padding(top = 3.dp),
                            maxLines = 1
                        )
                        val vehicle = riderVehicleLabel(profile?.vehicleType)
                        val plate = profile?.vehiclePlate?.takeIf { it.isNotBlank() }
                        Text(
                            vehicle + (plate?.let { " · $it" } ?: " · QueueGo Rider"),
                            color = Color(0xFF746A6E),
                            fontSize = 8.5.sp,
                            maxLines = 1,
                            modifier = Modifier
                                .padding(top = 5.dp)
                                .background(Color(0xFFF7F3F4), RoundedCornerShape(99.dp))
                                .padding(horizontal = 7.dp, vertical = 4.dp)
                        )
                    }
                    RiderProfilePill(snapshot?.online == true)
                }
            }
            Spacer(Modifier.height(22.dp))
            RiderShopDeliverySection(
                state = shopDeliveryState,
                loading = shopDeliveryLoading,
                busy = shopDeliveryBusy,
                error = shopDeliveryError,
                onInviteAction = { invite, accept ->
                    if (!shopDeliveryBusy) {
                        shopDeliveryBusy = true
                        scope.launch {
                            try {
                                api.respondShopDeliveryInvite(auth, invite.inviteId, accept)
                                shopDeliveryState = api.shopDeliveryState(auth)
                                shopDeliveryError = null
                                message = if (accept) "รับคำเชิญเป็นไรเดอร์ประจำร้านแล้ว" else "ปฏิเสธคำเชิญแล้ว"
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                message = e.message ?: "ตอบคำเชิญจากร้านค้าไม่สำเร็จ"
                                runCatching { api.shopDeliveryState(auth) }
                                    .onSuccess { shopDeliveryState = it }
                            } finally {
                                shopDeliveryBusy = false
                            }
                        }
                    }
                },
                onOpenHome = onOpenHome
            )
            Spacer(Modifier.height(10.dp))
            RiderShopDeliverySection(
                state = shopDeliveryState,
                loading = shopDeliveryLoading,
                busy = shopDeliveryBusy,
                error = shopDeliveryError,
                onInviteAction = { invite, accept ->
                    if (!shopDeliveryBusy) {
                        shopDeliveryBusy = true
                        scope.launch {
                            try {
                                api.respondShopDeliveryInvite(auth, invite.inviteId, accept)
                                shopDeliveryState = api.shopDeliveryState(auth)
                                shopDeliveryError = null
                                message = if (accept) "รับคำเชิญเป็นไรเดอร์ประจำร้านแล้ว" else "ปฏิเสธคำเชิญแล้ว"
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                message = e.message ?: "ตอบคำเชิญจากร้านค้าไม่สำเร็จ"
                                runCatching { api.shopDeliveryState(auth) }
                                    .onSuccess { shopDeliveryState = it }
                            } finally {
                                shopDeliveryBusy = false
                            }
                        }
                    }
                },
                onOpenHome = onOpenHome
            )
            Spacer(Modifier.height(10.dp))
            RiderProfileSection("รูปแบบและประเภทงาน") { workSettings() }
            Spacer(Modifier.height(10.dp))
            RiderProfileSection("การรับงาน") {
                RiderSettingRow(
                    "สถานะรับงาน",
                    "จัดการสถานะที่หน้าแรก",
                    R.drawable.qg_rider_flow_loc,
                    trailing = { RiderProfilePill(snapshot?.online == true, offlineLabel = "ปิด") },
                    onClick = onOpenHome
                )
                RiderSettingDivider()
                routeSettings()
                if (snapshot?.laundry?.featureEnabled == true || snapshot?.laundry?.modeEnabled == true ||
                    snapshot?.laundry?.invites.orEmpty().isNotEmpty()) {
                    RiderSettingDivider()
                    RiderLaundryModeControl(
                        featureEnabled = snapshot?.laundry?.featureEnabled == true,
                        modeEnabled = snapshot?.laundry?.modeEnabled == true,
                        busy = laundryBusy,
                        onCheckedChange = { enabled ->
                            if (!laundryBusy) {
                                laundryBusy = true
                                scope.launch {
                                    try {
                                        api.setLaundryMode(auth, enabled)
                                        val refreshed = api.riderSnapshot(auth)
                                        check(refreshed.laundry.modeEnabled == enabled) {
                                            "ยังยืนยันการตั้งค่างานฝากซักไม่ได้"
                                        }
                                        onSnapshot(refreshed)
                                        message = if (enabled) "เปิดรับงานฝากซักแล้ว" else "ปิดรับงานฝากซักแล้ว"
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        val reconciled = runCatching { api.riderSnapshot(auth) }
                                            .getOrElse { failure ->
                                                if (failure is CancellationException) throw failure
                                                null
                                            }
                                        if (reconciled != null) onSnapshot(reconciled)
                                        message = when {
                                            reconciled?.laundry?.modeEnabled == enabled ->
                                                if (enabled) "เปิดรับงานฝากซักแล้ว" else "ปิดรับงานฝากซักแล้ว"
                                            else -> e.message ?: "เปลี่ยนโหมดรับงานฝากซักไม่สำเร็จ"
                                        }
                                    } finally {
                                        laundryBusy = false
                                    }
                                }
                            }
                        }
                    )
                }
                RiderLaundryInvites(
                    invites = snapshot?.laundry?.invites.orEmpty(),
                    busy = laundryBusy,
                    onAction = { invite, accept ->
                        if (!laundryBusy) {
                            laundryBusy = true
                            scope.launch {
                                try {
                                    api.respondLaundryInvite(auth, invite.inviteId, accept)
                                    val refreshed = api.riderSnapshot(auth)
                                    check(refreshed.laundry.invites.none { it.inviteId == invite.inviteId }) {
                                        "ยังยืนยันคำตอบคำเชิญไม่ได้"
                                    }
                                    onSnapshot(refreshed)
                                    message = if (accept) "ยอมรับคำเชิญร้านซักแล้ว" else "ปฏิเสธคำเชิญแล้ว"
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    val reconciled = runCatching { api.riderSnapshot(auth) }
                                        .getOrElse { failure ->
                                            if (failure is CancellationException) throw failure
                                            null
                                        }
                                    if (reconciled != null) onSnapshot(reconciled)
                                    message = e.message ?: "ตอบคำเชิญร้านซักไม่สำเร็จ"
                                } finally {
                                    laundryBusy = false
                                }
                            }
                        }
                    }
                )
            }
            Spacer(Modifier.height(10.dp))
            RiderProfileSection("บัญชีและช่วยเหลือ") {
                RiderSettingRow("ตั้งค่าบัญชี", "ชื่อ เบอร์โทร และข้อมูลบัญชี", R.drawable.qg_rider_nav_user, enabled = !busy) {
                    name = displayName
                    phone = displayPhone
                    editing = true
                }
                RiderSettingDivider()
                RiderSettingRow(
                    "แจ้งปัญหา / ติดตามเรื่อง",
                    "ติดต่อฝ่ายดูแล QueueGo",
                    R.drawable.qg_rider_nav_chat
                ) { showSupport = true }
            }
            Spacer(Modifier.height(10.dp))
            RiderProfileSection("การแจ้งเตือน") {
                RiderSettingRow(
                    "การแจ้งเตือนเบื้องหลัง",
                    "รับงานและสถานะสำคัญแม้ไม่ได้เปิดหน้านี้",
                    R.drawable.qg_rider_nav_chat
                ) {
                    val intent = if (Build.VERSION.SDK_INT >= 26) Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + context.packageName))
                    runCatching { context.startActivity(intent) }
                        .onFailure { message = "เปิดการตั้งค่าการแจ้งเตือนไม่สำเร็จ" }
                }
                RiderSettingDivider()
                RiderSettingRow(
                    "ทดสอบการแจ้งเตือน",
                    "ส่งแจ้งเตือนทดสอบหลัง 7 วินาที",
                    R.drawable.qg_rider_nav_chat,
                    enabled = !busy
                ) {
                    busy = true
                    scope.launch {
                        try {
                            if (!riderNotificationsReady(context)) {
                                message = "กรุณาเปิดการแจ้งเตือนงาน QueueGo ก่อนทดสอบ"
                                return@launch
                            }
                            val bound = syncRiderNativePush(context, auth, api, SessionStore(context))
                            if (!bound) {
                                message = "ยังเชื่อมการแจ้งเตือนกับ session นี้ไม่ได้"
                                return@launch
                            }
                            api.testNativePush(auth)
                            message = "ระบบจะส่งแจ้งเตือนทดสอบหลังประมาณ 7 วินาที"
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            message = e.message ?: "ทดสอบการแจ้งเตือนไม่สำเร็จ"
                        } finally {
                            busy = false
                        }
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
            RiderProfileSection("ความเป็นส่วนตัวและบัญชี") {
                RiderSettingRow(
                    "นโยบายความเป็นส่วนตัว",
                    "การใช้ข้อมูลและการลบบัญชี",
                    R.drawable.qg_rider_nav_chat
                ) {
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(RIDER_PRIVACY_POLICY_URL))
                        .addCategory(Intent.CATEGORY_BROWSABLE)
                    runCatching { context.startActivity(intent) }
                        .onFailure { message = "ไม่สามารถเปิดนโยบายความเป็นส่วนตัวได้" }
                }
                RiderSettingDivider()
                RiderSettingRow(
                    "ลบบัญชีถาวร",
                    "ลบ Auth และข้อมูลส่วนบุคคล",
                    R.drawable.qg_rider_flow_back,
                    danger = true
                ) { deleting = true }
                RiderSettingDivider()
                RiderSettingRow(
                    "ออกจากระบบ",
                    "ออกจากบัญชีในอุปกรณ์นี้",
                    R.drawable.qg_rider_flow_back,
                    onClick = onLogout
                )
            }

            Spacer(Modifier.height(10.dp))
            RiderProfileSection("เพิ่มเติม") {
                RiderSettingRow(
                    "เครื่องมือ Rider เพิ่มเติม",
                    "รถและเอกสาร · วิธีใช้งาน · ความปลอดภัย · ผู้ช่วยเสียง · นำทาง",
                    R.drawable.qg_rider_flow_jobs,
                    trailing = {
                        Text(
                            if (showExtraTools) "⌃" else "›",
                            color = Color(0xFFB4ADB1),
                            fontSize = 21.sp
                        )
                    }
                ) { showExtraTools = !showExtraTools }

                if (showExtraTools) {
                    RiderSettingDivider()
                    RiderSettingRow(
                        "รถและเอกสาร Rider",
                        "ข้อมูลรถ · สถานะอนุมัติ · เอกสาร",
                        R.drawable.qg_rider_nav_user
                    ) { showAccountDetails = !showAccountDetails }
                    RiderSettingDivider()
                    RiderSettingRow(
                        "แนะนำบริการและวิธีใช้งาน",
                        "รับงาน · นำทาง · รับสินค้า · Market · ส่งลูกค้า · ความปลอดภัย",
                        R.drawable.qg_rider_flow_jobs
                    ) { showLearning = true }
                    RiderSettingDivider()
                    RiderSettingRow(
                        "ศูนย์ความปลอดภัย",
                        "เหตุฉุกเฉิน · แพทย์ · ตำรวจ · QueueGo Support",
                        R.drawable.qg_rider_flow_loc
                    ) { showSafety = true }
                    RiderSettingDivider()
                    RiderSettingRow(
                        "ผู้ช่วยเสียง Rider",
                        "อ่านงานใหม่และสถานะสำคัญเป็นเสียงไทย · ไม่ใช้ไมโครโฟน",
                        R.drawable.qg_rider_nav_chat,
                        trailing = {
                            Switch(
                                checked = voiceAssistantEnabled,
                                onCheckedChange = { enabled ->
                                    scope.launch {
                                        RiderVoiceAssistantSettings.setEnabled(context, auth.user.id, enabled)
                                        message = if (enabled) "เปิดผู้ช่วยเสียง Rider แล้ว" else "ปิดผู้ช่วยเสียง Rider แล้ว"
                                    }
                                }
                            )
                        }
                    ) {
                        val enabled = !voiceAssistantEnabled
                        scope.launch {
                            RiderVoiceAssistantSettings.setEnabled(context, auth.user.id, enabled)
                            message = if (enabled) "เปิดผู้ช่วยเสียง Rider แล้ว" else "ปิดผู้ช่วยเสียง Rider แล้ว"
                        }
                    }
                    RiderSettingDivider()
                    RiderSettingRow(
                        "ปุ่มลอยกลับ QueueGo",
                        "ใช้ระหว่างเปิด Google Maps เพื่อนำทาง",
                        R.drawable.qg_rider_flow_loc,
                        onClick = onNavigationSettings
                    )
                    RiderSettingDivider()
                    RiderSettingRow(
                        "ตรวจสอบระบบ Rider",
                        "ตรวจ GPS · แจ้งเตือน · อินเทอร์เน็ต · Google Maps · ปุ่มลอย",
                        R.drawable.qg_rider_flow_loc
                    ) { showDiagnostics = true }
                }
            }

            if (showExtraTools && showAccountDetails) {
                Spacer(Modifier.height(9.dp))
                RiderPassengerLicenseCard(auth, api)
                RiderReverificationCard(
                    auth = auth,
                    api = api,
                    modifier = Modifier.padding(top = 9.dp)
                )
                RiderVehicleInspectionCard(
                    auth = auth,
                    api = api,
                    modifier = Modifier.padding(top = 9.dp)
                )
                RiderVehiclesCard(
                    auth = auth,
                    api = api,
                    online = snapshot?.online == true,
                    onSelected = {
                        scope.launch {
                            try {
                                onSnapshot(api.riderSnapshot(auth))
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Exception) {
                                message = "เปลี่ยนรถแล้ว แต่โหลดโปรไฟล์ล่าสุดไม่สำเร็จ"
                            }
                        }
                    },
                    modifier = Modifier.padding(top = 9.dp)
                )
                RiderDocumentReadinessCard(
                    auth = auth,
                    api = api,
                    modifier = Modifier.padding(top = 9.dp)
                )
                RiderInsuranceCard(
                    auth = auth,
                    api = api,
                    modifier = Modifier.padding(top = 9.dp)
                )
                RiderBenefitsCard(
                    auth = auth,
                    api = api,
                    modifier = Modifier.padding(top = 9.dp)
                )
            }

            if (showExtraTools && BuildConfig.DEBUG) {
                Spacer(Modifier.height(10.dp))
                com.queuego.shared.QgTestBuildInfo(
                    "Rider",
                    BuildConfig.VERSION_NAME,
                    BuildConfig.VERSION_CODE,
                    BuildConfig.GIT_SHA,
                    BuildConfig.BUILT_UTC,
                    BuildConfig.BUILD_TYPE
                )
            }
        }
        message?.let {
            Box(Modifier.align(Alignment.BottomCenter).padding(horizontal = 16.dp, vertical = 82.dp).widthIn(max = 430.dp)
                .background(Color(0xFF19171A), RoundedCornerShape(14.dp)).padding(horizontal = 15.dp, vertical = 11.dp)) {
                Text(it, color = Color.White, fontSize = 12.sp)
            }
        }
    }
    if (showLearning) Dialog(onDismissRequest = { showLearning = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            Modifier.padding(14.dp).widthIn(max = 620.dp).fillMaxWidth(),
            shape = RoundedCornerShape(24.dp),
            color = Color.White
        ) {
            RiderLearningCenterScreen(
                onClose = { showLearning = false },
                modifier = Modifier.fillMaxWidth()
            )
        }
    }

    if (showSafety) Dialog(onDismissRequest = { showSafety = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            Modifier.padding(14.dp).widthIn(max = 620.dp).fillMaxWidth(),
            shape = RoundedCornerShape(24.dp),
            color = Color.White
        ) {
            RiderSafetyScreen(
                auth = auth,
                api = api,
                activeJob = snapshot?.activeJob,
                onSupport = {
                    showSafety = false
                    showSupport = true
                },
                onClose = { showSafety = false },
                modifier = Modifier.fillMaxWidth()
            )
        }
    }

    if (showSupport) Dialog(onDismissRequest = { showSupport = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.padding(14.dp).widthIn(max = 620.dp).fillMaxWidth().imePadding(), shape = RoundedCornerShape(24.dp), color = Color.White) {
            RiderSupportScreen(auth = auth, activeJob = snapshot?.activeJob, history = history,
                onBack = { showSupport = false }, modifier = Modifier.fillMaxWidth())
        }
    }
    if (showDiagnostics) Dialog(onDismissRequest = { showDiagnostics = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            Modifier.padding(14.dp).widthIn(max = 620.dp).fillMaxWidth(),
            shape = RoundedCornerShape(24.dp),
            color = Color.White
        ) {
            RiderDiagnosticsScreen(
                onClose = { showDiagnostics = false },
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
    if (editing) Dialog(onDismissRequest = { if (!busy) editing = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.padding(14.dp).widthIn(max = 520.dp).fillMaxWidth().imePadding(), shape = RoundedCornerShape(24.dp), color = Color.White) {
            Column(Modifier.heightIn(max = (LocalConfiguration.current.screenHeightDp * .9f).dp).verticalScroll(rememberScrollState()).padding(16.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("ตั้งค่าบัญชี", fontSize = 18.sp, fontWeight = FontWeight.Bold)
                        Text("ข้อมูลที่ Rider ใช้ติดต่อและแสดงในระบบ", fontSize = 10.sp, color = QgMuted)
                    }
                    IconButton(onClick = { editing = false }, enabled = !busy) { Text("✕", color = QgRed) }
                }
                RiderAccountField("ชื่อที่แสดง", name, { if (it.length <= 100) name = it }, !busy, false)
                RiderAccountField("เบอร์โทรศัพท์", phone, { phone = it.filter(Char::isDigit).take(10) }, !busy, true)
                Column(Modifier.fillMaxWidth().background(Color(0xFFFAF7F8), RoundedCornerShape(14.dp)).padding(12.dp)) {
                    Text("ข้อมูลรถที่อนุมัติ", color = QgMuted, fontSize = 10.sp)
                    Text(riderVehicleLabel(profile?.vehicleType) + (profile?.vehiclePlate?.let { " · $it" } ?: ""), fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    Text("หากต้องการเปลี่ยนรถหรือทะเบียน ให้แจ้งฝ่ายดูแลเพื่อป้องกันข้อมูลอนุมัติไม่ตรงกับรถที่ใช้งานจริง", fontSize = 10.sp, color = QgMuted)
                }
                Text("หน้านี้แก้เฉพาะชื่อที่แสดงและเบอร์โทร ไม่เปลี่ยนสถานะอนุมัติ เอกสารยืนยันตัวตน ข้อมูลรถที่ผ่านการตรวจ หรือบัญชีการเงิน",
                    fontSize = 10.sp, color = QgMuted, modifier = Modifier.padding(vertical = 12.dp))
                Button(onClick = {
                    busy = true
                    scope.launch {
                        try {
                            api.updateAccount(auth, name, phone)
                            onSnapshot(api.riderSnapshot(auth))
                            editing = false
                            message = "บันทึกการตั้งค่าแล้ว"
                        } catch (e: CancellationException) { throw e } catch (e: Exception) { message = e.message ?: "บันทึกการตั้งค่าไม่สำเร็จ" } finally { busy = false }
                    }
                }, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp), shape = RoundedCornerShape(18.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFF04455))) {
                    Text(if (busy) "กำลังบันทึก…" else "บันทึกการตั้งค่า", fontWeight = FontWeight.Black)
                }
                message?.let { Text(it, color = QgRed, fontSize = 11.sp, modifier = Modifier.padding(top = 8.dp)) }
            }
        }
    }
    if (deleting) Dialog(onDismissRequest = { if (!deletionBusy) deleting = false }) {
        Surface(shape = RoundedCornerShape(24.dp), color = Color.White) {
            Column(Modifier.padding(16.dp)) {
                // Reuse existing deletion confirmations/API and cleanup; opening this never deletes.
                QgAccountDeletionSection(accessToken = auth.session.accessToken, onDeleted = onLogout, onBusyChange = { deletionBusy = it })
                TextButton(onClick = { deleting = false }, enabled = !deletionBusy, modifier = Modifier.align(Alignment.End)) { Text("ปิด") }
            }
        }
    }
}

@Composable
private fun RiderProfileSection(title: String, content: @Composable () -> Unit) {
    Column {
        Text(
            title,
            color = Color(0xFF898287),
            fontWeight = FontWeight.Black,
            fontSize = 9.sp,
            letterSpacing = 0.2.sp,
            modifier = Modifier.padding(horizontal = 2.dp)
        )
        Spacer(Modifier.height(5.dp))
        Card(
            Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            border = BorderStroke(1.dp, Color(0xFFEEE6E8)),
            colors = CardDefaults.cardColors(containerColor = Color.White),
            elevation = CardDefaults.cardElevation(defaultElevation = 0.dp)
        ) {
            Column { content() }
        }
    }
}

@Composable
private fun RiderSettingRow(title: String, detail: String, icon: Int, enabled: Boolean = true, green: Boolean = false,
    danger: Boolean = false, trailing: (@Composable () -> Unit)? = null, onClick: () -> Unit) {
    val color = if (danger) QgRed else if (green) Color(0xFF14A35C) else Color(0xFF777177)
    val iconBackground = when {
        danger -> Color(0xFFFFF0F3)
        green -> Color(0xFFEDF9F2)
        else -> Color(0xFFF7F4F5)
    }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp)
    ) {
        Box(
            Modifier
                .size(34.dp)
                .background(iconBackground, RoundedCornerShape(11.dp)),
            contentAlignment = Alignment.Center
        ) {
            Icon(painterResource(icon), contentDescription = null, tint = color, modifier = Modifier.size(20.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(
                title,
                color = if (danger) QgRed else Color(0xFF211E20),
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold
            )
            Text(
                detail,
                color = Color(0xFF8A8387),
                fontSize = 8.5.sp,
                lineHeight = 12.sp,
                modifier = Modifier.padding(top = 2.dp)
            )
        }
        if (trailing != null) trailing() else Text("›", color = Color(0xFFB4ADB1), fontSize = 21.sp)
    }
}

@Composable
private fun RiderSettingDivider() { HorizontalDivider(color = Color(0xFFF0EAEC)) }

@Composable
private fun RiderProfilePill(online: Boolean, offlineLabel: String = "ออฟไลน์") {
    Text(if (online) "ออนไลน์" else offlineLabel, fontSize = 8.5.sp, fontWeight = FontWeight.ExtraBold,
        color = if (online) Color(0xFF15955A) else Color(0xFF85878C),
        modifier = Modifier.background(if (online) Color(0xFFEEF8F2) else Color(0xFFF2F2F3), RoundedCornerShape(99.dp)).padding(horizontal = 7.dp, vertical = 4.dp))
}

@Composable
private fun RiderAccountField(label: String, value: String, change: (String) -> Unit, enabled: Boolean, phone: Boolean) {
    Column(Modifier.fillMaxWidth().padding(vertical = 9.dp)) {
        Text(label, fontSize = 11.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(6.dp))
        Surface(shape = RoundedCornerShape(15.dp), border = BorderStroke(1.dp, Color(0xFFE6DFE2)), color = Color.White) {
            BasicTextField(value, change, enabled = enabled, singleLine = true, cursorBrush = SolidColor(QgRed),
                textStyle = androidx.compose.ui.text.TextStyle(fontSize = 16.sp, color = Color(0xFF17171B)),
                keyboardOptions = KeyboardOptions(keyboardType = if (phone) KeyboardType.Phone else KeyboardType.Text),
                modifier = Modifier.fillMaxWidth().height(50.dp),
                decorationBox = { inner -> Box(Modifier.fillMaxSize().padding(horizontal = 14.dp), contentAlignment = Alignment.CenterStart) { inner() } })
        }
    }
}

internal fun riderComplimentLabel(key: String): String = when (key) {
    "polite" -> "สุภาพ"
    "fast" -> "ส่งไว"
    "careful" -> "ดูแลสินค้า"
    "professional" -> "มืออาชีพ"
    "friendly" -> "เป็นมิตร"
    "helpful" -> "ช่วยเหลือดี"
    else -> key
}

private fun riderVehicleLabel(type: String?): String = when (type) {
    "motorcycle" -> "รถจักรยานยนต์"
    "car" -> "รถยนต์"
    "bicycle" -> "จักรยาน"
    "saleng" -> "รถซาเล้ง"
    null, "" -> "รถที่อนุมัติ"
    else -> type
}

@Composable
internal fun RiderSettingDestinationRow(enabled: Boolean, onClick: () -> Unit) {
    RiderSettingRow("ปลายทางของฉัน", "ตั้งค่าความต้องการเส้นทางรับงาน", R.drawable.qg_rider_flow_loc,
        enabled = enabled, onClick = onClick)
}
