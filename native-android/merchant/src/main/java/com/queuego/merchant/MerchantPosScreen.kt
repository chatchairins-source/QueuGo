package com.queuego.merchant

import com.queuego.shared.queueGoUserMessage

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.RectF
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.print.pdf.PrintedPdfDocument
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.google.zxing.BarcodeFormat
import com.google.zxing.MultiFormatWriter
import com.queuego.shared.NativeAuth
import com.queuego.shared.NativeOrderRealtime
import com.queuego.shared.NativePrintQueue
import com.queuego.shared.QueueGoHttpException
import com.queuego.shared.NativeRealtimeSubscription
import com.queuego.shared.QgCard
import com.queuego.shared.QgGreen
import com.queuego.shared.QgIcon
import com.queuego.shared.QgIconButton
import com.queuego.shared.QgInk
import com.queuego.shared.QgMuted
import com.queuego.shared.QgRed
import com.queuego.shared.QgRemoteImage
import com.queuego.shared.QgSectionTitle
import com.queuego.shared.QgStatusPill
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import java.util.UUID

private val posRoles = listOf(
    "WAITER" to "พนักงานเสิร์ฟ",
    "CASHIER" to "แคชเชียร์",
    "KITCHEN" to "ครัว"
)

private val posPaymentMethods = listOf(
    "cash" to "เงินสด",
    "bank_transfer" to "โอนเงิน",
    "promptpay" to "พร้อมเพย์",
    "card" to "บัตร",
    "other" to "อื่น ๆ"
)

@Composable
fun MerchantPosScreen(
    auth: NativeAuth,
    onBack: () -> Unit,
    backLabel: String = "ย้อนกลับ",
    unreadNotifications: Int,
    onNavigateApp: (String) -> Unit,
    showMerchantAppShortcuts: Boolean = true
) {
    val context = LocalContext.current
    val barcodeFocusRequester = remember { FocusRequester() }
    var barcodeRequestId by remember { mutableLongStateOf(0L) }
    val softwareKeyboardController = LocalSoftwareKeyboardController.current
    val api = remember { MerchantPosApi(MerchantPosPendingStore(context.noBackupFilesDir.resolve("queuego-pos-edit-pending"))) }
    val merchantApi = remember { MerchantApi() }
    val cashMovementStore = remember(context) { MerchantPosCashMovementStore(context) }
    val offlineDraftStore = remember { MerchantPosOfflineDraftStore(context.noBackupFilesDir.resolve("queuego-pos-offline-drafts")) }
    val realtime = remember { NativeOrderRealtime() }
    val refreshMutex = remember { Mutex() }
    val printQueue = remember { NativePrintQueue() }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val printerStore = remember { MerchantPrinterStore(context) }
    val printBridge = remember { MerchantPrintBridge() }

    var snapshot by remember { mutableStateOf<PosSnapshot?>(null) }
    var snapshotActorId by remember { mutableStateOf<String?>(null) }
    var snapshotLoading by remember { mutableStateOf(true) }
    var selectedBillId by rememberSaveable { mutableStateOf<String?>(null) }
    // Only an authenticated, refreshed PAID + CLOSED bill may be previewed or printed.
    var receiptDialogBillId by rememberSaveable { mutableStateOf<String?>(null) }
    var view by rememberSaveable { mutableStateOf("counter") }
    com.queuego.shared.QgBannerPage("pos_" + view, priority = 2)
    var mode by rememberSaveable { mutableStateOf("TAKEAWAY") }
    var tableId by rememberSaveable { mutableStateOf<String?>(null) }
    var noTable by rememberSaveable { mutableStateOf(false) }
    var note by rememberSaveable { mutableStateOf("") }
    var search by rememberSaveable { mutableStateOf("") }
    var scannedCode by rememberSaveable { mutableStateOf("") }
    var scannedProduct by remember(auth.session.authUserId) { mutableStateOf<PosProduct?>(null) }
    var scanStatus by remember(auth.session.authUserId) { mutableStateOf<String?>(null) }
    var scanLoading by remember(auth.session.authUserId) { mutableStateOf(false) }
    var bestSellerNames by remember(auth.session.authUserId) { mutableStateOf<Set<String>>(emptySet()) }
    var selectedPosCategory by rememberSaveable { mutableStateOf("all") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var pendingReportCsv by remember { mutableStateOf<String?>(null) }
    val reportCsvLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("text/csv")
    ) { uri ->
        val csv = pendingReportCsv
        pendingReportCsv = null
        if (uri != null && csv != null) {
            scope.launch(Dispatchers.IO) {
                val result = runCatching {
                    val output = context.contentResolver.openOutputStream(uri)
                        ?: error("ไม่สามารถเปิดไฟล์สำหรับบันทึกรายงาน POS")
                    output.use { stream -> stream.write(csv.toByteArray(Charsets.UTF_8)) }
                }
                withContext(Dispatchers.Main) {
                    message = result.fold(
                        onSuccess = { "บันทึกรายงาน POS CSV แล้ว" },
                        onFailure = { "บันทึก CSV ไม่สำเร็จ: " + (it.message ?: "ข้อผิดพลาด") }
                    )
                }
            }
        }
    }
    var pendingQrBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var qrActionMessage by remember { mutableStateOf<String?>(null) }
    val qrSaveLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("image/png")
    ) { uri ->
        val bitmap = pendingQrBitmap
        pendingQrBitmap = null
        if (uri != null && bitmap != null) {
            scope.launch(Dispatchers.IO) {
                val result = runCatching {
                    val output = context.contentResolver.openOutputStream(uri)
                        ?: error("ไม่สามารถเปิดไฟล์สำหรับบันทึก QR Code")
                    output.use { stream ->
                        check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)) {
                            "สร้างไฟล์ PNG ไม่สำเร็จ"
                        }
                    }
                }
                withContext(Dispatchers.Main) {
                    val resultText = result.fold(
                        onSuccess = { "บันทึก QR Code แล้ว" },
                        onFailure = { "บันทึก QR Code ไม่สำเร็จ: " + (it.message ?: "ข้อผิดพลาด") }
                    )
                    qrActionMessage = resultText
                    message = resultText
                }
            }
        }
    }
    var pendingEdit by remember { mutableStateOf<PosEditIntent?>(null) }
    var pendingEditError by remember { mutableStateOf<String?>(null) }
    var offlineDraft by remember { mutableStateOf<PosOfflineDraft?>(null) }
    var draftDeviceId by remember { mutableStateOf<String?>(null) }
    var offlineCatalogOnly by remember { mutableStateOf(false) }
    var networkValidated by remember { mutableStateOf(false) }
    var confirmDraftSubmit by remember { mutableStateOf(false) }
    var confirmDraftDiscard by remember { mutableStateOf(false) }
    var deliveryShop by remember(auth.user.id) { mutableStateOf<MerchantShop?>(null) }
    var deliveryLoading by remember(auth.user.id) { mutableStateOf(false) }

    LaunchedEffect(auth.session.authUserId, busy) {
        if (!busy) {
            try {
                pendingEdit = api.pendingEdit(auth)
                pendingEditError = null
            } catch (failure: Exception) {
                pendingEditError = failure.message ?: "อ่านรายการ POS ค้างไม่สำเร็จ"
            }
        }
    }

    LaunchedEffect(auth.session.authUserId, offlineDraftStore) {
        snapshot = null
        snapshotActorId = null
        offlineCatalogOnly = false
        selectedBillId = null
        offlineDraft = null
        draftDeviceId = null
        try {
            val device = withContext(Dispatchers.IO) { offlineDraftStore.deviceId() }
            draftDeviceId = device
            offlineDraft = withContext(Dispatchers.IO) {
                offlineDraftStore.loadForActor(auth.session.authUserId, device)
            }
        } catch (failure: Exception) {
            message = queueGoUserMessage(failure, "อ่านร่าง POS ไม่สำเร็จ")
        }
    }

    var pendingPosRequestId by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingPosProductId by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingPosType by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingPosTableId by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingPosNote by rememberSaveable { mutableStateOf<String?>(null) }

    var paymentMethod by rememberSaveable { mutableStateOf("cash") }
    var paymentMethodMenu by remember { mutableStateOf(false) }
    var cashReceived by rememberSaveable { mutableStateOf("") }
    // Tender is bill-specific: also clear it when selection changes from table navigation,
    // a server refresh, an offline draft or a restored signed-in session.
    LaunchedEffect(auth.session.authUserId, selectedBillId) {
        cashReceived = ""
    }
    var cashShift by remember(auth.session.authUserId) { mutableStateOf<PosCashShift?>(null) }
    var cashShiftError by remember(auth.session.authUserId) { mutableStateOf<String?>(null) }
    var cashShiftPending by remember { mutableStateOf(false) }
    var openingCash by rememberSaveable { mutableStateOf("0") }
    var countedCash by rememberSaveable { mutableStateOf("") }
    var cashMovementAmount by rememberSaveable { mutableStateOf("") }
    var cashMovementReason by rememberSaveable { mutableStateOf("") }
    var pendingCashMovement by remember(auth.session.authUserId, snapshot?.shopId) {
        mutableStateOf(snapshot?.shopId?.let { cashMovementStore.load(it, auth.session.authUserId) })
    }
    val pendingCashMovementType = pendingCashMovement?.type
    val pendingCashMovementAmount = pendingCashMovement?.amount?.toString()
    val pendingCashMovementReason = pendingCashMovement?.reason
    val pendingCashMovementRequestId = pendingCashMovement?.requestId
    val pendingCashMovementShopId = pendingCashMovement?.shopId
    val pendingCashMovementActorId = pendingCashMovement?.actorId

    var discountOpen by remember { mutableStateOf(false) }
    var discountText by rememberSaveable { mutableStateOf("") }
    var cancelOpen by remember { mutableStateOf(false) }
    var cancelReason by rememberSaveable { mutableStateOf("") }
    var refundTarget by remember { mutableStateOf<PosBill?>(null) }
    var refundReason by rememberSaveable { mutableStateOf("") }
    var priceTarget by remember { mutableStateOf<PosProduct?>(null) }
    var priceText by rememberSaveable { mutableStateOf("") }
    var optionTarget by remember { mutableStateOf<PosProduct?>(null) }

    var tableDialog by remember { mutableStateOf(false) }
    var editingTable by remember { mutableStateOf<PosTable?>(null) }
    var tableLabel by rememberSaveable { mutableStateOf("") }
    var tableActive by rememberSaveable { mutableStateOf(true) }
    var qrTable by remember { mutableStateOf<PosTable?>(null) }

    var reportDays by rememberSaveable { mutableStateOf(1) }
    var report by remember { mutableStateOf<PosOwnerDashboard?>(null) }
    var itemSalesReport by remember { mutableStateOf<PosItemSalesReport?>(null) }
    var taxSettings by remember { mutableStateOf(PosTaxSettings()) }
    var taxRateText by rememberSaveable { mutableStateOf("7.00") }
    var taxSettingsLoaded by remember { mutableStateOf(false) }
    var taxSettingsLoading by remember { mutableStateOf(false) }
    var taxSettingsError by remember { mutableStateOf<String?>(null) }
    var taxReloadAttempt by remember { mutableStateOf(0) }
    var merchantCredit by remember(auth.session.authUserId) { mutableStateOf<PosMerchantCreditSummary?>(null) }
    var merchantCreditError by remember(auth.session.authUserId) { mutableStateOf<String?>(null) }
    var merchantCreditLoading by remember { mutableStateOf(false) }
    var merchantCreditReload by remember { mutableStateOf(0) }


    var historyDate by rememberSaveable { mutableStateOf(LocalDate.now(ZoneId.of("Asia/Bangkok")).toString()) }
    var historyType by rememberSaveable { mutableStateOf("ALL") }
    var historyTypeMenu by remember { mutableStateOf(false) }
    var history by remember { mutableStateOf<List<PosHistoryRow>>(emptyList()) }


    var inviteRole by rememberSaveable { mutableStateOf("WAITER") }
    var inviteRoleMenu by remember { mutableStateOf(false) }
    var inviteSecret by rememberSaveable { mutableStateOf("") }

    var printerSettings by remember { mutableStateOf(MerchantPrinterSettings()) }
    var printerSettingsLoaded by remember { mutableStateOf(false) }
    var printerBaseline by remember { mutableStateOf<Map<String, Pair<String?, String?>>?>(null) }
    var pendingPrintCount by remember { mutableStateOf(0) }
    val printBusy = pendingPrintCount > 0

    LaunchedEffect(printerStore) {
        printerSettings = withContext(Dispatchers.IO) { printerStore.load() }
        printerSettingsLoaded = true
    }

    fun can(permission: String): Boolean {
        val s = snapshot ?: return false
        return s.owner || s.currentStaff?.allows(permission) == true
    }

    fun sendToPrinter(
        settings: MerchantPrinterSettings,
        type: String,
        text: String,
        printedKey: String? = null,
        billId: String? = null,
        force: Boolean = false,
        successMessage: String
    ) {
        val snap = snapshot ?: return
        // Manual double taps are rejected synchronously; automatic jobs queue instead of disappearing.
        if ((force || type == "test") && printBusy) return
        pendingPrintCount++
        scope.launch {
            try {
                val sent = printQueue.submit(
                    key = printedKey,
                    force = force,
                    wasPrinted = { key ->
                        withContext(Dispatchers.IO) { printerStore.wasPrinted(key) }
                    },
                    markPrinted = printerStore::markPrinted
                ) {
                    // Refresh through the authenticated Production API before sending shop data externally.
                    val fresh = api.snapshot(auth)
                    require(fresh.shopId == snap.shopId) { "สิทธิ์ร้านเปลี่ยนแล้ว กรุณาโหลด POS ใหม่" }
                    val ticket = if (billId == null) text else {
                        val bill = fresh.bills.firstOrNull { it.id == billId }
                            ?: error("ไม่พบบิล กรุณาโหลด POS ใหม่")
                        val currentKey = if (type == "kitchen") merchantKitchenPrintKey(fresh, bill)
                            else merchantReceiptPrintKey(fresh, bill)
                        require(currentKey != null) { "สถานะบิลเปลี่ยนแล้ว กรุณาโหลด POS ใหม่ก่อนพิมพ์" }
                        if (type == "kitchen") {
                            val prefix = "kitchen:" + fresh.shopId + ":" + bill.id + ":"
                            val batch = printedKey?.takeIf { it.startsWith(prefix) }
                                ?.removePrefix(prefix)?.toIntOrNull()
                            require(batch != null && fresh.linesByOrder[bill.id].orEmpty().any { it.batch == batch }) {
                                "ไม่พบชุดครัวที่ต้องการพิมพ์ กรุณาโหลด POS ใหม่"
                            }
                            merchantKitchenTicket(fresh, bill, batch)
                        } else {
                            require(currentKey == printedKey) { "บิลเปลี่ยนแล้ว กรุณาโหลด POS ใหม่" }
                            merchantReceiptTicket(fresh, bill)
                        }
                    }
                    printBridge.print(settings, type, ticket, fresh.shopId, fresh.shopName)
                }
                if (sent) message = successMessage
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = (failure.message ?: "พิมพ์ไม่สำเร็จ") +
                    " · ตรวจเครื่องพิมพ์ก่อนกดพิมพ์ซ้ำ ระบบไม่ส่งซ้ำอัตโนมัติเมื่อผลไม่แน่นอน"
            } finally {
                pendingPrintCount--
            }
        }
    }

    suspend fun refreshSnapshot(select: String? = selectedBillId, committedMessage: String? = null) = refreshMutex.withLock {
        networkValidated = posNetworkValidated(context)
        if (snapshot == null) snapshotLoading = true
        try {
            val fresh = api.snapshot(auth)
            snapshot = fresh
            snapshotActorId = auth.session.authUserId
            if (merchantPosIsReadFailureMessage(message)) message = null
            offlineCatalogOnly = false
            draftDeviceId?.let { device -> runCatching {
                withContext(Dispatchers.IO) {
                    offlineDraftStore.saveCatalog(PosOfflineCatalog(auth.session.authUserId, fresh.shopId,
                        device, fresh.shopName, System.currentTimeMillis(), fresh.products, fresh.tables))
                }
            } }
            val device = draftDeviceId
            if (device != null) {
                val savedDraft = withContext(Dispatchers.IO) {
                    offlineDraftStore.load(PosOfflineDraftScope(auth.session.authUserId, fresh.shopId, device))
                }
                offlineDraft = savedDraft?.takeIf { it.shopId == fresh.shopId }
                if (savedDraft != null && savedDraft.shopId != fresh.shopId) {
                    message = "ร่าง POS อยู่คนละร้านกับบัญชีปัจจุบัน จึงยังเปิดหรือส่งไม่ได้"
                }
            }
            selectedBillId = select?.takeIf { id -> fresh.bills.any { it.id == id && it.open } }
            if (selectedBillId == null && mode == "DINE_IN" && tableId != null) {
                selectedBillId = fresh.bills.firstOrNull { it.open && it.tableId == tableId }?.id
            }
            qrTable = qrTable?.let { old -> fresh.tables.firstOrNull { it.id == old.id } }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            if (failure is PosAccessDeniedException ||
                (failure is QueueGoHttpException && failure.statusCode in setOf(401, 403))) {
                snapshot = null
                snapshotActorId = null
                offlineCatalogOnly = false
                qrTable = null
            } else if (snapshot == null && draftDeviceId != null) {
                val cached = runCatching {
                    withContext(Dispatchers.IO) {
                        offlineDraftStore.loadCatalog(auth.session.authUserId, draftDeviceId!!)
                    }
                }.getOrNull()
                if (cached != null) {
                    snapshot = PosSnapshot(shopId = cached.shopId, shopName = cached.shopName, owner = false,
                        currentStaff = null, staff = emptyList(), products = cached.products,
                        tables = cached.tables, bills = emptyList(), linesByOrder = emptyMap())
                    snapshotActorId = auth.session.authUserId
                    offlineCatalogOnly = true
                    selectedBillId = null
                    offlineDraft = runCatching {
                        withContext(Dispatchers.IO) {
                            offlineDraftStore.load(PosOfflineDraftScope(auth.session.authUserId, cached.shopId, draftDeviceId!!))
                        }
                    }.getOrNull()
                    message = "ออฟไลน์ · ใช้แคตตาล็อกที่บันทึกไว้สร้างร่างเท่านั้น · ยังไม่สร้างบิลหรือรับเงิน"
                } else message = merchantPosLoadError(failure)
            } else {
                networkValidated = posNetworkValidated(context)
                message = merchantPosLoadError(failure)
            }
            if (committedMessage != null) {
                message = "$committedMessage · ${message ?: "โหลดข้อมูลล่าสุดไม่สำเร็จ"} · ตรวจข้อมูลก่อนทำรายการต่อ"
            }
        } finally {
            snapshotLoading = false
        }
    }

    fun reload(select: String? = selectedBillId) {
        scope.launch { refreshSnapshot(select) }
    }

    fun runMutation(
        success: String,
        select: String? = selectedBillId,
        block: suspend () -> Unit
    ) {
        if (busy) return
        if (pendingEdit != null || pendingEditError != null) {
            message = "กรุณากดตรวจรายการ POS ค้างก่อนทำรายการอื่น"
            return
        }
        busy = true
        message = null
        scope.launch {
            var committed = false
            try {
                block()
                committed = true
                message = success
                refreshSnapshot(select, success)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = if (committed) "$success · โหลดข้อมูลล่าสุดไม่สำเร็จ กรุณากดรีเฟรชก่อนทำรายการต่อ"
                    else failure.message ?: "บันทึกไม่สำเร็จ"
            } finally {
                busy = false
            }
        }
    }

    // QR rotation is a write. Reconcile its exact token with a read-only snapshot
    // after an uncertain response; never rotate a second time automatically.
    fun createTableQr(table: PosTable) {
        if (busy) return
        qrTable = table
        busy = true
        message = null
        scope.launch {
            try {
                val token = api.rotateTableQr(auth, table.id)
                refreshSnapshot(selectedBillId)
                val refreshed = snapshot?.tables?.firstOrNull { it.id == table.id }
                val serverTable = refreshed?.takeIf { !it.qrToken.isNullOrBlank() }
                qrTable = serverTable ?: table.copy(qrToken = token)
                message = if (serverTable != null) {
                    "สร้าง QR Code แล้ว"
                } else {
                    "เซิร์ฟเวอร์ยืนยัน QR Code แล้ว แต่โหลดรายการโต๊ะล่าสุดไม่สำเร็จ กรุณาโหลด POS ใหม่"
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                // The RPC may have committed before timing out. Check the existing table
                // once and keep the same token if the server already created it.
                refreshSnapshot(selectedBillId)
                val refreshed = snapshot?.tables?.firstOrNull { it.id == table.id }
                if (!refreshed?.qrToken.isNullOrBlank()) {
                    qrTable = refreshed
                    message = "QR Code ยืนยันจากเซิร์ฟเวอร์แล้ว"
                } else {
                    qrTable = refreshed ?: table
                    message = "ยังยืนยันผลการสร้าง QR Code ไม่ได้ กรุณาตรวจสอบโต๊ะก่อนลองใหม่: " +
                        (failure.message ?: "ข้อผิดพลาด")
                }
            } finally {
                busy = false
            }
        }
    }

    fun savePosTable(id: String?, label: String, active: Boolean) {
        if (busy) return
        if (pendingEdit != null || pendingEditError != null) {
            message = "กรุณากดตรวจรายการ POS ค้างก่อนทำรายการอื่น"
            return
        }
        val normalizedLabel = label.trim()
        val previousIds = snapshot?.tables?.map { it.id }?.toSet().orEmpty()
        busy = true
        message = null
        scope.launch {
            var savedId: String? = null
            var qrToken: String? = null
            var qrError: String? = null
            try {
                val createdId = api.saveTable(auth, id, normalizedLabel, active)
                savedId = createdId
                tableDialog = false
                if (id == null) {
                    try {
                        qrToken = api.rotateTableQr(auth, createdId)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (failure: Exception) {
                        qrError = failure.message ?: "สร้าง QR Code ไม่สำเร็จ"
                    }
                }
                refreshSnapshot(selectedBillId)
                val refreshed = snapshot?.tables?.firstOrNull { it.id == createdId }
                if (id == null) {
                    val serverTableWithQr = refreshed?.takeIf {
                        !it.qrToken.isNullOrBlank() && (qrToken == null || it.qrToken == qrToken)
                    }
                    val createdTable = when {
                        serverTableWithQr != null -> serverTableWithQr
                        qrToken != null -> PosTable(createdId, normalizedLabel, active, qrToken)
                        else -> refreshed ?: PosTable(createdId, normalizedLabel, active, null)
                    }
                    qrTable = createdTable
                    message = when {
                        !createdTable.qrToken.isNullOrBlank() -> "สร้างโต๊ะและ QR Code แล้ว"
                        refreshed != null -> "สร้างโต๊ะแล้ว แต่ QR Code ยังไม่พร้อม" +
                            (qrError?.let { " · " + it } ?: " · กดสร้าง QR Code เพื่อลองอีกครั้ง")
                        else -> "เซิร์ฟเวอร์ยืนยันการสร้างโต๊ะแล้ว แต่โหลดรายการล่าสุดไม่สำเร็จ กรุณากดโหลด POS ใหม่ก่อนสร้างซ้ำ"
                    }
                } else {
                    message = if (refreshed?.label == normalizedLabel && refreshed.active == active) {
                        "บันทึกโต๊ะแล้ว"
                    } else {
                        "เซิร์ฟเวอร์บันทึกโต๊ะแล้ว แต่โหลดข้อมูลล่าสุดไม่สำเร็จ กรุณากดโหลด POS ใหม่ก่อนลองซ้ำ"
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                // Do not repeat a timed-out create. First read the shop's tables and
                // reconcile a newly visible table with this exact label.
                val knownRejection = failure is QueueGoHttpException && failure.statusCode in 400..499
                if (id == null && savedId == null && !knownRejection) {
                    refreshSnapshot(selectedBillId)
                    val candidates = snapshot?.tables.orEmpty().filter {
                        it.id !in previousIds && it.label.trim().equals(normalizedLabel, ignoreCase = true)
                    }
                    if (candidates.size == 1) {
                        val candidate = candidates.single()
                        tableDialog = false
                        var confirmedToken = candidate.qrToken
                        if (confirmedToken.isNullOrBlank()) {
                            try {
                                confirmedToken = api.rotateTableQr(auth, candidate.id)
                            } catch (cancelled: CancellationException) {
                                throw cancelled
                            } catch (qrFailure: Exception) {
                                qrError = qrFailure.message ?: "สร้าง QR Code ไม่สำเร็จ"
                            }
                            refreshSnapshot(selectedBillId)
                        }
                        val latest = snapshot?.tables?.firstOrNull { it.id == candidate.id }
                        qrTable = latest?.takeIf { !it.qrToken.isNullOrBlank() }
                            ?: PosTable(candidate.id, candidate.label, candidate.active, confirmedToken)
                        message = if (!qrTable?.qrToken.isNullOrBlank()) {
                            "สร้างโต๊ะและ QR Code ยืนยันจากเซิร์ฟเวอร์แล้ว"
                        } else {
                            "ยืนยันว่าโต๊ะถูกสร้างแล้ว แต่ QR Code ยังไม่พร้อม" +
                                (qrError?.let { " · " + it } ?: " · ตรวจสอบโต๊ะก่อนลองสร้าง QR อีกครั้ง")
                        }
                    } else {
                        tableDialog = false
                        message = "ผลบันทึกโต๊ะยังไม่ชัดเจน กรุณาโหลดรายการโต๊ะและตรวจสอบก่อนสร้างซ้ำ: " +
                            (failure.message ?: "ข้อผิดพลาด")
                    }
                } else {
                    message = queueGoUserMessage(failure, "บันทึกโต๊ะไม่สำเร็จ")
                }
            } finally {
                busy = false
            }
        }
    }

    fun addPosProduct(product: PosProduct, optionsJson: String? = null) {
        if (busy) return
        val currentProduct = snapshot?.products?.firstOrNull { it.id == product.id }
        if (currentProduct == null || currentProduct != product || !currentProduct.available || posProductSoldOut(currentProduct)) {
            message = "สินค้าไม่พร้อมขาย กรุณาโหลดข้อมูลสินค้าใหม่"
            return
        }
        val online = posNetworkValidated(context)
        if (online && !can("receive_order")) {
            message = "บัญชีนี้ไม่มีสิทธิ์รับออเดอร์"
            return
        }
        if (optionsJson == null && product.optionGroups.isNotEmpty()) {
            optionTarget = product
            return
        }
        if (mode == "DINE_IN" && tableId == null && !noTable) {
            message = "เลือกโต๊ะหรือไม่ระบุโต๊ะก่อน"
            return
        }

        if (!online || offlineDraft != null || offlineCatalogOnly) {
            val snap = snapshot
            val device = draftDeviceId
            if (snap == null || snapshotActorId != auth.session.authUserId || device == null) {
                message = "ออฟไลน์: โหลด POS ออนไลน์หนึ่งครั้งก่อน จึงจะบันทึกร่างสินค้าได้"
                return
            }
            if (selectedBillId != null) {
                message = "ออกจากบิลจริงก่อนเพิ่มสินค้าในร่างออฟไลน์"
                return
            }
            val scopeKey = PosOfflineDraftScope(auth.session.authUserId, snap.shopId, device)
            scope.launch {
                try {
                    withContext(Dispatchers.IO) {
                        val existing = offlineDraftStore.load(scopeKey)
                        if (existing?.items?.any { it.requestIds.isNotEmpty() } == true) {
                            error("ร่างนี้เคยส่งแล้วและยังไม่ทราบผล กรุณาออนไลน์เพื่อตรวจด้วยรหัสเดิมก่อนแก้ไข")
                        }
                        val targetType = mode
                        val targetTable = if (targetType == "DINE_IN") tableId else null
                        if (existing != null && (existing.type != targetType || existing.tableId != targetTable)) {
                            error("ร่างเดิมใช้ประเภทบิลหรือโต๊ะอื่น กรุณาส่งหรือลบร่างเดิมก่อน")
                        }
                        val draft = existing ?: PosOfflineDraft(
                            UUID.randomUUID().toString(), UUID.randomUUID().toString(),
                            auth.session.authUserId, snap.shopId, device, targetType, targetTable,
                            System.currentTimeMillis(), emptyList()
                        )
                        val candidate = posOfflineDraftItem(product, optionsJson)
                        val current = draft.items.toMutableList()
                        val index = current.indexOfFirst { it.productId == candidate.productId && it.optionsJson == candidate.optionsJson }
                        if (index >= 0) current[index] = current[index].copy(quantity = current[index].quantity + 1,
                            requestIds = emptyList())
                        else current.add(candidate)
                        offlineDraftStore.save(draft.copy(items = current))
                    }
                    offlineDraft = withContext(Dispatchers.IO) {
                        offlineDraftStore.load(scopeKey)
                    }
                    message = "เก็บสินค้าไว้ในร่างออฟไลน์แล้ว · ยังไม่ได้สร้างบิลหรือรับชำระเงิน"
                } catch (failure: Exception) {
                    message = queueGoUserMessage(failure, "บันทึกร่างออฟไลน์ไม่สำเร็จ")
                }
            }
            return
        }

        val newBill = selectedBillId.isNullOrBlank()
        val targetTable = if (mode == "DINE_IN") tableId else null
        val requestId = if (newBill) {
            val existing = pendingPosRequestId
            if (existing != null) {
                val same = pendingPosProductId == product.id &&
                    pendingPosType == mode &&
                    pendingPosTableId == targetTable &&
                    pendingPosNote == note
                if (!same) {
                    message = "มีบิลก่อนหน้าที่ยังไม่ทราบผล กรุณาตรวจบิลเดิมก่อนเพิ่มรายการใหม่"
                    return
                }
                existing
            } else {
                UUID.randomUUID().toString().also {
                    pendingPosRequestId = it
                    pendingPosProductId = product.id
                    pendingPosType = mode
                    pendingPosTableId = targetTable
                    pendingPosNote = note
                }
            }
        } else UUID.randomUUID().toString()

        val currentBillId = selectedBillId
        val requestType = mode
        val requestNote = note
        busy = true
        scope.launch {
            try {
                val id = api.addProduct(
                    auth = auth,
                    currentBillId = currentBillId,
                    type = requestType,
                    tableId = targetTable,
                    productId = product.id,
                    note = requestNote,
                    requestId = requestId,
                    optionsJson = optionsJson
                )
                // Commit acknowledgement must not be undone by a subsequent refresh failure.
                selectedBillId = id
                pendingPosRequestId = null
                pendingPosProductId = null
                pendingPosType = null
                pendingPosTableId = null
                pendingPosNote = null
                message = "เพิ่มสินค้าแล้ว"
                refreshSnapshot(id)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = if (newBill) {
                    "ผลเปิดบิลยังไม่แน่ชัด · กดตรวจบิลเดิมก่อนทำรายการอื่น: " +
                        (failure.message ?: "เชื่อมต่อไม่สำเร็จ")
                } else failure.message ?: "เพิ่มสินค้าไม่สำเร็จ"
            } finally {
                busy = false
            }
        }
    }

    fun retryPendingPosCreate() {
        val productId = pendingPosProductId ?: return
        val product = snapshot?.products?.firstOrNull { it.id == productId }
        if (product == null) {
            message = "ไม่พบสินค้าของบิลที่รอตรวจ กรุณาโหลดข้อมูลใหม่"
            return
        }
        if (selectedBillId != null) {
            selectedBillId = null
        }
        mode = pendingPosType ?: mode
        tableId = pendingPosTableId
        noTable = mode == "DINE_IN" && tableId == null
        note = pendingPosNote.orEmpty()
        addPosProduct(product)
    }

    fun submitDraftAfterReview() {
        val draft = offlineDraft ?: return
        val snap = snapshot
        val device = draftDeviceId
        if (!posNetworkValidated(context)) {
            networkValidated = false
            message = "ต้องเชื่อมต่ออินเทอร์เน็ตก่อนส่งร่าง"
            return
        }
        if (busy || offlineCatalogOnly || snap == null || snapshotActorId != auth.session.authUserId || device == null || selectedBillId != null ||
            draft.actorId != auth.session.authUserId || draft.shopId != snap.shopId || draft.deviceId != device) {
            message = "ตรวจบัญชี ร้าน และสถานะบิลก่อนส่งร่าง"
            return
        }
        if (!can("receive_order")) {
            message = "บัญชีนี้ไม่มีสิทธิ์รับออเดอร์"
            return
        }
        if (pendingEdit != null || pendingEditError != null) {
            message = "ตรวจรายการ POS ค้างก่อนส่งร่าง"
            return
        }
        val products = draft.items.map { item -> snap.products.firstOrNull { it.id == item.productId } }
        if (products.any { it == null || !it.available }) {
            message = "มีสินค้าที่ไม่พร้อมขายในขณะนี้ กรุณาออนไลน์และตรวจร่างอีกครั้ง"
            return
        }
        try {
            draft.items.forEachIndexed { index, item -> posOfflineDraftItem(products[index]!!, item.optionsJson) }
        } catch (failure: Exception) {
            message = queueGoUserMessage(failure, "มีตัวเลือกสินค้าที่ไม่มีหรือไม่ครบ กรุณาตรวจร่างอีกครั้ง")
            return
        }
        if (draft.type == "DINE_IN" && draft.tableId != null && snap.tables.none { it.id == draft.tableId && it.active }) {
            message = "โต๊ะในร่างนี้ปิดใช้งานแล้ว กรุณาตรวจร่างอีกครั้ง"
            return
        }
        confirmDraftSubmit = true
    }

    fun commitReviewedDraft() {
        if (busy) return
        if (!posNetworkValidated(context)) {
            networkValidated = false
            confirmDraftSubmit = false
            message = "การเชื่อมต่อหายไป · เก็บร่างไว้และส่งซ้ำได้เมื่อออนไลน์"
            return
        }
        val draft = offlineDraft ?: return
        val snap = snapshot ?: return
        val device = draftDeviceId ?: return
        val scopeKey = PosOfflineDraftScope(auth.session.authUserId, snap.shopId, device)
        confirmDraftSubmit = false
        busy = true
        scope.launch {
            try {
                val prepared = draft.copy(items = draft.items.map { item ->
                    item.copy(requestIds = if (item.requestIds.size == item.quantity) item.requestIds
                    else List(item.quantity) { UUID.randomUUID().toString() })
                })
                withContext(Dispatchers.IO) { offlineDraftStore.save(prepared) }
                offlineDraft = prepared
                val orderId = api.submitOfflineDraft(auth, prepared)
                selectedBillId = orderId
                withContext(Dispatchers.IO) { offlineDraftStore.remove(scopeKey, prepared.id) }
                offlineDraft = null
                message = "ส่งร่างเป็นบิลจริงแล้ว · ยังไม่รับชำระเงิน"
                refreshSnapshot(orderId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                // Even a 4xx retry can follow an earlier successful commit whose
                // response was lost. Preserve the exact persisted payload/hash.
                message = (failure.message ?: "ส่งร่างไม่สำเร็จ") +
                    " · ยังยืนยันผลไม่ได้ เก็บร่างและรหัสเดิมไว้ตรวจรายการเดิมเมื่อออนไลน์"
            } finally {
                busy = false
            }
        }
    }

    fun discardOfflineDraft() {
        val draft = offlineDraft ?: return
        if (draft.items.any { it.requestIds.isNotEmpty() }) {
            message = "ร่างนี้เคยส่งแล้วและยังไม่ทราบผล กรุณาออนไลน์เพื่อตรวจด้วยรหัสเดิมก่อนลบ"
            return
        }
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    offlineDraftStore.remove(PosOfflineDraftScope(draft.actorId, draft.shopId, draft.deviceId), draft.id)
                }
                offlineDraft = null
                message = "ลบร่างบนอุปกรณ์แล้ว · ไม่มีบิลหรือการชำระเงินถูกสร้าง"
            } catch (failure: Exception) {
                message = queueGoUserMessage(failure, "ลบร่างไม่สำเร็จ")
            }
        }
    }

    LaunchedEffect(auth.session.accessToken, draftDeviceId) {
        if (draftDeviceId != null) refreshSnapshot()
    }

    LaunchedEffect(auth.session.accessToken, snapshot?.shopId, lifecycle) {
        val shopId = snapshot?.shopId ?: return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            realtime.changes(
                auth.session.accessToken,
                listOf(NativeRealtimeSubscription("orders", "shop_id=eq.$shopId"))
            ).collect {
                refreshSnapshot()
            }
        }
    }

    LaunchedEffect(auth.session.accessToken, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(5_000L)
                if (!busy) refreshSnapshot()
            }
        }
    }

    LaunchedEffect(snapshot, printerSettings, printerSettingsLoaded) {
        if (!printerSettingsLoaded) return@LaunchedEffect
        val snap = snapshot ?: return@LaunchedEffect
        val current = snap.bills.associate { bill ->
            val kitchen = merchantKitchenPrintKey(snap, bill)
            val receipt = merchantReceiptPrintKey(snap, bill)
            bill.id to (kitchen to receipt)
        }
        val previous = printerBaseline
        printerBaseline = current
        if (previous == null || printerSettings.bridgeUrl.isBlank()) return@LaunchedEffect

        snap.bills.forEach { bill ->
            val prior = previous[bill.id]
            val kitchenKey = merchantKitchenPrintKey(snap, bill)
            if (
                printerSettings.autoKitchen &&
                !kitchenKey.isNullOrBlank() &&
                prior?.first != kitchenKey
            ) {
                sendToPrinter(
                    settings = printerSettings,
                    type = "kitchen",
                    text = merchantKitchenTicket(snap, bill),
                    printedKey = kitchenKey,
                    billId = bill.id,
                    successMessage = "พิมพ์ใบครัวอัตโนมัติแล้ว · " + bill.number
                )
            }

            val receiptKey = merchantReceiptPrintKey(snap, bill)
            if (
                printerSettings.autoReceipt &&
                !receiptKey.isNullOrBlank() &&
                prior?.second != receiptKey
            ) {
                sendToPrinter(
                    settings = printerSettings,
                    type = "receipt",
                    text = merchantReceiptTicket(snap, bill),
                    printedKey = receiptKey,
                    billId = bill.id,
                    successMessage = "พิมพ์ใบเสร็จอัตโนมัติแล้ว · " + bill.number
                )
            }
        }
    }

    LaunchedEffect(view, snapshot?.shopId, snapshot?.owner, taxReloadAttempt) {
        val current = snapshot
        if (view == "tax" && current?.owner == true) {
            taxSettingsLoaded = false
            taxSettingsError = null
            taxSettingsLoading = true
            runCatching { api.loadTaxSettings(auth) }
                .onSuccess { loaded ->
                    taxSettings = loaded
                    taxRateText = "%.2f".format(java.util.Locale.US, loaded.ratePercent)
                    taxSettingsLoaded = true
                    taxSettingsLoading = false
                    taxSettingsError = null
                }
                .onFailure {
                    taxSettingsLoaded = false
                    taxSettingsLoading = false
                    taxSettingsError = posTaxSettingsServiceError(it)
                    message = taxSettingsError
                }
        }
    }

    LaunchedEffect(view, snapshot?.shopId, snapshot?.owner, auth.session.authUserId, merchantCreditReload) {
        if (view == "credit" && snapshot?.owner == true) {
            merchantCredit = null
            merchantCreditError = null
            merchantCreditLoading = true
            try {
                // Reuse the existing authenticated merchant credit API, never a mock balance.
                merchantCredit = api.merchantCreditSummary(auth)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                merchantCreditError = "ยังอ่านยอดเครดิตร้านค้าจากระบบไม่ได้ กรุณาตรวจสอบบัญชีและลองใหม่"
            } finally {
                merchantCreditLoading = false
            }
        }
    }

    LaunchedEffect(view, reportDays, snapshot?.shopId) {
        if (view == "reports" && snapshot?.owner == true) {
            report = null
            itemSalesReport = null
            report = runCatching { api.ownerDashboard(auth, reportDays) }
                .onFailure { message = queueGoUserMessage(it, "โหลดรายงานไม่สำเร็จ") }
                .getOrNull()
            itemSalesReport = runCatching { api.ownerItemSales(auth, reportDays) }
                .onFailure { message = queueGoUserMessage(it, "โหลดยอดขายรายสินค้าไม่สำเร็จ") }
                .getOrNull()
        }
    }

    LaunchedEffect(view, historyDate, historyType, snapshot?.shopId) {
        val snap = snapshot
        if (view == "history" && snap?.owner == true) {
            val day = runCatching { LocalDate.parse(historyDate) }.getOrNull()
            if (day != null) {
                val zone = ZoneId.of("Asia/Bangkok")
                val from = day.atStartOfDay(zone).toInstant().toString()
                val to = day.plusDays(1).atStartOfDay(zone).toInstant().toString()
                history = runCatching {
                    api.history(auth, snap.shopId, from, to, historyType)
                }.onFailure { failure ->
                    if (failure is CancellationException) throw failure
                    message = queueGoUserMessage(failure, "โหลดประวัติไม่สำเร็จ")
                }
                    .getOrDefault(emptyList())
            }
        }
    }

    val snap = snapshot
    val openBills = snap?.bills?.filter { it.open }.orEmpty()
    val selectedBill = openBills.firstOrNull { it.id == selectedBillId }
    val kitchenEnabled = snap?.shopCategory == "food" || snap?.shopCategory == "cafe"
    LaunchedEffect(kitchenEnabled, view, snap?.shopId, snapshotLoading) {
        if (!snapshotLoading && snap != null && !kitchenEnabled && view == "counter") {
            barcodeFocusRequester.requestFocus()
            delay(150)
            softwareKeyboardController?.hide()
        }
    }
    LaunchedEffect(snap?.shopId, view, auth.session.authUserId) {
        barcodeRequestId++
        scanLoading = false
        selectedPosCategory = "all"
        scannedProduct = null
        scanStatus = null
        scannedCode = ""
        bestSellerNames = emptySet()
    }
    LaunchedEffect(snap?.shopId, view, auth.session.accessToken) {
        if (view == "counter" && snap?.owner == true && can("view_sales")) {
            bestSellerNames = runCatching { api.ownerItemSales(auth, 7).items
                .filter { it.quantity > 0 }.map { it.name.trim() }.filter { it.isNotEmpty() }.toSet() }
                .getOrElse { emptySet() }
        }
    }
    LaunchedEffect(kitchenEnabled, selectedBillId) {
        if (!kitchenEnabled && selectedBillId == null) {
            mode = "TAKEAWAY"
            tableId = null
            noTable = false
        }
        if (!kitchenEnabled && view in setOf("tables", "kitchen")) view = "counter"
    }
    LaunchedEffect(mode, tableId, selectedBillId) { scannedProduct = null }
    LaunchedEffect(snap?.products) {
        val current = selectedPosCategory
        if (current != "all" && current != "__best_seller__" && snap?.products?.none { it.category?.trim() == current } != false) {
            selectedPosCategory = "all"
        }
    }

    LaunchedEffect(view, snap?.shopId, auth.session.accessToken) {
        if (view == "bills" && snap != null && can("close_bill")) {
            cashShift = null
            cashShiftError = null
            try {
                cashShift = api.currentCashShift(auth)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                cashShiftError = failure.message ?: "ตรวจสอบกะรับเงินไม่สำเร็จ"
            }
        }
    }

    fun reloadCashShift() {
        if (cashShiftPending) return
        cashShiftPending = true
        scope.launch {
            try {
                cashShift = api.currentCashShift(auth)
                cashShiftError = null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                cashShift = null
                cashShiftError = failure.message ?: "ตรวจสอบกะรับเงินไม่สำเร็จ"
            } finally {
                cashShiftPending = false
            }
        }
    }

    fun recordCashMovement(type: String) {
        if (cashShiftPending || busy) return
        val retrying = pendingCashMovementRequestId != null
        if (retrying && (pendingCashMovementShopId != snap?.shopId || pendingCashMovementActorId != auth.session.authUserId)) {
            message = "รายการเงินสดค้างเป็นของร้านหรือบัญชีเดิม กรุณากลับไปร้านเดิมและบัญชีเดิมเพื่อตรวจรายการก่อน"
            return
        }
        val actualType = if (retrying) pendingCashMovementType else type
        if (actualType !in setOf("cash_in", "cash_out")) {
            message = "ประเภทรายการเงินสดไม่ถูกต้อง"
            return
        }
        if (cashShift?.open != true && !retrying) {
            message = "ต้องเปิดกะรับเงินก่อนบันทึกเงินเข้าออก"
            return
        }
        val amountText = if (retrying) pendingCashMovementAmount.orEmpty() else cashMovementAmount
        val reasonText = if (retrying) pendingCashMovementReason.orEmpty() else cashMovementReason.trim()
        val amount = amountText.toDoubleOrNull()
        if (amount == null || !amount.isFinite() || amount <= 0 || amount > 999999999.0 ||
            kotlin.math.abs(amount * 100 - kotlin.math.round(amount * 100)) >= 0.00001) {
            message = "จำนวนเงินต้องมากกว่า 0 ไม่เกิน 999,999,999 บาท และไม่เกิน 2 ตำแหน่งทศนิยม"
            return
        }
        if (reasonText.trim().length !in 5..500) {
            message = "กรุณาระบุเหตุผลอย่างน้อย 5 ตัวอักษร"
            return
        }
        val shopId = snap?.shopId ?: return
        val requestId = pendingCashMovementRequestId ?: UUID.randomUUID().toString()
        val request = PosCashMovementPending(
            shopId, auth.session.authUserId, requestId, actualType!!, amount, reasonText.trim()
        )
        // Reuse the same durable store as the shift-history screen. Another tab's
        // pending intent (or unreadable stored bytes) must block a fresh request.
        val stored = cashMovementStore.load(shopId, auth.session.authUserId)
        if (stored != request && !cashMovementStore.save(request)) {
            pendingCashMovement = cashMovementStore.load(shopId, auth.session.authUserId)
            message = "มีรายการเงินสดค้างหรือบันทึกรหัสไม่สำเร็จ · ตรวจรายการเดิมก่อนสร้างรายการใหม่"
            return
        }
        pendingCashMovement = request
        cashShiftPending = true
        scope.launch {
            try {
                api.recordCashMovement(auth, request.type, request.amount, request.reason, request.requestId)
                if (!cashMovementStore.clear(request)) {
                    message = "Server ยืนยันรายการแล้ว แต่เครื่องยังเก็บรหัสค้าง กรุณาตรวจรายการเดิม"
                    return@launch
                }
                pendingCashMovement = null
                cashMovementAmount = ""
                cashMovementReason = ""
                // A refresh failure after the receipt must not imply the cash write failed.
                runCatching { api.currentCashShift(auth) }
                    .onSuccess { cashShift = it; cashShiftError = null }
                    .onFailure { cashShiftError = "บันทึกเงินสดสำเร็จ แต่ยังโหลดสถานะกะไม่ได้" }
                message = if (actualType == "cash_in") "บันทึกเงินเข้าแล้ว" else "บันทึกเงินออกแล้ว"
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                runCatching { api.currentCashShift(auth) }.onSuccess { cashShift = it }
                cashShiftError = "ยังยืนยันรายการเงินเข้าออกไม่ได้ · ตรวจรายการเดิมก่อนส่งซ้ำ"
                message = failure.message ?: cashShiftError.orEmpty()
                // Keep the exact request id and payload so retry is idempotent.
            } finally {
                cashShiftPending = false
            }
        }
    }

    LaunchedEffect(view, snap?.shopId, auth.session.accessToken) {
        if (view == "delivery" && snap?.owner == true) {
            deliveryLoading = true
            runCatching { merchantApi.loadShop(auth) }
                .onSuccess { deliveryShop = it }
                .onFailure { message = queueGoUserMessage(it, "โหลดสถานะ Delivery ไม่สำเร็จ") }
            deliveryLoading = false
        }
    }

    LaunchedEffect(snap?.shopCategory) {
        if (!kitchenEnabled && view == "kitchen") view = "counter"
    }

    Column(Modifier.fillMaxSize().background(Color(0xFFFCF7F8))) {
        Row(
            Modifier.fillMaxWidth().height(72.dp).background(Color(0xFFC8102E))
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            TextButton(
                onClick = onBack,
                modifier = Modifier.size(48.dp).semantics { contentDescription = "กลับ" },
                shape = RoundedCornerShape(16.dp),
                contentPadding = PaddingValues(0.dp),
                colors = ButtonDefaults.textButtonColors(
                    containerColor = Color.White.copy(alpha = 0.14f),
                    contentColor = Color.White
                )
            ) { Text("‹", fontSize = 27.sp, fontWeight = FontWeight.Medium) }
            Column(
                Modifier.weight(1f).semantics { contentDescription = "QueueMarket หน้าร้าน" },
                verticalArrangement = Arrangement.Center
            ) {
                Text("QueueMarket หน้าร้าน", color = Color.White,
                    fontWeight = FontWeight.Black, fontSize = MerchantPageTitleSize,
                    lineHeight = 23.sp, maxLines = 1)
                if (snap != null && context.resources.configuration.screenWidthDp >= 700) {
                    Text(snap.shopName, color = Color.White.copy(alpha = 0.82f),
                        fontSize = 12.sp, maxLines = 1,
                        overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                }
            }
            if (busy) {
                Box(
                    Modifier.size(48.dp).background(Color.White.copy(alpha = 0.14f), RoundedCornerShape(16.dp)),
                    contentAlignment = Alignment.Center
                ) { CircularProgressIndicator(Modifier.size(21.dp), strokeWidth = 2.dp, color = Color.White) }
            } else {
                TextButton(
                    onClick = { reload() },
                    modifier = Modifier.size(48.dp).semantics { contentDescription = "โหลดข้อมูลใหม่" },
                    shape = RoundedCornerShape(16.dp), contentPadding = PaddingValues(0.dp),
                    colors = ButtonDefaults.textButtonColors(
                        containerColor = Color.White.copy(alpha = 0.14f), contentColor = Color.White
                    )
                ) { Text("↻", fontSize = 25.sp) }
            }
            TextButton(
                onClick = { view = "printer"; message = null },
                modifier = Modifier.size(48.dp).semantics { contentDescription = "เครื่องพิมพ์" },
                shape = RoundedCornerShape(16.dp), contentPadding = PaddingValues(0.dp),
                colors = ButtonDefaults.textButtonColors(
                    containerColor = Color.White.copy(alpha = 0.14f), contentColor = Color.White
                )
            ) { QgIcon("printer", Modifier.size(21.dp), QgRed) }
        }

        if (!message.isNullOrBlank()) {
            val text = message!!
            val isSuccess = text.contains("แล้ว") || text.contains("สำเร็จ") || text.contains("สร้าง")
            if (!isSuccess) {
                Surface(
                    color = Color(0xFFFFF1F3),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp)
                ) {
                    Row(
                        Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(text, color = MaterialTheme.colorScheme.error, fontSize = 12.sp,
                            modifier = Modifier.weight(1f))
                        TextButton(onClick = { reload() }, enabled = !busy) {
                            Text("ลองอีกครั้ง", fontSize = 11.sp)
                        }
                    }
                }
            } else {
                Text(text, color = QgGreen,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp), fontSize = 12.sp)
            }
        }

        if (pendingEdit != null || pendingEditError != null) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp)) {
                Text(pendingEditError ?: "มีรายการ POS ที่ยังไม่ทราบผล ระบบเก็บรายการเดิมไว้แล้ว",
                    color = MaterialTheme.colorScheme.error, fontSize = 12.sp)
                OutlinedButton(enabled = !busy, onClick = {
                    if (!busy) {
                        busy = true
                        scope.launch {
                            try {
                                val id = api.retryPendingEdit(auth)
                                pendingEdit = null
                                pendingEditError = null
                                pendingPosRequestId = null
                                pendingPosProductId = null
                                pendingPosType = null
                                pendingPosTableId = null
                                pendingPosNote = null
                                selectedBillId = id
                                message = "ตรวจรายการ POS เดิมแล้ว"
                                refreshSnapshot(id)
                            } catch (cancelled: CancellationException) {
                                throw cancelled
                            } catch (failure: Exception) {
                                message = queueGoUserMessage(failure, "ยังตรวจรายการ POS เดิมไม่สำเร็จ")
                            } finally { busy = false }
                        }
                    }
                }) { Text("ตรวจรายการค้าง") }
            }
        }

        if (offlineDraft != null) {
            PosOfflineDraftPanel(
                draft = offlineDraft!!,
                snapshot = snap,
                online = networkValidated,
                enabled = !busy && selectedBillId == null && pendingEdit == null && pendingEditError == null && can("receive_order"),
                onSubmit = ::submitDraftAfterReview,
                onDiscard = { confirmDraftDiscard = true }
            )
        }

        if (snap == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                if (!snapshotLoading) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("ยังโหลดข้อมูล POS ไม่สำเร็จ", color = QgMuted)
                        Spacer(Modifier.height(8.dp))
                        OutlinedButton(onClick = { reload() }) { Text("ลองอีกครั้ง") }
                    }
                }
            }
            return@Column
        }

        // Match the web POS red header and light shop-navigation surface.
        // Keep landscape navigation on the rail and compact tabs on phones.
        BoxWithConstraints(Modifier.fillMaxWidth().weight(1f)) {
            val wideWorkspace = maxWidth >= 1000.dp && maxWidth > maxHeight
            Row(Modifier.fillMaxSize()) {
                if (wideWorkspace) {
                    PosTabs(
                        current = view, owner = snap.owner,
                        kitchenEnabled = kitchenEnabled,
                        cashierEnabled = can("close_bill") || can("view_sales"),
                        codesEnabled = can("manage_staff"),
                        stockEnabled = merchantMarketStockPermitted(snap.shopCategory),
                        unreadNotifications = unreadNotifications,
                        connected = networkValidated,
                        showMerchantAppShortcuts = showMerchantAppShortcuts,
                        onNavigateApp = onNavigateApp,
                        onSelect = { view = it; message = null },
                        vertical = true
                    )
                }
                Column(Modifier.weight(1f).fillMaxHeight()) {
                    if (!wideWorkspace) {
                        PosTabs(
                            current = view, owner = snap.owner,
                            kitchenEnabled = kitchenEnabled,
                            cashierEnabled = can("close_bill") || can("view_sales"),
                            codesEnabled = can("manage_staff"),
                            stockEnabled = merchantMarketStockPermitted(snap.shopCategory),
                            unreadNotifications = unreadNotifications,
                            connected = networkValidated,
                            showMerchantAppShortcuts = showMerchantAppShortcuts,
                            onNavigateApp = onNavigateApp,
                            onSelect = { view = it; message = null },
                            vertical = false
                        )
                    }
                    Box(Modifier.fillMaxWidth().weight(1f)) {
                        when (view) {
                "counter" -> PosCounterView(
                    snapshot = snap,
                    barcodeFocusRequester = barcodeFocusRequester,
                    selectedBill = selectedBill,
                    mode = mode,
                    tableId = tableId,
                    noTable = noTable,
                    note = note,
                    search = search,
                    selectedCategory = selectedPosCategory,
                    busy = busy,
                    pendingCreate = pendingPosRequestId != null,
                    canSwitchContext = !busy && pendingPosRequestId == null &&
                        pendingEdit == null && pendingEditError == null,
                    canReceive = can("receive_order") || !networkValidated,
                    kitchenEnabled = kitchenEnabled,
                    canSendKitchen = kitchenEnabled && can("send_kitchen"),
                    canServe = can("serve_order"),
                    canDiscount = can("discount"),
                    canCancel = can("cancel_bill"),
                    canClose = can("close_bill"),
                    canEditPrice = can("edit_price"),
                    canManageTables = can("manage_staff"),
                    canOpenDelivery = snap.owner,
                    onManageTables = {
                        if (!busy && pendingPosRequestId == null && pendingEdit == null && pendingEditError == null) {
                            view = "tables"
                        }
                    },
                    onOpenDelivery = {
                        if (!busy && pendingPosRequestId == null && pendingEdit == null && pendingEditError == null) {
                            view = "delivery"
                        }
                    },
                    onMode = { next ->
                        if (busy || pendingPosRequestId != null || pendingEdit != null || pendingEditError != null) {
                            message = "กำลังบันทึกหรือตรวจบิลเดิม กรุณารอผลก่อนเปลี่ยนรูปแบบการขาย"
                        } else {
                            mode = next
                            tableId = null
                            noTable = next == "DINE_IN"
                            selectedBillId = null
                        }
                    },
                    onTable = { id ->
                        if (busy || pendingPosRequestId != null || pendingEdit != null || pendingEditError != null) {
                            message = "กำลังบันทึกหรือตรวจบิลเดิม กรุณารอผลก่อนเปลี่ยนโต๊ะ"
                        } else {
                            mode = "DINE_IN"
                            tableId = id
                            noTable = false
                            selectedBillId = openBills.firstOrNull { it.tableId == id }?.id
                        }
                    },
                    onNoTable = {
                        if (busy || pendingPosRequestId != null || pendingEdit != null || pendingEditError != null) {
                            message = "กำลังบันทึกหรือตรวจบิลเดิม กรุณารอผลก่อนเปลี่ยนโต๊ะ"
                        } else {
                            mode = "DINE_IN"
                            tableId = null
                            noTable = true
                            selectedBillId = openBills.firstOrNull {
                                it.type == "DINE_IN" && it.tableId == null
                            }?.id
                        }
                    },
                    onNote = { note = it.take(500) },
                    onSearch = { search = it },
                    barcode = scannedCode,
                    barcodeMatched = scannedProduct,
                    barcodeStatus = scanStatus,
                    barcodeLoading = scanLoading,
                    bestSellerNames = bestSellerNames,
                    onBarcodeChange = { barcodeRequestId++; scanLoading = false; scannedCode = it.take(64); scannedProduct = null; scanStatus = null },
                    onBarcodeLookup = {
                        val code = scannedCode.trim()
                        if (!kitchenEnabled && !busy && !scanLoading && code.isNotBlank()) {
                            val originalShop = snap.shopId
                            val originalBill = selectedBillId
                            val originalActor = auth.session.authUserId
                            val requestId = ++barcodeRequestId
                            scanLoading = true; scannedProduct = null; scanStatus = null
                            scope.launch {
                                try {
                                    if (!posNetworkValidated(context)) {
                                        if (barcodeRequestId == requestId) scanStatus = "ค้นหาบาร์โค้ดต้องเชื่อมต่ออินเทอร์เน็ต"
                                    }
                                    else {
                                        val match = api.lookupProductCode(auth, code)
                                        if (barcodeRequestId == requestId && snapshot?.shopId == originalShop && auth.session.authUserId == originalActor &&
                                            selectedBillId == originalBill && view == "counter" && scannedCode.trim() == code) {
                                            val product = snap.products.firstOrNull { it.id == match?.productId }
                                            when {
                                                match == null -> scanStatus = "ไม่พบรหัสสินค้านี้ในร้าน"
                                                !match.available || !match.posAvailable -> scanStatus = "สินค้านี้ปิดขายหน้าร้าน"
                                                product == null -> scanStatus = "พบรหัสแล้ว แต่ข้อมูลสินค้าไม่ตรง กรุณาโหลดข้อมูลใหม่"
                                                posProductSoldOut(product) -> scanStatus = "สินค้าหมดสต็อก · ไม่สามารถเพิ่มเข้าบิล"
                                                else -> { scannedProduct = product; scanStatus = "พบ ${product.name} · ตรวจสอบก่อนเพิ่มเข้าบิล" }
                                            }
                                        }
                                    }
                                } catch (cancelled: CancellationException) { throw cancelled }
                                catch (failure: Exception) {
                                    if (barcodeRequestId == requestId && snapshot?.shopId == originalShop &&
                                        auth.session.authUserId == originalActor && scannedCode.trim() == code) {
                                        scanStatus = failure.message ?: "ค้นหารหัสสินค้าไม่สำเร็จ"
                                    }
                                }
                                finally { if (barcodeRequestId == requestId) scanLoading = false }
                            }
                        }
                    },
                    onBarcodeAdd = { product ->
                        if (!busy && !scanLoading && scannedProduct?.id == product.id) {
                            scannedProduct = null; scannedCode = ""; scanStatus = null; addPosProduct(product)
                        }
                    },
                    onCategory = { selectedPosCategory = it },
                    onProduct = ::addPosProduct,
                    onRetryPending = ::retryPendingPosCreate,
                    onReduce = { line ->
                        val bill = selectedBill
                        if (bill != null && line.productId != null) {
                            runMutation("ลดรายการแล้ว", bill.id) {
                                api.reduceProduct(
                                    auth,
                                    bill.id,
                                    bill.type,
                                    bill.tableId,
                                    line.productId,
                                    line.description
                                )
                            }
                        }
                    },
                    onOpenBill = { bill ->
                        if (busy || pendingPosRequestId != null || pendingEdit != null || pendingEditError != null) {
                            message = "มีรายการ POS ค้างอยู่ กรุณาตรวจรายการก่อนเปลี่ยนบิล"
                        } else {
                            if (selectedBillId != bill.id) cashReceived = ""
                            selectedBillId = bill.id
                            mode = bill.type
                            tableId = bill.tableId
                            noTable = bill.type == "DINE_IN" && bill.tableId == null
                        }
                    },
                    onBillAction = { action, label ->
                        val bill = selectedBill
                        if (bill != null) runMutation(label + "แล้ว", bill.id) {
                            api.billAction(auth, bill.id, action)
                        }
                    },
                    onDiscount = {
                        discountText = selectedBill?.discount?.toString() ?: "0"
                        discountOpen = true
                    },
                    onCancel = {
                        cancelReason = ""
                        cancelOpen = true
                    },
                    onPay = {
                        view = "bills"
                    },
                    onEditPrice = { product ->
                        priceTarget = product
                        priceText = product.price.toString()
                    }
                )

                "tables" -> PosTablesView(
                    snapshot = snap,
                    busy = busy,
                    canSwitchContext = !busy && pendingPosRequestId == null &&
                        pendingEdit == null && pendingEditError == null,
                    canManage = can("manage_staff"),
                    onOpen = { table ->
                        if (busy || pendingPosRequestId != null || pendingEdit != null || pendingEditError != null) {
                            message = "มีบิลหรือรายการ POS ค้างอยู่ กรุณาตรวจรายการก่อนเลือกโต๊ะ"
                        } else {
                            mode = "DINE_IN"
                            tableId = table.id
                            noTable = false
                            selectedBillId = openBills.firstOrNull { it.tableId == table.id }?.id
                            view = "counter"
                        }
                    },
                    onNoTable = {
                        if (busy || pendingPosRequestId != null || pendingEdit != null || pendingEditError != null) {
                            message = "มีบิลหรือรายการ POS ค้างอยู่ กรุณาตรวจรายการก่อนเลือกโต๊ะ"
                        } else {
                            mode = "DINE_IN"
                            tableId = null
                            noTable = true
                            selectedBillId = openBills.firstOrNull {
                                it.type == "DINE_IN" && it.tableId == null
                            }?.id
                            view = "counter"
                        }
                    },
                    onAdd = {
                        editingTable = null
                        tableLabel = ""
                        tableActive = true
                        tableDialog = true
                    },
                    onEdit = { table ->
                        editingTable = table
                        tableLabel = table.label
                        tableActive = table.active
                        tableDialog = true
                    },
                    onQr = { table ->
                        qrTable = table
                        if (table.qrToken.isNullOrBlank()) createTableQr(table)
                    },
                    onDelete = { table ->
                        if (snap.bills.any { it.tableId == table.id }) {
                            message = "โต๊ะนี้มีประวัติออเดอร์แล้ว ลบไม่ได้ กรุณาแก้ไขโต๊ะแล้วปิดใช้งานแทน"
                        } else {
                            runMutation("ลบ " + table.label + " แล้ว", null) {
                                api.deleteTable(auth, table.id)
                            }
                        }
                    }
                )

                "kitchen" -> if (kitchenEnabled) PosKitchenView(
                    snapshot = snap,
                    busy = busy,
                    can = ::can,
                    onPosAction = { bill, action, label ->
                        runMutation(label + "แล้ว", bill.id) {
                            api.billAction(auth, bill.id, action)
                        }
                    }
                )

                "bills" -> PosBillsView(
                    bills = openBills,
                    showKitchenStatus = kitchenEnabled,
                    selected = selectedBill,
                    paymentMethod = paymentMethod,
                    paymentMethodMenu = paymentMethodMenu,
                    cashReceived = cashReceived,
                    busy = busy,
                    canClose = can("close_bill"),
                    shift = cashShift,
                    shiftError = cashShiftError,
                    shiftPending = cashShiftPending,
                    openingCash = openingCash,
                    countedCash = countedCash,
                    cashMovementAmount = cashMovementAmount,
                    cashMovementReason = cashMovementReason,
                    pendingCashMovementType = pendingCashMovementType,
                    cashMovementPending = pendingCashMovementRequestId != null,
                    onCashMovementAmount = { cashMovementAmount = it.filter { ch -> ch.isDigit() || ch == '.' } },
                    onCashMovementReason = { cashMovementReason = it.take(500) },
                    onCashMovement = ::recordCashMovement,
                    onOpeningCash = { openingCash = it.filter { ch -> ch.isDigit() || ch == '.' } },
                    onCountedCash = { countedCash = it.filter { ch -> ch.isDigit() || ch == '.' } },
                    onReloadShift = ::reloadCashShift,
                    onOpenShift = {
                        val opening = openingCash.toDoubleOrNull()
                        if (cashShiftPending || busy) Unit
                        else if (opening == null || !opening.isFinite() || opening < 0) {
                            message = "ระบุเงินสดต้นกะให้ถูกต้อง (ใส่ 0 ได้)"
                        } else {
                            cashShiftPending = true
                            scope.launch {
                                try {
                                    cashShift = api.openCashShift(auth, opening)
                                    cashShiftError = null
                                    message = "เปิดกะรับเงินแล้ว"
                                } catch (cancelled: CancellationException) {
                                    throw cancelled
                                } catch (failure: Exception) {
                                    val reconciled = runCatching { api.currentCashShift(auth) }.getOrNull()
                                    cashShift = reconciled
                                    if (posOpenShiftMatches(reconciled, opening)) {
                                        cashShiftError = null
                                        message = "เปิดกะรับเงินแล้ว · ยืนยันจากเซิร์ฟเวอร์หลังการเชื่อมต่อสะดุด"
                                    } else {
                                        cashShiftError = failure.message ?: "ผลเปิดกะยังไม่แน่ชัด"
                                        message = "ยังยืนยันผลเปิดกะไม่ได้ · ตรวจสอบกะอีกครั้งก่อนลองทำรายการซ้ำ"
                                    }
                                } finally {
                                    cashShiftPending = false
                                }
                            }
                        }
                    },
                    onCloseShift = {
                        val counted = countedCash.toDoubleOrNull()
                        if (cashShiftPending || busy) Unit
                        else if (counted == null || !counted.isFinite() || counted < 0) {
                            message = "กรอกยอดเงินสดที่นับจริงก่อนปิดกะ"
                        } else {
                            val closingShiftId = cashShift?.id
                            cashShiftPending = true
                            scope.launch {
                                try {
                                    cashShift = api.closeCashShift(auth, counted)
                                    cashShiftError = null
                                    countedCash = ""
                                    message = "ปิดกะรับเงินแล้ว"
                                } catch (cancelled: CancellationException) {
                                    throw cancelled
                                } catch (failure: Exception) {
                                    val reconciled = runCatching { api.currentCashShift(auth) }.getOrNull()
                                    val history = if (closingShiftId.isNullOrBlank()) emptyList() else
                                        runCatching { api.shiftHistory(auth, 50) }.getOrNull().orEmpty()
                                    cashShift = reconciled
                                    if (posCloseShiftMatches(reconciled, history, closingShiftId, counted)) {
                                        cashShiftError = null
                                        countedCash = ""
                                        message = "ปิดกะรับเงินแล้ว · ยืนยันยอดจากประวัติเซิร์ฟเวอร์"
                                    } else {
                                        cashShiftError = failure.message ?: "ผลปิดกะยังไม่แน่ชัด"
                                        message = "ยังยืนยันผลปิดกะไม่ได้ · ตรวจสอบกะและประวัติก่อนทำรายการซ้ำ"
                                    }
                                } finally {
                                    cashShiftPending = false
                                }
                            }
                        }
                    },
                    onSelect = { bill ->
                        if (busy || cashShiftPending || pendingPosRequestId != null ||
                            pendingEdit != null || pendingEditError != null) {
                            message = "มีรายการคิดเงินหรือบิลค้างอยู่ กรุณาตรวจผลก่อนเปลี่ยนบิล"
                        } else {
                            // Cash tender belongs to one bill. Never carry it to a different bill.
                            if (selectedBillId != bill.id) cashReceived = ""
                            selectedBillId = bill.id
                        }
                    },
                    onPaymentMenu = { paymentMethodMenu = it },
                    onPaymentMethod = {
                        paymentMethod = it
                        paymentMethodMenu = false
                        if (it != "cash") cashReceived = ""
                    },
                    onCash = { cashReceived = it.filter { ch -> ch.isDigit() || ch == '.' } },
                    onPay = {
                        val bill = selectedBill
                        val method = paymentMethod
                        if (!busy && !cashShiftPending && bill != null && can("close_bill")) {
                            val cash = if (method == "cash") cashReceived.toDoubleOrNull() else null
                            if (cashShift?.open != true) {
                                message = "ต้องเปิดกะรับเงินก่อนคิดเงิน"
                            } else if (!posBillReadyForPayment(bill)) {
                                message = "ข้อมูลภาษีของบิลไม่ครบจากเซิร์ฟเวอร์ · ยังไม่รับชำระ กรุณาตรวจสอบระบบภาษี"
                            } else if (kitchenEnabled && bill.kitchenStatus !in setOf("READY", "SERVED")) {
                                message = "รอครัวพร้อมก่อนคิดเงิน"
                            } else if (method == "cash" && (cash == null || !cash.isFinite() || cash < bill.total)) {
                                message = "เงินสดที่รับต้องไม่น้อยกว่ายอดบิล"
                            } else {
                                busy = true
                                scope.launch {
                                    suspend fun showConfirmedPayment() {
                                        selectedBillId = null
                                        cashReceived = ""
                                        // This refresh handles most read errors internally and may
                                        // overwrite message without throwing. Report the CONFIRMED
                                        // payment last, not a stale refresh error.
                                        try {
                                            refreshSnapshot(null)
                                        } catch (cancelled: CancellationException) {
                                            throw cancelled
                                        } catch (_: Exception) {
                                            // The cash payment is already confirmed.
                                        }
                                        val verified = snapshot?.bills?.firstOrNull {
                                            it.id == bill.id &&
                                                it.paymentStatus == "PAID" &&
                                                it.billStatus == "CLOSED" &&
                                                it.paymentMethod == method &&
                                                (method != "cash" ||
                                                    (cash != null && it.cashTendered != null &&
                                                        kotlin.math.abs(it.cashTendered - cash) < 0.005))
                                        }
                                        if (verified != null) {
                                            receiptDialogBillId = verified.id
                                            // Show cash change only from a confirmed server receipt;
                                            // a bill total cached before settlement can be stale.
                                            val confirmedChange = posConfirmedCashChange(verified)?.let {
                                                " · เงินทอน ฿" + money(it)
                                            }.orEmpty()
                                            message = "ปิดบิลแล้ว" + confirmedChange
                                        } else {
                                            receiptDialogBillId = null
                                            message = "ปิดบิลแล้ว" +
                                                " · แต่ยังโหลดใบเสร็จล่าสุดไม่ได้ กรุณากดโหลดใหม่"
                                        }
                                    }
                                    try {
                                        api.takePayment(auth, bill.id, method, cash)
                                        showConfirmedPayment()
                                    } catch (cancelled: CancellationException) {
                                        throw cancelled
                                    } catch (paymentError: Exception) {
                                        // Never retry a payment RPC automatically after an uncertain response.
                                        // First read the paid bill with the SAME method/tender values.
                                        val settled = try {
                                            api.paymentConfirmed(auth, bill.id, method, cash)
                                        } catch (cancelled: CancellationException) {
                                            throw cancelled
                                        } catch (_: Exception) { false }
                                        if (settled) {
                                            showConfirmedPayment()
                                        } else {
                                            message = "ยังไม่ทราบผลรับเงิน: " +
                                                (paymentError.message ?: "การเชื่อมต่อไม่สำเร็จ") +
                                                " · กรุณาโหลดข้อมูลและตรวจประวัติบิลเดิมก่อนกดยืนยันซ้ำ"
                                        }
                                    } finally {
                                        busy = false
                                    }
                                }
                            }
                        }
                    }
                )


                "codes" -> MerchantPosCodesScreen(
                    auth = auth,
                    api = api,
                    shopId = snap.shopId,
                    products = snap.products
                )

                "shifts" -> MerchantPosShiftHistoryScreen(
                    auth = auth,
                    api = api,
                    canCashier = can("close_bill"),
                    shopId = snap.shopId
                )

                "credit" -> if (snap.owner) PosMerchantCreditView(
                    summary = merchantCredit,
                    loading = merchantCreditLoading,
                    error = merchantCreditError,
                    onReload = { merchantCreditReload++ }
                ) else Text("บัญชีนี้ไม่มีสิทธิ์ดูเครดิตร้านค้า", color = QgRed)

                "reports" -> PosReportsView(
                    snapshot = snap,
                    days = reportDays,
                    report = report,
                    itemSalesReport = itemSalesReport,
                    busy = busy,
                    onDays = { reportDays = it },
                    onRefund = { bill ->
                        refundTarget = bill
                        refundReason = ""
                    },
                    onExportCsv = { csv ->
                        pendingReportCsv = csv
                        reportCsvLauncher.launch("queuego-pos-sales-${reportDays}d.csv")
                    }
                )

                "history" -> PosHistoryView(
                    snapshot = snap,
                    date = historyDate,
                    type = historyType,
                    typeMenu = historyTypeMenu,
                    rows = history,
                    onDate = { historyDate = it.take(10) },
                    onTypeMenu = { historyTypeMenu = it },
                    onType = {
                        historyType = it
                        historyTypeMenu = false
                    }
                )

                "delivery" -> PosDeliveryView(
                    snapshot = snap,
                    shop = deliveryShop,
                    loading = deliveryLoading,
                    busy = busy,
                    onEnable = {
                        if (!busy) {
                            busy = true
                            scope.launch {
                                runCatching {
                                    merchantApi.enableDelivery(auth)
                                    merchantApi.loadShop(auth)
                                }.onSuccess { fresh ->
                                    deliveryShop = fresh
                                    message = "เปิด Delivery แล้ว"
                                }.onFailure {
                                    message = queueGoUserMessage(it, "เปิด Delivery ไม่สำเร็จ")
                                }
                                busy = false
                            }
                        }
                    }
                )

                "tax" -> PosTaxSettingsView(
                    settings = taxSettings,
                    rateText = taxRateText,
                    busy = busy || taxSettingsLoading,
                    ready = taxSettingsLoaded,
                    loadError = taxSettingsError,
                    onRetryLoad = { if (!busy && !taxSettingsLoading) taxReloadAttempt++ },
                    onEnabled = { taxSettings = taxSettings.copy(enabled = it) },
                    onRate = { taxRateText = it },
                    onPricesIncludeTax = { taxSettings = taxSettings.copy(pricesIncludeTax = it) },
                    onRegistration = { taxSettings = taxSettings.copy(registrationNumber = it) },
                    onBranch = { taxSettings = taxSettings.copy(branchCode = it) },
                    onAddress = { taxSettings = taxSettings.copy(invoiceAddress = it) },
                    onSave = {
                        val rate = taxRateText.toDoubleOrNull()
                        if (rate == null || !rate.isFinite() || rate !in 0.0..100.0) {
                            message = "อัตราภาษีต้องอยู่ระหว่าง 0–100%"
                        } else {
                            scope.launch {
                                busy = true
                                runCatching {
                                    val next = taxSettings.copy(ratePercent = rate)
                                    api.saveTaxSettings(auth, next)
                                    api.loadTaxSettings(auth)
                                }.onSuccess {
                                    taxSettings = it
                                    taxRateText = "%.2f".format(java.util.Locale.US, it.ratePercent)
                                    taxSettingsLoaded = true
                                    taxSettingsError = null
                                    message = "บันทึกการตั้งค่าภาษีแล้ว"
                                }.onFailure {
                                    taxSettingsLoaded = false
                                    taxSettingsError = posTaxSettingsServiceError(it)
                                    message = taxSettingsError
                                }
                                busy = false
                            }
                        }
                    }
                )

                "printer" -> MerchantPrinterScreen(
                    snapshot = snap,
                    settings = printerSettings,
                    busy = busy || printBusy,
                    onSave = { next ->
                        scope.launch {
                            try {
                                val safe = next.validated()
                                withContext(Dispatchers.IO) { printerStore.save(safe) }
                                printerSettings = safe
                                message = "บันทึกการตั้งค่าเครื่องพิมพ์แล้ว"
                            } catch (cancelled: CancellationException) {
                                throw cancelled
                            } catch (failure: Exception) {
                                message = queueGoUserMessage(failure, "บันทึกเครื่องพิมพ์ไม่สำเร็จ")
                            }
                        }
                    },
                    onTest = { draft ->
                        sendToPrinter(
                            settings = draft,
                            type = "test",
                            text = snap.shopName + "\nQueueGo Print Bridge\nทดสอบเครื่องพิมพ์ " + draft.widthMm + " มม.",
                            successMessage = "ทดสอบเครื่องพิมพ์แล้ว"
                        )
                    },
                    onKitchen = { bill ->
                        val key = merchantKitchenPrintKey(snap, bill)
                        sendToPrinter(
                            settings = printerSettings,
                            type = "kitchen",
                            text = merchantKitchenTicket(snap, bill),
                            printedKey = key,
                            billId = bill.id,
                            force = true,
                            successMessage = "พิมพ์ใบครัวแล้ว · " + bill.number
                        )
                    },
                    onReceipt = { bill ->
                        val key = merchantReceiptPrintKey(snap, bill)
                        sendToPrinter(
                            settings = printerSettings,
                            type = "receipt",
                            text = merchantReceiptTicket(snap, bill),
                            printedKey = key,
                            billId = bill.id,
                            force = true,
                            successMessage = "พิมพ์ใบเสร็จแล้ว · " + bill.number
                        )
                    }
                )

                "staff" -> PosStaffView(
                    snapshot = snap,
                    inviteRole = inviteRole,
                    inviteRoleMenu = inviteRoleMenu,
                    inviteSecret = inviteSecret,
                    busy = busy,
                    onInviteMenu = { inviteRoleMenu = it },
                    onInviteRole = {
                        inviteRole = it
                        inviteRoleMenu = false
                    },
                    onCreateInvite = {
                        if (!busy) {
                            busy = true
                            scope.launch {
                                runCatching { api.createStaffInvite(auth, inviteRole) }
                                    .onSuccess {
                                        inviteSecret = it
                                        message = "สร้างรหัสเชิญแล้ว · ใช้ครั้งเดียวภายใน 24 ชม."
                                    }
                                    .onFailure { message = queueGoUserMessage(it, "สร้างรหัสเชิญไม่สำเร็จ") }
                                busy = false
                            }
                        }
                    },
                    onCycleRole = { staff ->
                        val next = when (staff.role) {
                            "WAITER" -> "CASHIER"
                            "CASHIER" -> if (kitchenEnabled) "KITCHEN" else "WAITER"
                            else -> "WAITER"
                        }
                        runMutation("เปลี่ยนหน้าที่พนักงานแล้ว", null) {
                            api.setStaffRole(auth, staff.userId, next, staff.active)
                        }
                    },
                    onToggle = { staff ->
                        runMutation(
                            if (staff.active) "ปิดสิทธิ์พนักงานแล้ว" else "เปิดสิทธิ์พนักงานแล้ว",
                            null
                        ) {
                            api.setStaffRole(auth, staff.userId, staff.role, !staff.active)
                        }
                    }
                )
                        }
                    }
                }
            }
        }
    }

    if (discountOpen && selectedBill != null) {
        AlertDialog(
            onDismissRequest = { if (!busy) discountOpen = false },
            title = { Text("ส่วนลด · " + selectedBill.number) },
            text = {
                OutlinedTextField(
                    discountText,
                    { discountText = it.filter { ch -> ch.isDigit() || ch == '.' } },
                    label = { Text("ยอดส่วนลด (บาท)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        val amount = discountText.toDoubleOrNull()
                        if (amount == null || amount < 0 || amount > selectedBill.subtotal) {
                            message = "ยอดส่วนลดไม่ถูกต้อง"
                        } else {
                            discountOpen = false
                            runMutation("บันทึกส่วนลดแล้ว", selectedBill.id) {
                                api.applyDiscount(auth, selectedBill.id, amount)
                            }
                        }
                    }
                ) { Text("บันทึก") }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { discountOpen = false }) { Text("กลับ") }
            }
        )
    }

    if (cancelOpen && selectedBill != null) {
        AlertDialog(
            onDismissRequest = { if (!busy) cancelOpen = false },
            title = { Text("ยกเลิกบิล · " + selectedBill.number) },
            text = {
                OutlinedTextField(
                    cancelReason,
                    { cancelReason = it.take(500) },
                    label = { Text("เหตุผลอย่างน้อย 3 ตัวอักษร") }
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !busy && cancelReason.trim().length >= 3,
                    onClick = {
                        cancelOpen = false
                        val billId = selectedBill.id
                        runMutation("ยกเลิกบิลแล้ว", null) {
                            api.cancelBill(auth, billId, cancelReason)
                        }
                    }
                ) { Text("ยืนยันยกเลิก") }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { cancelOpen = false }) { Text("กลับ") }
            }
        )
    }

    if (optionTarget != null) {
        val product = optionTarget!!
        MerchantPosOptionSelectionDialog(
            product = product,
            groups = product.optionGroups,
            confirmLabel = if (posNetworkValidated(context) && offlineDraft == null && !offlineCatalogOnly) "เพิ่มลงบิล" else "เพิ่มลงร่าง",
            onDismiss = { if (!busy) optionTarget = null },
            onConfirm = { options ->
                optionTarget = null
                addPosProduct(product, options.toString())
            }
        )
    }

    if (refundTarget != null) {
        val bill = refundTarget!!
        AlertDialog(
            onDismissRequest = { if (!busy) refundTarget = null },
            title = { Text("บันทึกคืนเงินจริง · " + bill.number) },
            text = {
                OutlinedTextField(
                    refundReason,
                    { refundReason = it.take(500) },
                    label = { Text("เหตุผลอย่างน้อย 5 ตัวอักษร") }
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !busy && refundReason.trim().length >= 5,
                    onClick = {
                        refundTarget = null
                        runMutation("บันทึกคืนเงินจริงแล้ว", null) {
                            api.refundBill(auth, bill.id, refundReason)
                        }
                    }
                ) { Text("ยืนยันคืนเงินจริง") }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { refundTarget = null }) { Text("กลับ") }
            }
        )
    }

    if (priceTarget != null) {
        val product = priceTarget!!
        AlertDialog(
            onDismissRequest = { if (!busy) priceTarget = null },
            title = { Text("ราคาหน้าร้าน · " + product.name) },
            text = {
                OutlinedTextField(
                    priceText,
                    { priceText = it.filter { ch -> ch.isDigit() || ch == '.' } },
                    label = { Text("ราคาหน้าร้าน") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        val price = priceText.toDoubleOrNull()
                        if (price == null || price !in 0.0..999999.0) {
                            message = "ราคาหน้าร้านไม่ถูกต้อง"
                        } else {
                            priceTarget = null
                            runMutation("แก้ราคาหน้าร้านแล้ว", selectedBillId) {
                                api.changePrice(auth, product.id, price)
                            }
                        }
                    }
                ) { Text("บันทึก") }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { priceTarget = null }) { Text("กลับ") }
            }
        )
    }

    if (tableDialog) {
        AlertDialog(
            onDismissRequest = { if (!busy) tableDialog = false },
            title = { Text(if (editingTable == null) "เพิ่มโต๊ะ" else "แก้ไขโต๊ะ") },
            text = {
                Column {
                    OutlinedTextField(
                        tableLabel,
                        { tableLabel = it.take(40) },
                        label = { Text("ชื่อ/หมายเลขโต๊ะ") },
                        singleLine = true
                    )
                    if (editingTable != null) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(tableActive, { tableActive = it }, enabled = !busy)
                            Text("เปิดใช้งานโต๊ะ")
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !busy && tableLabel.trim().isNotEmpty(),
                    onClick = {
                        val id = editingTable?.id
                        val label = tableLabel
                        val active = tableActive
                        savePosTable(id, label, active)
                    }
                ) { Text("บันทึกโต๊ะ") }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { tableDialog = false }) { Text("กลับ") }
            }
        )
    }

    if (receiptDialogBillId != null && snap != null) {
        val paid = snap.bills.firstOrNull {
            it.id == receiptDialogBillId &&
                it.paymentStatus == "PAID" &&
                it.billStatus == "CLOSED"
        }
        if (paid != null) {
            val receiptPrintKey = merchantReceiptPrintKey(snap, paid)
            AlertDialog(
                onDismissRequest = { if (!busy) receiptDialogBillId = null },
                title = { Text("ใบเสร็จรับเงิน · " + paid.number) },
                text = {
                    Column(
                        Modifier.fillMaxWidth().heightIn(max = 420.dp)
                            .verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text("บิลนี้รับชำระและปิดจากเซิร์ฟเวอร์แล้ว",
                            color = QgGreen, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                        SelectionContainer {
                            Text(merchantReceiptTicket(snap, paid), fontSize = 13.sp)
                        }
                    }
                },
                confirmButton = {
                    TextButton(
                        enabled = !busy && pendingPrintCount == 0,
                        onClick = {
                            if (printerSettings.bridgeUrl.isBlank() || receiptPrintKey == null) {
                                receiptDialogBillId = null
                                view = "printer"
                                message = "ตั้งค่า HTTPS Print Bridge ก่อนพิมพ์ใบเสร็จ"
                            } else {
                                sendToPrinter(
                                    settings = printerSettings,
                                    type = "receipt",
                                    text = merchantReceiptTicket(snap, paid),
                                    printedKey = receiptPrintKey,
                                    billId = paid.id,
                                    force = true,
                                    successMessage = "พิมพ์ใบเสร็จแล้ว · " + paid.number
                                )
                                receiptDialogBillId = null
                            }
                        }
                    ) {
                        Text(
                            if (printerSettings.bridgeUrl.isBlank()) "ตั้งค่าเครื่องพิมพ์"
                            else "พิมพ์ใบเสร็จ"
                        )
                    }
                },
                dismissButton = {
                    TextButton(enabled = !busy, onClick = { receiptDialogBillId = null }) {
                        Text("ปิด")
                    }
                }
            )
        }
    }

    if (qrTable != null && snap != null) {
        val table = qrTable!!
        AlertDialog(
            onDismissRequest = { if (!busy) qrTable = null },
            title = { Text(snap.shopName + " · " + table.label) },
            text = {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("สแกนเพื่อดูเมนูและสั่งอาหาร", fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(10.dp))
                    val token = table.qrToken
                    if (token.isNullOrBlank()) {
                        Text("โต๊ะนี้ยังไม่มี QR Code", color = QgMuted)
                    } else {
                        val link = tableQrLink(token)
                        val bitmap = remember(link) { createQrBitmap(link) }
                        if (bitmap != null) {
                            Image(
                                bitmap = bitmap.asImageBitmap(),
                                contentDescription = "QR Code " + table.label,
                                modifier = Modifier.size(230.dp)
                            )
                        }
                        Spacer(Modifier.height(8.dp))
                        SelectionContainer {
                            Text(link, fontSize = 10.sp, color = QgMuted)
                        }
                        Spacer(Modifier.height(8.dp))
                        OutlinedButton(
                            onClick = {
                                val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                clipboard.setPrimaryClip(ClipData.newPlainText("QueueGo table QR", link))
                                qrActionMessage = "คัดลอกลิงก์ QR Code แล้ว"
                                message = qrActionMessage
                            }
                        ) { Text("คัดลอกลิงก์") }
                        Spacer(Modifier.height(6.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            OutlinedButton(
                                onClick = {
                                    if (bitmap != null) {
                                        pendingQrBitmap = bitmap
                                        qrSaveLauncher.launch(tableQrFileName(snap.shopName, table.label))
                                    }
                                },
                                enabled = bitmap != null && !busy,
                                modifier = Modifier.weight(1f),
                                contentPadding = PaddingValues(horizontal = 6.dp)
                            ) { Text("บันทึก QR", fontSize = 12.sp) }
                            OutlinedButton(
                                onClick = {
                                    if (bitmap == null) {
                                        qrActionMessage = "ยังสร้าง QR Code ไม่สำเร็จ"
                                    } else {
                                        val result = runCatching {
                                            printTableQr(context, snap.shopName + " · " + table.label, bitmap)
                                        }
                                        qrActionMessage = result.fold(
                                            onSuccess = { "เปิดหน้าพิมพ์ QR Code แล้ว" },
                                            onFailure = {
                                                "เปิดหน้าพิมพ์ QR Code ไม่สำเร็จ: " +
                                                    (it.message ?: "ข้อผิดพลาด")
                                            }
                                        )
                                    }
                                    message = qrActionMessage
                                },
                                enabled = bitmap != null && !busy,
                                modifier = Modifier.weight(1f),
                                contentPadding = PaddingValues(horizontal = 6.dp)
                            ) { Text("พิมพ์ QR", fontSize = 12.sp) }
                        }
                        qrActionMessage?.let { actionMessage ->
                            Text(
                                actionMessage,
                                color = if (actionMessage.contains("ไม่สำเร็จ")) QgRed else QgMuted,
                                fontSize = 11.sp
                            )
                        }
                    }
                }
            },
            confirmButton = {
                if (table.qrToken.isNullOrBlank()) {
                    TextButton(
                        enabled = !busy,
                        onClick = { createTableQr(table) }
                    ) { Text("สร้าง QR Code") }
                }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { qrTable = null }) { Text("ปิด") }
            }
        )
    }

    if (confirmDraftSubmit && offlineDraft != null && snap != null) {
        val draft = offlineDraft!!
        val products = draft.items.mapNotNull { item ->
            snap.products.firstOrNull { it.id == item.productId }?.let { product ->
                runCatching { item to posOfflineDraftItem(product, item.optionsJson) }.getOrNull()
            }
        }
        val changed = products.filter { (item, current) -> posOfflineDraftLineChanged(item, current) }
        val total = products.sumOf { (item, current) -> current.priceSnapshot * item.quantity }
        AlertDialog(
            onDismissRequest = { if (!busy) confirmDraftSubmit = false },
            title = { Text("ตรวจร่างก่อนสร้างบิล") },
            text = {
                Column {
                    Text("ส่งรายการไปตรวจสอบราคาและสิทธิ์บนเซิร์ฟเวอร์หรือไม่? จะสร้างบิลจริงเท่านั้น ยังไม่ชำระเงินและไม่ส่งเข้าครัว")
                    Spacer(Modifier.height(8.dp))
                    Text("ยอดจากราคาปัจจุบัน: ฿${money(total)}", fontWeight = FontWeight.Bold)
                    products.filter { it.second.optionLabel.isNotBlank() }.forEach { (item, current) ->
                        Text("${item.nameSnapshot} × ${item.quantity} · ${current.optionLabel}", fontSize = 12.sp)
                    }
                    changed.forEach { (item, current) ->
                        Text("${item.nameSnapshot} → ${current.nameSnapshot} · ฿${money(item.priceSnapshot)} → ฿${money(current.priceSnapshot)}", fontSize = 12.sp)
                    }
                }
            },
            confirmButton = {
                TextButton(enabled = !busy && products.size == draft.items.size, onClick = ::commitReviewedDraft) { Text("ส่งเป็นบิลจริง") }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { confirmDraftSubmit = false }) { Text("กลับไปตรวจร่าง") }
            }
        )
    }

    if (confirmDraftDiscard && offlineDraft != null) {
        AlertDialog(
            onDismissRequest = { confirmDraftDiscard = false },
            title = { Text("ลบร่าง POS บนอุปกรณ์นี้?") },
            text = { Text("ร่างนี้ยังไม่ใช่บิลและยังไม่มีการรับชำระเงิน") },
            confirmButton = {
                TextButton(onClick = { confirmDraftDiscard = false; discardOfflineDraft() }) { Text("ลบร่าง") }
            },
            dismissButton = { TextButton(onClick = { confirmDraftDiscard = false }) { Text("กลับ") } }
        )
    }
}

@Composable
private fun PosOfflineDraftPanel(
    draft: PosOfflineDraft,
    snapshot: PosSnapshot?,
    online: Boolean,
    enabled: Boolean,
    onSubmit: () -> Unit,
    onDiscard: () -> Unit
) {
    val currentProducts = draft.items.map { item ->
        item to snapshot?.products?.firstOrNull { it.id == item.productId }?.let { product ->
            runCatching { posOfflineDraftItem(product, item.optionsJson) }.getOrNull()
        }
    }
    val pending = draft.items.any { it.requestIds.isNotEmpty() }
    val valid = currentProducts.all { it.second != null }
    val changes = currentProducts.count { (item, current) ->
        current != null && posOfflineDraftLineChanged(item, current)
    }
    QgCard(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Text("ร่างตะกร้าบนอุปกรณ์นี้", fontWeight = FontWeight.Black)
            Text(if (online) "ออนไลน์ · ตรวจสินค้าและราคาปัจจุบันก่อนส่ง" else "ออฟไลน์ · ยังไม่สร้างบิล ไม่ชำระเงิน และไม่ส่งเข้าครัว",
                color = if (online) QgGreen else QgRed, fontSize = 12.sp)
            currentProducts.take(4).forEach { (item, current) ->
                Text("${item.nameSnapshot} × ${item.quantity}" +
                    if (current != null && posOfflineDraftLineChanged(item, current))
                        " · ปัจจุบัน ${current.nameSnapshot} ฿${money(current.priceSnapshot)}" else " · ฿${money(item.priceSnapshot)}",
                    fontSize = 12.sp)
                if (item.optionLabel.isNotBlank()) Text(item.optionLabel, fontSize = 11.sp, color = QgMuted)
            }
            if (draft.items.size > 4) Text("และอีก ${draft.items.size - 4} รายการ", color = QgMuted, fontSize = 11.sp)
            if (changes > 0) Text("มี ${changes} รายการที่ชื่อหรือราคาเปลี่ยน · ตรวจทานก่อนส่ง", color = QgRed, fontSize = 11.sp)
            if (online && !valid) Text("มีสินค้าหรือตัวเลือกที่ไม่พร้อมขาย กรุณาตรวจร่างอีกครั้ง", color = QgRed, fontSize = 11.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(enabled = enabled && online && snapshot != null && valid, onClick = onSubmit) { Text("ตรวจและส่งเมื่อออนไลน์") }
                OutlinedButton(enabled = !pending, onClick = onDiscard) { Text(if (pending) "ตรวจผลก่อนลบ" else "ลบร่าง") }
            }
        }
    }
}

@Composable
private fun PosTabs(
    current: String,
    owner: Boolean,
    kitchenEnabled: Boolean,
    cashierEnabled: Boolean,
    codesEnabled: Boolean,
    stockEnabled: Boolean,
    unreadNotifications: Int,
    connected: Boolean,
    showMerchantAppShortcuts: Boolean,
    onNavigateApp: (String) -> Unit,
    onSelect: (String) -> Unit,
    vertical: Boolean = false
) {
    val tabs = buildList {
        add("counter" to "ขายหน้าร้าน")
        if (kitchenEnabled) {
            add("tables" to "โต๊ะ")
            add("kitchen" to "ครัว")
        }
        add("bills" to "คิดเงิน")
        if (cashierEnabled) add("shifts" to "กะเงินสด")
        if (codesEnabled) add("codes" to "รหัสสินค้า")
        if (owner) {
            add("reports" to "ยอดขาย")
            add("credit" to "เครดิตร้านค้า")
            add("history" to "ประวัติ")
            add("delivery" to "Delivery")
        }
        if (owner) add("tax" to "ภาษี POS")
        add("printer" to "เครื่องพิมพ์")
        if (owner) {
            add("staff" to "พนักงาน")
        }
    }
    // Share the exact same authorized Merchant destinations across phone and tablet.
    // The standalone POS-staff host never receives these shortcuts.
    val shortcuts = buildList {
        if (showMerchantAppShortcuts) {
            add("orders" to "ออเดอร์ออนไลน์")
            add("notifications" to if (unreadNotifications > 0) "แจ้งเตือน (${unreadNotifications})" else "แจ้งเตือน")
            add("products" to "สินค้าและสต็อก")
            if (stockEnabled) add("market-stock" to "สต็อกสินค้า")
            add("profile" to "ตั้งค่าร้าน")
        }
    }
    var shopMenuExpanded by rememberSaveable { mutableStateOf(false) }
    if (vertical) {
        Surface(
            modifier = Modifier.width(164.dp).fillMaxHeight(),
            color = Color(0xFFFBECEF)
        ) {
            Column(
                modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState())
                    .padding(horizontal = 10.dp, vertical = 16.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("QueueMarket POS", color = Color(0xFF30343A),
                        fontSize = 16.sp, fontWeight = FontWeight.Black)
                }
                Text(
                    if (connected) "● เชื่อมต่อออนไลน์" else "● ไม่มีอินเทอร์เน็ต",
                    color = if (connected) Color(0xFF15803D) else Color(0xFFA16207),
                    fontSize = 11.sp,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp)
                )
                if (showMerchantAppShortcuts) {
                    Text(
                        "เมนูหลัก",
                        color = Color(0xFF747B85), fontSize = 11.sp,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp)
                    )
                }
                // These destinations are existing authenticated Merchant pages,
                // not demo screens or a separate order engine.
                shortcuts.forEach { (route, label) ->
                    Surface(
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .clickable { onNavigateApp(route) }
                            .semantics { contentDescription = "เปิด $label" },
                        color = Color.Transparent,
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Text(
                            label,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 14.dp),
                            fontSize = 13.sp,
                            color = Color(0xFFE5E7EB),
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
                Text(
                    "ระบบขายและจัดการ POS",
                    color = Color(0xFF747B85), fontSize = 11.sp,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 9.dp)
                )
                tabs.forEach { (key, label) ->
                    val selected = key == current
                    Surface(
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .clickable { onSelect(key) }
                            .semantics { contentDescription = "เมนู POS $label" },
                        shape = RoundedCornerShape(11.dp),
                        color = if (selected) QgRed else Color.Transparent
                    ) {
                        Row(
                            Modifier.padding(horizontal = 11.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                label,
                                color = if (selected) Color.White else Color(0xFF30343A),
                                fontSize = 13.sp,
                                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium
                            )
                        }
                    }
                }
            }
        }
    } else {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        // Keep a swipeable compact navigation strip for small screens.
        val mobile = maxWidth <= 650.dp
        val narrow = maxWidth <= 700.dp
        val shape = RoundedCornerShape(if (mobile) 9.dp else 10.dp)
        val tabHeight = if (mobile) 48.dp else if (narrow) 48.dp else 48.dp
        val labelSize = if (mobile) 14.sp else 14.sp
        val labelLine = if (mobile) 18.sp else 18.sp
        val padding = PaddingValues(horizontal = if (mobile) 10.dp else if (narrow) 11.dp else 13.dp,
            vertical = 6.dp)
        Row(
            Modifier.fillMaxWidth().background(if (mobile) Color(0xFFF7F8FA) else Color(0xFFF6F7F9))
                .horizontalScroll(rememberScrollState()).padding(start = 10.dp, end = 10.dp,
                    top = 3.dp, bottom = 3.dp),
            horizontalArrangement = Arrangement.spacedBy(if (mobile) 2.dp else 4.dp)
        ) {
            if (shortcuts.isNotEmpty()) {
                Box {
                    OutlinedButton(
                        onClick = { shopMenuExpanded = true },
                        modifier = Modifier.heightIn(min = 48.dp),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 7.dp)
                    ) { QgIcon("store", Modifier.size(18.dp), QgRed); Spacer(Modifier.width(6.dp)); Text("เมนูร้าน", fontSize = 14.sp, maxLines = 1) }
                    DropdownMenu(
                        expanded = shopMenuExpanded,
                        onDismissRequest = { shopMenuExpanded = false }
                    ) {
                        shortcuts.forEach { (route, label) ->
                            DropdownMenuItem(
                                text = { Text(label, fontSize = 14.sp) },
                                onClick = {
                                    shopMenuExpanded = false
                                    onNavigateApp(route)
                                }
                            )
                        }
                    }
                }
            }
            if (showMerchantAppShortcuts) {
                OutlinedButton(
                    onClick = { onNavigateApp(if (stockEnabled) "market-stock" else "products") },
                    modifier = Modifier.heightIn(min = 48.dp)
                        .semantics { contentDescription = "เปิดสต๊อกสินค้า" },
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 7.dp)
                ) {
                    Text("▦ สต๊อกสินค้า", fontSize = 14.sp, maxLines = 1)
                }
            }
            tabs.forEach { (key, label) ->
                val active = key == current
                val tabModifier = Modifier.widthIn(min = if (narrow) 0.dp else 88.dp).heightIn(min = tabHeight)
                    .then(if (active && !mobile) Modifier.dropShadow(shape,
                        Shadow(radius = 5.dp, color = Color(0xFF20242A).copy(alpha = 0.08f), offset = DpOffset(0.dp, 1.dp))) else Modifier)
                    .clip(shape)
                    .drawWithContent {
                        drawContent()
                        if (active && mobile) {
                            val stroke = 2.dp.toPx()
                            drawLine(Color(0xFFED163D), Offset(0f, size.height - stroke / 2),
                                Offset(size.width, size.height - stroke / 2), strokeWidth = stroke)
                        }
                    }
                if (active) {
                    Button(onClick = { onSelect(key) }, modifier = tabModifier, shape = shape,
                        colors = ButtonDefaults.buttonColors(containerColor = QgRed,
                            contentColor = Color.White),
                        border = null,
                        contentPadding = padding
                    ) { Text(label, fontSize = labelSize, lineHeight = labelLine, fontWeight = FontWeight.Bold) }
                } else {
                    TextButton(onClick = { onSelect(key) }, modifier = tabModifier, shape = shape,
                        colors = ButtonDefaults.textButtonColors(contentColor = if (mobile) Color(0xFF737B86) else Color(0xFF6B7280)),
                        contentPadding = padding
                    ) { Text(label, fontSize = labelSize, lineHeight = labelLine, fontWeight = FontWeight.Bold) }
                }
            }
        }
    }
    HorizontalDivider(color = Color(0xFFE8EBEF))
    }
}

@Composable
private fun PosCounterView(
    snapshot: PosSnapshot,
    barcodeFocusRequester: FocusRequester,
    selectedBill: PosBill?,
    mode: String,
    tableId: String?,
    noTable: Boolean,
    note: String,
    search: String,
    selectedCategory: String,
    barcode: String,
    barcodeMatched: PosProduct?,
    barcodeStatus: String?,
    barcodeLoading: Boolean,
    bestSellerNames: Set<String>,
    busy: Boolean,
    pendingCreate: Boolean,
    canSwitchContext: Boolean,
    canReceive: Boolean,
    kitchenEnabled: Boolean,
    canSendKitchen: Boolean,
    canServe: Boolean,
    canDiscount: Boolean,
    canCancel: Boolean,
    canClose: Boolean,
    canEditPrice: Boolean,
    canManageTables: Boolean,
    canOpenDelivery: Boolean,
    onManageTables: () -> Unit,
    onOpenDelivery: () -> Unit,
    onMode: (String) -> Unit,
    onTable: (String) -> Unit,
    onNoTable: () -> Unit,
    onNote: (String) -> Unit,
    onSearch: (String) -> Unit,
    onBarcodeChange: (String) -> Unit,
    onBarcodeLookup: () -> Unit,
    onBarcodeAdd: (PosProduct) -> Unit,
    onCategory: (String) -> Unit,
    onProduct: (PosProduct) -> Unit,
    onRetryPending: () -> Unit,
    onReduce: (PosLine) -> Unit,
    onOpenBill: (PosBill) -> Unit,
    onBillAction: (String, String) -> Unit,
    onDiscount: () -> Unit,
    onCancel: () -> Unit,
    onPay: () -> Unit,
    onEditPrice: (PosProduct) -> Unit
) {
    val openBills = snapshot.bills.filter { it.open }
    val lines = selectedBill?.let { snapshot.linesByOrder[it.id].orEmpty() }.orEmpty()
    // Match the Web POS: independent catalog + cart on wide landscape screens;
    // a persistent expandable cart summary on portrait/phone screens.
    var cartExpanded by rememberSaveable { mutableStateOf(false) }
    var showOrderNote by rememberSaveable { mutableStateOf(false) }
    val catalogContent: @Composable (Modifier) -> Unit = { area ->
        Column(area) {
        if (pendingCreate) {
            Surface(
                color = Color(0xFFFFF5E8),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    Modifier.padding(10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        "กำลังตรวจบิลก่อนหน้าที่ผลลัพธ์ไม่แน่ชัด",
                        modifier = Modifier.weight(1f),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold
                    )
                    OutlinedButton(onClick = onRetryPending, enabled = !busy) {
                        Text("ตรวจบิลเดิม", fontSize = 10.sp)
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
        }
        Row(
            Modifier.fillMaxWidth().padding(bottom = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (kitchenEnabled) {
                Row(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    PosChoiceButton("ทานที่ร้าน",
                        icon = "utensils",
                        selected = mode == "DINE_IN",
                        modifier = Modifier.weight(1f),
                        enabled = canSwitchContext
                    ) { onMode("DINE_IN") }
                    PosChoiceButton("รับกลับ",
                        icon = "bag",
                        selected = mode == "TAKEAWAY",
                        modifier = Modifier.weight(1f),
                        enabled = canSwitchContext
                    ) { onMode("TAKEAWAY") }
                }
            } else {
                Surface(
                    color = QgRed,
                    shape = RoundedCornerShape(11.dp)
                ) {
                    Text(
                        "ขายสินค้า",
                        modifier = Modifier.padding(horizontal = 17.dp, vertical = 12.dp),
                        color = Color.White,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
            if (canOpenDelivery) {
                PosChoiceButton("เดลิเวอรี", false, enabled = canSwitchContext, icon = "orders") { onOpenDelivery() }
            }
        }
        if (kitchenEnabled && mode == "DINE_IN") {
            Spacer(Modifier.height(6.dp))
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("เลือกโต๊ะ", fontSize = 14.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                if (canManageTables) {
                    TextButton(onClick = onManageTables, enabled = canSwitchContext,
                        modifier = Modifier.heightIn(min = 48.dp)) {
                        Text("จัดการโต๊ะ / QR", fontSize = 13.sp, color = QgRed)
                    }
                }
            }
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val columns = when {
                    maxWidth >= 900.dp -> 4
                    maxWidth >= 500.dp -> 3
                    else -> 2
                }
                val choices: List<PosTable?> = listOf(null) + snapshot.tables.filter { it.active }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    choices.chunked(columns).forEach { rowChoices ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            rowChoices.forEach { table ->
                                val bill = table?.let { item -> openBills.firstOrNull { it.tableId == item.id } }
                                val selected = if (table == null) noTable else tableId == table.id
                                val label = table?.label ?: "ไม่ระบุโต๊ะ"
                                val status = when {
                                    bill != null -> "ไม่ว่าง"
                                    table == null -> "ทานที่ร้าน"
                                    else -> "ว่าง"
                                }
                                if (table == null) {
                                    PosTableChoiceButton(
                                        label = label,
                                        status = status,
                                        selected = noTable,
                                        enabled = canSwitchContext,
                                        modifier = Modifier.weight(1f).heightIn(min = 104.dp),
                                        billNumber = bill?.number,
                                        noTable = true,
                                        onClick = onNoTable
                                    )
                                } else {
                                    PosTableChoiceButton(
                                        label,
                                        status,
                                        tableId == table.id,
                                        enabled = canSwitchContext,
                                        modifier = Modifier.weight(1f).heightIn(min = 104.dp),
                                        billNumber = bill?.number,
                                        onClick = { onTable(table.id) }
                                    )
                                }
                            }
                            repeat(columns - rowChoices.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(10.dp))
        OutlinedTextField(
            search,
            onSearch,
            label = { Text(if (kitchenEnabled) "ค้นหาเมนู" else "ค้นหาสินค้า") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(8.dp))
        if (!kitchenEnabled) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(barcode, onBarcodeChange, label = { Text("บาร์โค้ด / SKU") },
                    placeholder = { Text("พิมพ์หรือใช้เครื่องสแกน USB/Bluetooth") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { onBarcodeLookup() }),
                    enabled = !busy && !barcodeLoading,
                    modifier = Modifier.weight(1f).focusRequester(barcodeFocusRequester))
                Button(onClick = onBarcodeLookup,
                    enabled = !busy && !barcodeLoading && barcode.isNotBlank() && canReceive && !pendingCreate,
                    colors = ButtonDefaults.buttonColors(containerColor = QgRed),
                    modifier = Modifier.heightIn(min = 50.dp)) { Text(if (barcodeLoading) "ค้นหา…" else "ค้นหา") }
            }
            barcodeStatus?.let { Text(it, fontSize = 12.sp,
                color = if (barcodeMatched == null) QgRed else Color(0xFF15803D)) }
            barcodeMatched?.let { product ->
                Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(product.name, Modifier.weight(1f), fontWeight = FontWeight.Bold)
                    Button(onClick = { onBarcodeAdd(product) }, enabled = !busy && !pendingCreate && canReceive,
                        colors = ButtonDefaults.buttonColors(containerColor = QgRed)) { Text("เพิ่มเข้าบิล") }
                }
            }
        }
        val menuCategories = snapshot.products.mapNotNull { product ->
            product.category?.trim()?.takeIf { it.isNotBlank() }
        }.distinct()
        if (menuCategories.isNotEmpty() || bestSellerNames.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            Text("หมวดหมู่", fontWeight = FontWeight.Bold, fontSize = 14.sp)
            Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(7.dp)
            ) {
                PosChoiceButton("ทั้งหมด", selectedCategory == "all") { onCategory("all") }
                if (bestSellerNames.isNotEmpty()) PosChoiceButton("สินค้าขายดี · 7 วัน", selectedCategory == "__best_seller__") {
                    onCategory("__best_seller__")
                }
                menuCategories.forEach { category ->
                    PosChoiceButton(category, selectedCategory == category) { onCategory(category) }
                }
            }
        }
        Spacer(Modifier.height(5.dp))
        if (showOrderNote || note.isNotBlank()) {
            OutlinedTextField(
                note,
                onNote,
                label = { Text(if (kitchenEnabled) "หมายเหตุสำหรับครัว (ถ้ามี)" else "หมายเหตุรายการ (ถ้ามี)") },
                modifier = Modifier.fillMaxWidth(),
                minLines = 1,
                maxLines = 3
            )
            if (note.isBlank()) {
                TextButton(onClick = { showOrderNote = false }) {
                    Text("ซ่อนหมายเหตุ", fontSize = 12.sp, color = QgMuted)
                }
            }
        } else {
            TextButton(onClick = { showOrderNote = true }, modifier = Modifier.heightIn(min = 44.dp)) {
                Text("＋ เพิ่มหมายเหตุ", fontSize = 13.sp, color = QgMuted)
            }
        }
        Spacer(Modifier.height(6.dp))

        QgSectionTitle(if (kitchenEnabled) "เมนูอาหาร" else "สินค้า", if (selectedBill == null) "เลือกสินค้าเพื่อเริ่มบิล" else selectedBill.number)
        Spacer(Modifier.height(8.dp))
        val products = snapshot.products.filter {
            (selectedCategory == "all" || (selectedCategory == "__best_seller__" && it.name.trim() in bestSellerNames) ||
                (selectedCategory != "__best_seller__" && it.category?.trim() == selectedCategory)) &&
                (search.isBlank() || it.name.contains(search.trim(), ignoreCase = true))
        }
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val menuColumns = when {
                maxWidth >= 660.dp -> 4
                maxWidth >= 480.dp -> 3
                else -> 2
            }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                products.chunked(menuColumns).forEach { row ->
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.Top
                    ) {
                        row.forEach { product ->
                            QgCard(
                                Modifier
                                    .weight(1f)
                                    .heightIn(min = 148.dp)
                                    .clickable(enabled = !busy && canReceive && !posProductSoldOut(product)) { onProduct(product) }
                                    .semantics { contentDescription = "เพิ่ม ${product.name} ลงบิล" }
                            ) {
                                Column {
                                    QgRemoteImage(
                                        product.image,
                                        Modifier.fillMaxWidth().height(if (menuColumns >= 3) 86.dp else 100.dp),
                                        product.name
                                    )
                                    Spacer(Modifier.height(8.dp))
                                    Text(
                                        product.name,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 13.sp,
                                        maxLines = 2
                                    )
                                    Row(
                                        Modifier.fillMaxWidth().padding(top = 3.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        Text("฿" + money(product.price),
                                            modifier = Modifier.weight(1f),
                                            color = QgRed, fontSize = 15.sp,
                                            fontWeight = FontWeight.ExtraBold)
                                        Box(
                                            modifier = Modifier.size(29.dp)
                                                .clip(RoundedCornerShape(8.dp))
                                                .background(
                                                    if (!busy && canReceive && !posProductSoldOut(product)) QgRed
                                                    else Color(0xFFE4E7EB)
                                                ),
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Text("＋", fontSize = 19.sp, fontWeight = FontWeight.Bold,
                                                color = if (!busy && canReceive && !posProductSoldOut(product))
                                                    Color.White else QgMuted)
                                        }
                                    }
                                    if (posProductInventoryTracked(product)) {
                                        Text(
                                            if (posProductSoldOut(product)) "สินค้าหมดสต็อก · เหลือ 0" else "เหลือ ${product.stock}",
                                            color = if (posProductSoldOut(product)) QgRed else QgMuted,
                                            fontSize = 11.sp,
                                            fontWeight = FontWeight.Bold
                                        )
                                    }
                                    if (canEditPrice) {
                                        TextButton(onClick = { onEditPrice(product) }, enabled = !busy) {
                                            Text("แก้ราคา", fontSize = 12.sp)
                                        }
                                    }
                                }
                            }
                        }
                        repeat(menuColumns - row.size) {
                            Spacer(Modifier.weight(1f))
                        }
                    }
                }
            }
        }
        if (products.isEmpty()) {
            QgCard(Modifier.fillMaxWidth()) { Text("ไม่พบสินค้าที่ขายหน้าร้าน", color = QgMuted) }
        }

        }
    }
    val billContent: @Composable (Modifier) -> Unit = { area ->
        Column(area) {        if (selectedBill != null) {
            Spacer(Modifier.height(10.dp))
            QgCard(Modifier.fillMaxWidth()) {
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(selectedBill.number, fontWeight = FontWeight.Black, fontSize = 18.sp)
                        Spacer(Modifier.weight(1f))
                        if (kitchenEnabled) QgStatusPill(selectedBill.kitchenStatus)
                    }
                    Spacer(Modifier.height(6.dp))
                    lines.forEach { line ->
                        // Reuse the existing authoritative add-product action for the bill's + control.
                        // Only offer it while this open bill can still be edited.
                        val matchingProduct = line.productId?.let { id ->
                            snapshot.products.firstOrNull { it.id == id && it.available }
                        }
                        Row(
                            Modifier.fillMaxWidth().padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text(line.name + " × " + line.quantity, fontWeight = FontWeight.Bold)
                                if (!line.description.isNullOrBlank()) {
                                    Text(line.description, color = QgMuted, fontSize = 10.sp)
                                }
                            }
                            Text("฿" + money(line.total), fontWeight = FontWeight.Bold)
                            if (selectedBill.kitchenStatus == "NEW" && line.productId != null) {
                                Spacer(Modifier.width(4.dp))
                                OutlinedButton(
                                    onClick = { onReduce(line) },
                                    enabled = !busy,
                                    modifier = Modifier.size(48.dp)
                                        .semantics { contentDescription = "ลดจำนวน ${line.name}" },
                                    contentPadding = PaddingValues(0.dp)
                                ) { Text("−", fontSize = 18.sp) }
                                if (matchingProduct != null) {
                                    Spacer(Modifier.width(4.dp))
                                    Button(
                                        onClick = { onProduct(matchingProduct) },
                                        enabled = !busy && canReceive && !pendingCreate &&
                                            !posProductSoldOut(matchingProduct),
                                        modifier = Modifier.size(48.dp)
                                            .semantics { contentDescription = "เพิ่มจำนวน ${line.name}" },
                                        contentPadding = PaddingValues(0.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = QgRed)
                                    ) { Text("+", fontSize = 18.sp) }
                                }
                            }
                        }
                        HorizontalDivider()
                    }
                    Row(Modifier.fillMaxWidth().padding(top = 8.dp)) {
                        Text(
                            "ยอดรวม" + if (selectedBill.discount > 0) " · ลด ฿" + money(selectedBill.discount) else "",
                            fontWeight = FontWeight.Bold
                        )
                        Spacer(Modifier.weight(1f))
                        Text("฿" + money(selectedBill.total), color = QgRed, fontWeight = FontWeight.Black)
                    }
                    PosBillTaxSummary(selectedBill)
                }
            }
            Spacer(Modifier.height(8.dp))
            if (kitchenEnabled) when (selectedBill.kitchenStatus) {
                "NEW" -> if (canSendKitchen) {
                    Button(
                        onClick = { onBillAction("send", "ส่งเข้าครัว") },
                        enabled = !busy,
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("ส่งเข้าครัว", fontWeight = FontWeight.Bold) }
                }
                "READY" -> if (canServe) {
                    Button(
                        onClick = { onBillAction("serve", "เสิร์ฟ") },
                        enabled = !busy,
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("เสิร์ฟแล้ว", fontWeight = FontWeight.Bold) }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                if (canDiscount) {
                    OutlinedButton(onClick = onDiscount, enabled = !busy, modifier = Modifier.weight(1f)) {
                        Text("ส่วนลด")
                    }
                }
                if (canClose && (!kitchenEnabled || selectedBill.kitchenStatus in setOf("READY", "SERVED"))) {
                    Button(onClick = onPay, enabled = !busy && posBillReadyForPayment(selectedBill), modifier = Modifier.weight(1f)) {
                        Text("คิดเงิน")
                    }
                }
                if (canCancel) {
                    OutlinedButton(onClick = onCancel, enabled = !busy, modifier = Modifier.weight(1f)) {
                        Text("ยกเลิกบิล")
                    }
                }
            }
        }

        Spacer(Modifier.height(16.dp))
        QgSectionTitle("บิลที่ยังไม่ปิด")
        Spacer(Modifier.height(7.dp))
        if (openBills.isEmpty()) {
            QgCard(Modifier.fillMaxWidth()) { Text("ยังไม่มีบิล", color = QgMuted) }
        } else {
            openBills.forEach { bill ->
                QgCard(
                    Modifier.fillMaxWidth().padding(bottom = 7.dp)
                        .clickable(enabled = canSwitchContext) { onOpenBill(bill) }
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(bill.number, fontWeight = FontWeight.ExtraBold)
                            Text(
                                if (bill.type == "DINE_IN") {
                                    "ทานที่ร้าน · " + (snapshot.tables.firstOrNull { it.id == bill.tableId }?.label ?: "ไม่ระบุโต๊ะ")
                                } else "รับกลับ",
                                color = QgMuted,
                                fontSize = 11.sp
                            )
                        }
                        Text("฿" + money(bill.total), color = QgRed, fontWeight = FontWeight.Black)
                    }
                }
            }
        }
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        // The outer Merchant rail already consumes 186dp on large tablets.
        // Switch to a persistent side cart based on the remaining workspace width.
        val desktopPos = maxWidth >= 680.dp && maxWidth > maxHeight
        val cartPanelWidth = if (maxWidth >= 1000.dp) 330.dp else 280.dp
        val cartDrawerMaxHeight = maxHeight * 0.62f
        val compactCheckoutActions = maxWidth < 400.dp || LocalDensity.current.fontScale >= 1.3f
        // A larger Android font scale or narrow phone needs a second action row:
        // never squeeze bill text under the real checkout controls.
        val billToggleButton: @Composable (Modifier) -> Unit = { modifier ->
            OutlinedButton(
                onClick = { cartExpanded = !cartExpanded },
                modifier = modifier.heightIn(min = 48.dp),
                shape = RoundedCornerShape(10.dp),
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)
            ) { Text(if (cartExpanded) "ซ่อน" else "ดูบิล", fontSize = 13.sp, maxLines = 1) }
        }
        val checkoutButton: @Composable (Modifier) -> Unit = { modifier ->
            if (selectedBill != null && canClose) {
                Button(
                    // Opens the existing authenticated cashier screen; never settles here.
                    onClick = onPay,
                    enabled = canSwitchContext && posBillReadyForPayment(selectedBill) &&
                        (!kitchenEnabled || selectedBill.kitchenStatus in setOf("READY", "SERVED")),
                    modifier = modifier.heightIn(min = 48.dp),
                    shape = RoundedCornerShape(10.dp),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = QgRed)
                ) { Text("คิดเงิน", fontSize = 14.sp, maxLines = 1) }
            }
        }
        if (desktopPos) {
            Row(
                Modifier.fillMaxSize().padding(horizontal = 10.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Surface(
                    modifier = Modifier.weight(1f).fillMaxHeight(),
                    color = Color.White, shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, Color(0xFFE9DFE2))
                ) {
                    catalogContent(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp))
                }
                Surface(
                    modifier = Modifier.width(cartPanelWidth).fillMaxHeight(),
                    color = Color.White, shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, Color(0xFFE9DFE2))
                ) {
                    billContent(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp))
                }
            }
        } else {
            Column(Modifier.fillMaxSize()) {
                catalogContent(
                    Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
                        .padding(horizontal = 10.dp, vertical = 8.dp)
                )
                Column(
                    // Keep the persistent bill toggle and expanded checkout above
                    // the soft keyboard while searching or entering a barcode on phones.
                    modifier = Modifier.fillMaxWidth()
                        .imePadding()
                        .padding(horizontal = 8.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    if (cartExpanded) {
                        Surface(
                            modifier = Modifier.fillMaxWidth().heightIn(max = cartDrawerMaxHeight),
                            color = Color.White, shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, Color(0xFFE9DFE2)),
                            shadowElevation = 2.dp
                        ) {
                            billContent(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(12.dp))
                        }
                    }
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        color = Color.White, shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, Color(0xFFE9DFE2)),
                        shadowElevation = 1.dp
                    ) {
                        Column(
                            Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Row(
                                Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        if (selectedBill == null) "บิลที่ยังไม่ปิด ${openBills.size}" else selectedBill.number,
                                        fontSize = 14.sp, fontWeight = FontWeight.Bold, color = QgInk,
                                        maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis
                                    )
                                    Text(
                                        if (selectedBill == null) "เลือกสินค้าเพื่อเริ่มบิล"
                                        else "${lines.sumOf { it.quantity }} ชิ้น · ฿${money(selectedBill.total)}",
                                        fontSize = 13.sp, color = QgRed, maxLines = 1,
                                        overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis
                                    )
                                }
                                if (!compactCheckoutActions) {
                                    billToggleButton(Modifier)
                                    checkoutButton(Modifier)
                                }
                            }
                            if (compactCheckoutActions) {
                                Row(
                                    Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    billToggleButton(Modifier.weight(1f))
                                    if (selectedBill != null && canClose) {
                                        checkoutButton(Modifier.weight(1f))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PosTablesView(
    snapshot: PosSnapshot,
    busy: Boolean,
    canSwitchContext: Boolean,
    canManage: Boolean,
    onOpen: (PosTable) -> Unit,
    onNoTable: () -> Unit,
    onAdd: () -> Unit,
    onEdit: (PosTable) -> Unit,
    onQr: (PosTable) -> Unit,
    onDelete: (PosTable) -> Unit
) {
    val openBills = snapshot.bills.filter { it.open }
    val occupiedCount = snapshot.tables.count { table ->
        openBills.any { it.tableId == table.id }
    }
    val availableCount = snapshot.tables.count { table ->
        table.active && openBills.none { it.tableId == table.id }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // QgSectionTitle uses fillMaxWidth. Putting it inside a Row previously
        // measured the title at full width, clipping "เพิ่มโต๊ะ" off the tablet.
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(22.dp),
            color = Color.White,
            shadowElevation = 1.dp
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Column(Modifier.weight(1f)) {
                        Text("จัดการโต๊ะ", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
                        Text("เปิดโต๊ะ รับออเดอร์ และ QR Code",
                            fontSize = 12.sp, color = QgMuted)
                    }
                    if (canManage) {
                        Button(
                            onClick = onAdd,
                            enabled = !busy,
                            modifier = Modifier.heightIn(min = 48.dp),
                            shape = RoundedCornerShape(14.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = QgRed)
                        ) {
                            Text("＋ เพิ่มโต๊ะ", fontSize = 14.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    listOf(
                        Triple("ทั้งหมด", snapshot.tables.size, Color(0xFF343941)),
                        Triple("ว่าง", availableCount, Color(0xFF18835B)),
                        Triple("มีบิล", occupiedCount, QgRed)
                    ).forEach { (label, count, tone) ->
                        Surface(
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(14.dp),
                            color = Color(0xFFF7F8FA)
                        ) {
                            Column(
                                Modifier.padding(vertical = 10.dp),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Text(count.toString(), fontSize = 21.sp,
                                    color = tone, fontWeight = FontWeight.ExtraBold)
                                Text(label, fontSize = 11.sp, color = QgMuted)
                            }
                        }
                    }
                }
            }
        }

        if (snapshot.tables.isEmpty()) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = Color.White,
                shape = RoundedCornerShape(20.dp)
            ) {
                Column(
                    Modifier.fillMaxWidth().padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text("ยังไม่มีโต๊ะ", fontSize = 18.sp, fontWeight = FontWeight.Bold)
                    Text("เริ่มด้วยการเพิ่มหมายเลขโต๊ะ แล้วเปิดรับออเดอร์หรือสร้าง QR Code",
                        color = QgMuted, fontSize = 12.sp)
                    if (canManage) {
                        Button(onClick = onAdd, enabled = !busy,
                            colors = ButtonDefaults.buttonColors(containerColor = QgRed)
                        ) { Text("＋ เพิ่มโต๊ะแรก") }
                    }
                }
            }
        } else {
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val columnCount = if (maxWidth >= 650.dp) 2 else 1
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    snapshot.tables.chunked(columnCount).forEach { rowTables ->
                        Row(
                            Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.Top
                        ) {
                            rowTables.forEach { table ->
                                val bill = openBills.firstOrNull { it.tableId == table.id }
                                val status = when {
                                    bill != null -> "มีออเดอร์ · " + bill.number
                                    table.active -> "พร้อมรับออเดอร์"
                                    else -> "ปิดใช้งาน"
                                }
                                Surface(
                                    modifier = Modifier.weight(1f),
                                    shape = RoundedCornerShape(20.dp),
                                    color = Color.White,
                                    shadowElevation = 1.dp,
                                    border = androidx.compose.foundation.BorderStroke(
                                        1.dp, Color(0xFFE9EBEF)
                                    )
                                ) {
                                    Column(
                                        Modifier.fillMaxWidth().padding(14.dp),
                                        verticalArrangement = Arrangement.spacedBy(10.dp)
                                    ) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                                        ) {
                                            Column(Modifier.weight(1f)) {
                                                Text(table.label, fontSize = 18.sp,
                                                    fontWeight = FontWeight.ExtraBold)
                                                Text(status, fontSize = 11.sp,
                                                    color = if (bill != null) QgRed else QgMuted)
                                            }
                                            Surface(
                                                shape = RoundedCornerShape(100.dp),
                                                color = when {
                                                    bill != null -> Color(0xFFFFE9ED)
                                                    table.active -> Color(0xFFE6F6EE)
                                                    else -> Color(0xFFF1F2F4)
                                                }
                                            ) {
                                                Text(
                                                    when {
                                                        bill != null -> "ไม่ว่าง"
                                                        table.active -> "ว่าง"
                                                        else -> "ปิด"
                                                    },
                                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                                    color = if (bill != null) QgRed
                                                        else if (table.active) Color(0xFF18835B)
                                                        else QgMuted,
                                                    fontSize = 11.sp, fontWeight = FontWeight.Bold
                                                )
                                            }
                                        }
                                        Button(
                                            onClick = { onOpen(table) },
                                            enabled = (table.active || bill != null) && canSwitchContext,
                                            modifier = Modifier.fillMaxWidth().heightIn(min = 46.dp),
                                            shape = RoundedCornerShape(12.dp),
                                            colors = ButtonDefaults.buttonColors(containerColor = QgRed)
                                        ) {
                                            Text(if (bill == null) "เปิดโต๊ะ" else "ดูบิล " + bill.number,
                                                fontWeight = FontWeight.Bold)
                                        }
                                        if (canManage) {
                                            Row(
                                                Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                                            ) {
                                                OutlinedButton(
                                                    onClick = { onQr(table) },
                                                    enabled = !busy,
                                                    modifier = Modifier.weight(1f),
                                                    contentPadding = PaddingValues(horizontal = 4.dp)
                                                ) { Text("QR Code", fontSize = 12.sp) }
                                                OutlinedButton(
                                                    onClick = { onEdit(table) },
                                                    enabled = !busy,
                                                    modifier = Modifier.weight(1f),
                                                    contentPadding = PaddingValues(horizontal = 4.dp)
                                                ) { Text("แก้ไข", fontSize = 12.sp) }
                                                TextButton(
                                                    onClick = { onDelete(table) },
                                                    enabled = !busy,
                                                    modifier = Modifier.weight(1f),
                                                    contentPadding = PaddingValues(horizontal = 4.dp)
                                                ) { Text("ลบ", color = QgRed, fontSize = 12.sp) }
                                            }
                                        }
                                    }
                                }
                            }
                            if (columnCount == 2 && rowTables.size == 1) {
                                Spacer(Modifier.weight(1f))
                            }
                        }
                    }
                }
            }
        }

        OutlinedButton(
            onClick = onNoTable,
            enabled = canSwitchContext,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            shape = RoundedCornerShape(14.dp)
        ) {
            Text("＋ รับออเดอร์แบบไม่ระบุโต๊ะ", fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.height(20.dp))
    }
}

@Composable
private fun PosKitchenView(
    snapshot: PosSnapshot,
    busy: Boolean,
    can: (String) -> Boolean,
    onPosAction: (PosBill, String, String) -> Unit
) {
    val posBills = snapshot.bills.filter {
        it.open && it.kitchenStatus !in setOf("NEW", "SERVED")
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp)) {
        QgSectionTitle("คิวครัวหน้าร้าน", "เฉพาะบิล POS ของร้านอาหารและคาเฟ่")
        Spacer(Modifier.height(10.dp))

        posBills.forEach { bill ->
            val all = snapshot.linesByOrder[bill.id].orEmpty()
            val lastBatch = all.maxOfOrNull { it.batch } ?: 0
            val lines = all.filter { it.batch == lastBatch && it.kitchenStatus != "SERVED" }
            QgCard(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
                Column {
                    Row {
                        Text(
                            if (bill.type == "DINE_IN") {
                                "ทานที่ร้าน · " + (snapshot.tables.firstOrNull { it.id == bill.tableId }?.label ?: "ไม่ระบุโต๊ะ")
                            } else "รับกลับ",
                            fontWeight = FontWeight.Black
                        )
                        Spacer(Modifier.weight(1f))
                        QgStatusPill(bill.kitchenStatus)
                    }
                    Text(bill.number, color = QgMuted, fontSize = 11.sp)
                    lines.forEach { line ->
                        Text(
                            line.name + " × " + line.quantity +
                                (line.description?.let { " · " + it } ?: ""),
                            fontSize = 12.sp
                        )
                    }
                    val action = when {
                        bill.kitchenStatus == "SENT_TO_KITCHEN" && can("cook_order") ->
                            "cook" to "เริ่มทำ"
                        bill.kitchenStatus == "COOKING" && can("ready_order") ->
                            "ready" to "พร้อมเสิร์ฟ"
                        bill.kitchenStatus == "READY" && can("serve_order") ->
                            "serve" to "เสิร์ฟแล้ว"
                        else -> null
                    }
                    if (action != null) {
                        Spacer(Modifier.height(7.dp))
                        Button(
                            onClick = { onPosAction(bill, action.first, action.second) },
                            enabled = !busy,
                            modifier = Modifier.fillMaxWidth()
                        ) { Text(action.second, fontWeight = FontWeight.Bold) }
                    }
                }
            }
        }

        if (posBills.isEmpty()) {
            QgCard(Modifier.fillMaxWidth()) { Text("ยังไม่มีออเดอร์เข้าครัว", color = QgMuted) }
        }
        Spacer(Modifier.height(28.dp))
    }
}

@Composable
private fun PosBillsView(
    bills: List<PosBill>,
    showKitchenStatus: Boolean,
    selected: PosBill?,
    paymentMethod: String,
    paymentMethodMenu: Boolean,
    cashReceived: String,
    busy: Boolean,
    canClose: Boolean,
    shift: PosCashShift?,
    shiftError: String?,
    shiftPending: Boolean,
    openingCash: String,
    countedCash: String,
    cashMovementAmount: String,
    cashMovementReason: String,
    pendingCashMovementType: String?,
    cashMovementPending: Boolean,
    onCashMovementAmount: (String) -> Unit,
    onCashMovementReason: (String) -> Unit,
    onCashMovement: (String) -> Unit,
    onOpeningCash: (String) -> Unit,
    onCountedCash: (String) -> Unit,
    onReloadShift: () -> Unit,
    onOpenShift: () -> Unit,
    onCloseShift: () -> Unit,
    onSelect: (PosBill) -> Unit,
    onPaymentMenu: (Boolean) -> Unit,
    onPaymentMethod: (String) -> Unit,
    onCash: (String) -> Unit,
    onPay: () -> Unit
) {
    val canPaySelected = selected != null && posBillReadyForPayment(selected) &&
        (!showKitchenStatus || selected.kitchenStatus in setOf("READY", "SERVED"))
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        QgSectionTitle("คิดเงินและปิดบิล", "รับชำระตามบิลจริง · บันทึกกับ QueueMarket POS")
        if (canClose) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = Color.White,
                shape = RoundedCornerShape(18.dp),
                border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFFE6E8ED))
            ) {
                Column(
                    Modifier.fillMaxWidth().padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("กะรับเงิน", fontWeight = FontWeight.ExtraBold,
                            modifier = Modifier.weight(1f))
                        Text(
                            if (shift?.open == true) "เปิดอยู่"
                            else if (shiftError != null) "ตรวจสอบไม่สำเร็จ"
                            else if (shift == null) "กำลังตรวจสอบ"
                            else "ยังไม่เปิดกะ",
                            color = if (shift?.open == true) Color(0xFF14804A) else QgRed,
                            fontWeight = FontWeight.Bold, fontSize = 12.sp
                        )
                    }
                    if (shiftError != null) {
                        Text(shiftError, color = QgRed, fontSize = 12.sp)
                        OutlinedButton(onClick = onReloadShift, enabled = !shiftPending && !busy) {
                            Text("ตรวจสอบกะอีกครั้ง")
                        }
                    }
                    if (cashMovementPending && shift?.open != true) {
                        Text(
                            "รายการเงินสดเดิมยังไม่ยืนยัน อย่าสร้างรายการใหม่ ให้ตรวจรายการเดิมด้วยรหัสคำขอเดิม",
                            color = QgRed, fontSize = 12.sp
                        )
                        Button(
                            onClick = { onCashMovement(pendingCashMovementType ?: "cash_in") },
                            enabled = !shiftPending && !busy,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 46.dp)
                        ) { Text("ตรวจรายการเดิม") }
                    }
                    if (shift != null && !shift.open) {
                        Text("เริ่มกะรับเงินก่อนปิดบิล (ไม่มีเงินทอนต้นกะให้ใส่ 0)",
                            fontSize = 12.sp, color = QgMuted)
                        OutlinedTextField(
                            openingCash, onOpeningCash,
                            label = { Text("เงินสดต้นกะ (บาท)") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true, modifier = Modifier.fillMaxWidth()
                        )
                        Button(
                            onClick = onOpenShift,
                            enabled = !busy && !shiftPending,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = QgRed)
                        ) { Text("เปิดกะรับเงิน", fontWeight = FontWeight.Bold) }
                    }
                    if (shift?.open == true) {
                        Text(
                            "เงินสดที่ควรมีในกะ ฿" +
                                money(shift.expectedCash ?: shift.openingFloat ?: 0.0),
                            fontWeight = FontWeight.Bold, fontSize = 13.sp
                        )
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Column(Modifier.weight(1f)) {
                                Text("เงินเข้า", color = QgMuted, fontSize = 12.sp)
                                Text("฿" + money(shift.cashInTotal ?: 0.0), fontWeight = FontWeight.Bold)
                            }
                            Column(Modifier.weight(1f)) {
                                Text("เงินออก", color = QgMuted, fontSize = 12.sp)
                                Text("฿" + money(shift.cashOutTotal ?: 0.0), fontWeight = FontWeight.Bold)
                            }
                        }
                        Text("บันทึกเงินสดระหว่างกะ", fontWeight = FontWeight.Bold)
                        OutlinedTextField(
                            cashMovementAmount, onCashMovementAmount,
                            label = { Text("จำนวนเงินเข้า/ออก (บาท)") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            enabled = !shiftPending && !busy && !cashMovementPending,
                            singleLine = true, modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedTextField(
                            cashMovementReason, onCashMovementReason,
                            label = { Text("เหตุผล (อย่างน้อย 5 ตัวอักษร)") },
                            enabled = !shiftPending && !busy && !cashMovementPending,
                            singleLine = true, modifier = Modifier.fillMaxWidth()
                        )
                        if (cashMovementPending) {
                            Text(
                                "มีรายการ " + (if (pendingCashMovementType == "cash_in") "เงินเข้า" else "เงินออก") + " ที่ยังไม่ยืนยัน ใช้ปุ่มตรวจรายการเดิมเพื่อส่งคำขอเดิมอย่างปลอดภัย",
                                color = QgRed, fontSize = 12.sp
                            )
                            Button(
                                onClick = { onCashMovement(pendingCashMovementType ?: "cash_in") },
                                enabled = !shiftPending && !busy,
                                modifier = Modifier.fillMaxWidth().heightIn(min = 46.dp)
                            ) { Text("ตรวจรายการเดิม") }
                        } else {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(
                                    onClick = { onCashMovement("cash_in") },
                                    enabled = !shiftPending && !busy,
                                    modifier = Modifier.weight(1f).heightIn(min = 46.dp)
                                ) { Text("เงินเข้า") }
                                OutlinedButton(
                                    onClick = { onCashMovement("cash_out") },
                                    enabled = !shiftPending && !busy,
                                    modifier = Modifier.weight(1f).heightIn(min = 46.dp)
                                ) { Text("เงินออก") }
                            }
                        }
                        OutlinedTextField(
                            countedCash, onCountedCash,
                            label = { Text("นับเงินสดจริงเพื่อปิดกะ") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true, modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedButton(
                            onClick = onCloseShift,
                            enabled = !busy && !shiftPending && countedCash.isNotBlank(),
                            modifier = Modifier.fillMaxWidth().heightIn(min = 46.dp)
                        ) { Text("ปิดกะและบันทึกยอดนับจริง") }
                    }
                }
            }
        } else {
            Text("บัญชีนี้ไม่มีสิทธิ์คิดเงิน โปรดใช้บัญชีเจ้าของร้านหรือแคชเชียร์",
                color = QgRed, fontSize = 12.sp)
        }

        Text("บิลรอคิดเงิน", fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
        if (bills.isEmpty()) {
            QgCard(Modifier.fillMaxWidth()) {
                Text("ยังไม่มีบิลรอชำระ", color = QgMuted)
            }
        } else {
            bills.forEach { bill ->
                val ready = !showKitchenStatus || bill.kitchenStatus in setOf("READY", "SERVED")
                Surface(
                    modifier = Modifier.fillMaxWidth()
                        .clickable(enabled = !busy && !shiftPending) { onSelect(bill) },
                    color = if (selected?.id == bill.id) Color(0xFFFFF2F4) else Color.White,
                    shape = RoundedCornerShape(14.dp),
                    border = androidx.compose.foundation.BorderStroke(
                        1.dp, if (selected?.id == bill.id) QgRed else Color(0xFFE9EAEE)
                    )
                ) {
                    Row(
                        Modifier.fillMaxWidth().padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(bill.number, fontWeight = FontWeight.ExtraBold)
                            Text(
                                if (ready) "พร้อมคิดเงิน" else "รอครัวพร้อม · " + bill.kitchenStatus,
                                color = if (ready) Color(0xFF14804A) else QgMuted,
                                fontSize = 12.sp
                            )
                        }
                        Text("฿" + money(bill.total),
                            color = QgRed, fontSize = 17.sp, fontWeight = FontWeight.ExtraBold)
                    }
                }
            }
        }

        if (selected != null && selected in bills) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = Color.White,
                shape = RoundedCornerShape(18.dp)
            ) {
                Column(
                    Modifier.fillMaxWidth().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text("คิดเงิน · " + selected.number, fontWeight = FontWeight.ExtraBold)
                    Text("ยอดรับชำระ", fontSize = 12.sp, color = QgMuted)
                    Text("฿" + money(selected.total), color = QgRed,
                        fontWeight = FontWeight.ExtraBold, fontSize = 30.sp)
                    PosBillTaxSummary(selected)
                    if (!canPaySelected) {
                        Text("บิลร้านอาหาร/คาเฟ่ต้องพร้อมจากครัวก่อนรับเงิน",
                            color = QgRed, fontSize = 12.sp)
                    }
                    Box {
                        OutlinedButton(
                            onClick = { onPaymentMenu(true) },
                            enabled = canClose && !busy && canPaySelected && shift?.open == true,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(posPaymentMethods.firstOrNull { it.first == paymentMethod }?.second ?: paymentMethod)
                        }
                        DropdownMenu(paymentMethodMenu, { onPaymentMenu(false) }) {
                            posPaymentMethods.forEach { (key, label) ->
                                DropdownMenuItem(text = { Text(label) }, onClick = { onPaymentMethod(key) })
                            }
                        }
                    }
                    val cash = cashReceived.toDoubleOrNull()
                    val cashTenderValid = paymentMethod != "cash" ||
                        (cash != null && cash.isFinite() && cash >= selected.total)
                    if (paymentMethod == "cash") {
                        OutlinedTextField(
                            cashReceived, onCash,
                            label = { Text("เงินสดที่รับ (บาท)") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true, modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedButton(
                            onClick = { onCash(money(selected.total)) },
                            enabled = canClose && !busy && canPaySelected && shift?.open == true
                        ) { Text("รับพอดี ฿" + money(selected.total)) }
                        Text(
                            "เงินทอน " + if (cash == null || !cash.isFinite()) "—" else "฿" + money((cash - selected.total).coerceAtLeast(0.0)),
                            color = QgMuted, fontSize = 12.sp
                        )
                        if (cashReceived.isNotBlank() && !cashTenderValid) {
                            Text("เงินสดที่รับต้องไม่น้อยกว่ายอดบิล", color = QgRed, fontSize = 12.sp)
                        }
                    }
                    Button(
                        onClick = onPay,
                        enabled = canClose && !busy && !shiftPending && shift?.open == true && canPaySelected && cashTenderValid,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = QgRed)
                    ) { Text("ยืนยันรับเงินและปิดบิล", fontWeight = FontWeight.Bold) }
                    if (shift?.open != true) {
                        Text("ต้องเปิดกะรับเงินด้านบนก่อนจึงจะปิดบิลได้",
                            fontSize = 12.sp, color = QgRed)
                    }
                }
            }
        }
        Spacer(Modifier.height(20.dp))
    }
}

internal fun posReportCsvCell(value: Any?): String {
    val raw = value?.toString().orEmpty()
    val startsFormula = raw.firstOrNull()?.let { ch ->
        ch == '=' || ch == '+' || ch == '-' || ch == '@' || ch == '\t' || ch == '\r'
    } == true
    val safe = if (startsFormula) "'" + raw else raw
    return "\"" + safe.replace("\"", "\"\"") + "\""
}

internal fun buildPosReportCsv(
    report: PosOwnerDashboard,
    itemSalesReport: PosItemSalesReport
): String {
    val rows = mutableListOf<List<Any?>>()
    rows.add(listOf("รายงาน POS", "ค่า"))
    rows.add(listOf("ทานที่ร้าน", report.dineIn))
    rows.add(listOf("รับกลับ", report.takeaway))
    rows.add(listOf("ยอดขายรวม", report.dineIn + report.takeaway))
    rows.add(listOf("จำนวนบิล", report.orders))
    rows.add(listOf("เฉลี่ยต่อบิล", report.averageTicket))
    rows.add(listOf("รับเงินสด", report.cashSales))
    rows.add(listOf("ส่วนลด", report.discounts))
    rows.add(listOf("คืนเงิน", report.refunds))
    rows.add(listOf("ยกเลิกบิล", report.voids))
    rows.add(listOf("เทียบช่วงก่อน (%)", report.changePercent ?: ""))
    rows.add(emptyList<Any?>())
    rows.add(listOf("ยอดขายรายชั่วโมง"))
    rows.add(listOf("ชั่วโมง", "จำนวนบิล", "ยอดขาย"))
    report.hourlySales.forEach { hourly ->
        rows.add(listOf(
            hourly.hour.toString().padStart(2, '0') + ":00",
            hourly.bills,
            hourly.sales
        ))
    }
    rows.add(emptyList<Any?>())
    rows.add(listOf("สินค้า", "จำนวน", "จำนวนบิล", "ยอดขาย (บาท)"))
    itemSalesReport.items.forEach { item ->
        rows.add(listOf(item.name, item.quantity, item.bills, item.sales))
    }
    return "\uFEFF" + rows.joinToString("\r\n") { row ->
        row.joinToString(",") { posReportCsvCell(it) }
    }
}

private fun posMerchantCreditMoney(minor: Long): String {
    val format = java.text.NumberFormat.getNumberInstance(Locale.forLanguageTag("th-TH")).apply {
        minimumFractionDigits = 2
        maximumFractionDigits = 2
    }
    return "฿" + format.format(java.math.BigDecimal.valueOf(minor, 2))
}

@Composable
private fun PosMerchantCreditView(
    summary: PosMerchantCreditSummary?,
    loading: Boolean,
    error: String?,
    onReload: () -> Unit
) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        QgSectionTitle("เครดิตร้านค้า", "เครดิตค่าบริการ QueueGo จากบัญชีจริง")
        Text(
            "ยอดนี้เป็นเครดิตค่าบริการร้านค้า ไม่ใช่คะแนนสมาชิกหรือวิธีรับเงินใน POS",
            color = QgMuted, fontSize = 12.sp
        )
        when {
            loading -> Text("กำลังอ่านยอดเครดิตจากระบบ…", color = QgMuted)
            error != null -> Text(error, color = QgRed)
            summary != null -> QgCard(Modifier.fillMaxWidth()) {
                // QgCard uses a Box, so balance details must be arranged explicitly.
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    if (summary.enabled) "ระบบเครดิตร้านค้าเปิดใช้งาน"
                    else "ระบบเครดิตร้านค้ายังไม่เปิดใช้งาน",
                    color = if (summary.enabled) Color(0xFF14804A) else QgRed,
                    fontSize = 12.sp, fontWeight = FontWeight.Bold
                )
                Text("เครดิตที่ใช้ได้", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                Text(
                    posMerchantCreditMoney(summary.availableMinor),
                    color = QgRed, fontWeight = FontWeight.ExtraBold, fontSize = 28.sp
                )
                Spacer(Modifier.height(5.dp))
                Text("เครดิตเงินสด  " + posMerchantCreditMoney(summary.cashMinor), fontSize = 13.sp)
                Text("เครดิตส่งเสริมการขาย  " + posMerchantCreditMoney(summary.promoMinor), fontSize = 13.sp)
                Text("ยอดกันไว้  " + posMerchantCreditMoney(summary.heldMinor), fontSize = 13.sp)
                }
            }
            else -> Text("ยังไม่มีข้อมูลเครดิตจากระบบ", color = QgMuted)
        }
        OutlinedButton(onClick = onReload, enabled = !loading, modifier = Modifier.heightIn(min = 48.dp)) {
            Text("โหลดเครดิตจากระบบอีกครั้ง")
        }
    }
}

@Composable
private fun PosTaxSettingsView(
    settings: PosTaxSettings,
    rateText: String,
    busy: Boolean,
    ready: Boolean,
    loadError: String?,
    onRetryLoad: () -> Unit,
    onEnabled: (Boolean) -> Unit,
    onRate: (String) -> Unit,
    onPricesIncludeTax: (Boolean) -> Unit,
    onRegistration: (String) -> Unit,
    onBranch: (String) -> Unit,
    onAddress: (String) -> Unit,
    onSave: () -> Unit
) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp)) {
        QgSectionTitle("ภาษี POS", "ตั้งค่าร้าน · ใช้กับบิล POS ใหม่เท่านั้น")
        Spacer(Modifier.height(8.dp))
        if (loadError != null) {
            QgCard(Modifier.fillMaxWidth()) {
                Column {
                Text(loadError, color = QgRed, fontSize = 13.sp)
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = onRetryLoad, enabled = !busy) {
                    Text("ตรวจสอบระบบภาษีอีกครั้ง")
                }
                }
            }
            Spacer(Modifier.height(8.dp))
        }
        QgCard(Modifier.fillMaxWidth()) {
            Column {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(checked = settings.enabled, onCheckedChange = onEnabled, enabled = !busy && ready)
                Column(Modifier.weight(1f)) {
                    Text("เปิดใช้ภาษี", fontWeight = FontWeight.Bold)
                    Text("ค่าเริ่มต้นปิดไว้ ไม่เปลี่ยนบิลเก่า", color = QgMuted, fontSize = 12.sp)
                }
            }
            OutlinedTextField(
                value = rateText, onValueChange = onRate, enabled = !busy && ready,
                label = { Text("อัตราภาษี (%)") }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(Modifier.height(6.dp))
            Text("รูปแบบราคาหน้าร้าน", fontWeight = FontWeight.SemiBold)
            Row(verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = settings.pricesIncludeTax, onClick = { onPricesIncludeTax(true) }, enabled = !busy && ready)
                Column(Modifier.weight(1f)) {
                    Text("ราคารวมภาษีแล้ว")
                    Text("ยอดที่ลูกค้าเห็นคงเดิม และแยกยอดภาษีในบิล", color = QgMuted, fontSize = 11.sp)
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = !settings.pricesIncludeTax, onClick = { onPricesIncludeTax(false) }, enabled = !busy && ready)
                Column(Modifier.weight(1f)) {
                    Text("ราคายังไม่รวมภาษี")
                    Text("ระบบบวกภาษีเพิ่มจากยอดหลังหักส่วนลด", color = QgMuted, fontSize = 11.sp)
                }
            }
            }
        }
        Spacer(Modifier.height(10.dp))
        QgCard(Modifier.fillMaxWidth()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("ข้อมูลใบกำกับภาษี", fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(
                value = settings.registrationNumber.orEmpty(), onValueChange = onRegistration,
                enabled = !busy && ready, label = { Text("เลขประจำตัวผู้เสียภาษี") },
                singleLine = true, modifier = Modifier.fillMaxWidth()
            )
            OutlinedTextField(
                value = settings.branchCode.orEmpty(), onValueChange = onBranch,
                enabled = !busy && ready, label = { Text("รหัสสาขา เช่น 00000") },
                singleLine = true, modifier = Modifier.fillMaxWidth()
            )
            OutlinedTextField(
                value = settings.invoiceAddress.orEmpty(), onValueChange = onAddress,
                enabled = !busy && ready, label = { Text("ที่อยู่สำหรับใบกำกับภาษี") },
                modifier = Modifier.fillMaxWidth(), minLines = 2
            )
            }
        }
        Spacer(Modifier.height(10.dp))
        Button(onClick = onSave, enabled = !busy && ready, modifier = Modifier.fillMaxWidth()) {
            Text(if (busy) "กำลังบันทึก…" else "บันทึกการตั้งค่าภาษี")
        }
        Text(
            "รายละเอียดภาษีในใบเสร็จและรายงานต้องอ่านจากข้อมูลที่บันทึกไว้ในบิล ณ เวลาขาย",
            color = QgMuted, fontSize = 11.sp, modifier = Modifier.padding(top = 8.dp)
        )
    }
}

@Composable
private fun PosReportsView(
    snapshot: PosSnapshot,
    days: Int,
    report: PosOwnerDashboard?,
    itemSalesReport: PosItemSalesReport?,
    busy: Boolean,
    onDays: (Int) -> Unit,
    onRefund: (PosBill) -> Unit,
    onExportCsv: (String) -> Unit
) {
    val paid = snapshot.bills.filter { it.paymentStatus == "PAID" }
    var showHourlyDetail by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp)) {
        QgSectionTitle("รายได้ทั้งหมด")
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            listOf(1 to "วันนี้", 7 to "7 วัน", 30 to "30 วัน").forEach { (value, label) ->
                PosChoiceButton(label, days == value) { onDays(value) }
            }
        }
        Spacer(Modifier.height(9.dp))
        if (report != null) {
            val changeLabel = report.changePercent?.let {
                (if (it > 0) "+" else "") + it.toString() + "%"
            } ?: "ไม่มีข้อมูลช่วงก่อน"
            // These KPIs are computed from actual POS owner dashboard data.
            // Profit is deliberately omitted: this endpoint provides no verified cost basis.
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Surface(
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                    color = Color.White,
                    border = BorderStroke(1.dp, Color(0xFFE8EBEF))
                ) {
                    Column(Modifier.padding(12.dp)) {
                        Text("ยอดขายรวม", color = QgMuted, fontSize = 12.sp)
                        Text("฿" + money(report.dineIn + report.takeaway),
                            fontWeight = FontWeight.Black, color = QgRed, fontSize = 20.sp)
                    }
                }
                Surface(
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                    color = Color.White,
                    border = BorderStroke(1.dp, Color(0xFFE8EBEF))
                ) {
                    Column(Modifier.padding(12.dp)) {
                        Text("จำนวนบิล", color = QgMuted, fontSize = 12.sp)
                        Text(report.orders.toString(),
                            fontWeight = FontWeight.Black, color = QgInk, fontSize = 20.sp)
                    }
                }
            }
            Spacer(Modifier.height(9.dp))
            QgCard(Modifier.fillMaxWidth()) {
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    PosReportLine("ทานที่ร้าน", report.dineIn)
                    PosReportLine("รับกลับ", report.takeaway)
                    HorizontalDivider()
                    PosReportLine("ยอดขายรวม", report.dineIn + report.takeaway, true)
                    Text("จำนวนบิล " + report.orders, color = QgMuted, fontSize = 11.sp)
                    PosReportLine("เฉลี่ยต่อบิล", report.averageTicket)
                    PosReportLine("รับเงินสด", report.cashSales)
                    PosReportLine("ส่วนลด", report.discounts)
                    PosReportLine("คืนเงิน", report.refunds)
                    Text("ยกเลิกบิล " + report.voids, color = QgMuted, fontSize = 11.sp)
                    Text("เทียบช่วงก่อน: " + changeLabel, color = QgMuted, fontSize = 11.sp)
                }
            }

            Spacer(Modifier.height(14.dp))
            QgSectionTitle("ยอดขายรายชั่วโมง")
            Spacer(Modifier.height(7.dp))
            if (report.hourlySales.isEmpty()) {
                Text("ยังไม่มีรายการขายรายชั่วโมงในช่วงนี้", color = QgMuted, fontSize = 12.sp)
            } else {
                // Scrollable real-data chart: never insert sample figures from mockups.
                val maxHourly = report.hourlySales.maxOf { it.sales.coerceAtLeast(0.0) }
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    color = Color.White,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, Color(0xFFE8EBEF))
                ) {
                    Row(
                        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())
                            .padding(horizontal = 12.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.Bottom
                    ) {
                        report.hourlySales.sortedBy { it.hour }.forEach { hourly ->
                            val height = if (maxHourly > 0.0)
                                (96.0 * hourly.sales.coerceAtLeast(0.0) / maxHourly).coerceAtLeast(3.0).dp
                                else 3.dp
                            Column(
                                Modifier.width(42.dp).height(144.dp).semantics {
                                    contentDescription = "${hourly.hour.toString().padStart(2, '0')}:00 " +
                                        "ยอดขาย ฿${money(hourly.sales)} จำนวน ${hourly.bills} บิล"
                                },
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Spacer(Modifier.weight(1f))
                                Box(
                                    Modifier.width(26.dp).height(height)
                                        .clip(RoundedCornerShape(topStart = 5.dp, topEnd = 5.dp))
                                        .background(QgRed)
                                )
                                Spacer(Modifier.height(7.dp))
                                Text(hourly.hour.toString().padStart(2, '0') + ":00",
                                    fontSize = 10.sp, color = QgMuted)
                            }
                        }
                    }
                }
                TextButton(onClick = { showHourlyDetail = !showHourlyDetail }) {
                    Text(if (showHourlyDetail) "ซ่อนรายละเอียดรายชั่วโมง" else "ดูรายละเอียดรายชั่วโมง")
                }
                if (showHourlyDetail) report.hourlySales.forEach { hourly ->
                    QgCard(Modifier.fillMaxWidth().padding(bottom = 6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(hourly.hour.toString().padStart(2, '0') + ":00",
                                modifier = Modifier.weight(0.7f), fontWeight = FontWeight.Bold)
                            Text(hourly.bills.toString() + " บิล",
                                modifier = Modifier.weight(0.7f), color = QgMuted, fontSize = 12.sp)
                            Text("฿" + money(hourly.sales),
                                modifier = Modifier.weight(1f), fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(14.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Column(Modifier.weight(1f)) {
                QgSectionTitle("สินค้าขายดี", "ยอดขายรายสินค้า POS · ตามช่วงเวลาที่เลือก")
            }
            if (report != null && itemSalesReport != null && itemSalesReport.items.isNotEmpty()) {
                OutlinedButton(
                    onClick = { onExportCsv(buildPosReportCsv(report, itemSalesReport)) },
                    enabled = !busy,
                    contentPadding = PaddingValues(horizontal = 8.dp)
                ) { Text("ส่งออก CSV", fontSize = 11.sp) }
            }
        }
        if (itemSalesReport == null) {
            Text("กำลังโหลดสรุปยอดขายรายสินค้า", color = QgMuted, fontSize = 12.sp)
        } else if (itemSalesReport.items.isEmpty()) {
            QgCard(Modifier.fillMaxWidth()) {
                Text("ยังไม่มีรายการสินค้าที่ชำระแล้วในช่วงนี้", color = QgMuted)
            }
        } else {
            itemSalesReport.items.forEach { item ->
                QgCard(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
                    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        Text(item.name, fontWeight = FontWeight.Bold)
                        Row(Modifier.fillMaxWidth()) {
                            Text("ขาย " + item.quantity.toString() + " · " +
                                item.bills + " บิล", modifier = Modifier.weight(1f),
                                color = QgMuted, fontSize = 12.sp)
                            Text("฿" + money(item.sales), color = QgRed,
                                fontWeight = FontWeight.ExtraBold)
                        }
                    }
                }
            }
            Text("แสดง " + itemSalesReport.items.size + " จาก " +
                itemSalesReport.itemCount + " รายการ",
                color = QgMuted, fontSize = 11.sp)
        }

        Spacer(Modifier.height(14.dp))
        QgSectionTitle("บิลที่ชำระแล้ว")
        Spacer(Modifier.height(7.dp))
        if (paid.isEmpty()) {
            QgCard(Modifier.fillMaxWidth()) { Text("ยังไม่มีบิล", color = QgMuted) }
        } else paid.forEach { bill ->
            QgCard(Modifier.fillMaxWidth().padding(bottom = 7.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(bill.number, fontWeight = FontWeight.ExtraBold)
                        Text(
                            (bill.paymentMethod ?: "-") +
                                (bill.staffId?.let { " · " + (snapshot.staff.firstOrNull { s -> s.userId == it }?.displayName ?: "ร้าน") } ?: ""),
                            color = QgMuted,
                            fontSize = 10.sp
                        )
                    }
                    Text("฿" + money(bill.total), fontWeight = FontWeight.Black)
                    Spacer(Modifier.width(6.dp))
                    OutlinedButton(onClick = { onRefund(bill) }, enabled = !busy) {
                        Text("คืนเงินจริง", fontSize = 10.sp)
                    }
                }
            }
        }
        Spacer(Modifier.height(28.dp))
    }
}

@Composable
private fun PosHistoryView(
    snapshot: PosSnapshot,
    date: String,
    type: String,
    typeMenu: Boolean,
    rows: List<PosHistoryRow>,
    onDate: (String) -> Unit,
    onTypeMenu: (Boolean) -> Unit,
    onType: (String) -> Unit
) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp)) {
        QgSectionTitle("ประวัติออเดอร์")
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(
            date,
            onDate,
            label = { Text("วันที่ YYYY-MM-DD") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(7.dp))
        Box {
            OutlinedButton(onClick = { onTypeMenu(true) }, modifier = Modifier.fillMaxWidth()) {
                Text(
                    when (type) {
                        "DINE_IN" -> "ทานที่ร้าน"
                        "TAKEAWAY" -> "รับกลับ"
                        else -> "ทั้งหมด"
                    }
                )
            }
            DropdownMenu(typeMenu, { onTypeMenu(false) }) {
                listOf(
                    "ALL" to "ทั้งหมด",
                    "DINE_IN" to "ทานที่ร้าน",
                    "TAKEAWAY" to "รับกลับ",
                ).forEach { (key, label) ->
                    DropdownMenuItem(text = { Text(label) }, onClick = { onType(key) })
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        if (rows.isEmpty()) {
            QgCard(Modifier.fillMaxWidth()) { Text("ไม่พบออเดอร์ในวันที่เลือก", color = QgMuted) }
        } else rows.forEach { row ->
            QgCard(Modifier.fillMaxWidth().padding(bottom = 7.dp)) {
                Row {
                    Column(Modifier.weight(1f)) {
                        Text(row.number, fontWeight = FontWeight.ExtraBold)
                        val staff = row.staffId?.let { id ->
                            snapshot.staff.firstOrNull { it.userId == id }?.displayName
                        } ?: "ร้าน"
                        Text(
                            historyTypeLabel(row) + " · " + row.status + " · " + staff,
                            color = QgMuted,
                            fontSize = 10.sp
                        )
                    }
                    Text("฿" + money(row.total), fontWeight = FontWeight.Black)
                }
            }
        }
        Spacer(Modifier.height(28.dp))
    }
}

@Composable
private fun PosStaffView(
    snapshot: PosSnapshot,
    inviteRole: String,
    inviteRoleMenu: Boolean,
    inviteSecret: String,
    busy: Boolean,
    onInviteMenu: (Boolean) -> Unit,
    onInviteRole: (String) -> Unit,
    onCreateInvite: () -> Unit,
    onCycleRole: (PosStaff) -> Unit,
    onToggle: (PosStaff) -> Unit
) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp)) {
        QgSectionTitle("บัญชีพนักงาน", "พนักงานสมัครด้วยอีเมลของตนเอง แล้วใช้รหัสเชิญที่ร้านออกให้")
        Spacer(Modifier.height(10.dp))
        Box {
            OutlinedButton(onClick = { onInviteMenu(true) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                Text(posRoles.firstOrNull { it.first == inviteRole }?.second ?: inviteRole)
            }
            DropdownMenu(inviteRoleMenu, { onInviteMenu(false) }) {
                posRoles.filter { it.first != "KITCHEN" || snapshot.shopCategory in setOf("food", "cafe") }.forEach { (key, label) ->
                    DropdownMenuItem(text = { Text(label) }, onClick = { onInviteRole(key) })
                }
            }
        }
        Spacer(Modifier.height(7.dp))
        Button(
            onClick = onCreateInvite,
            enabled = !busy,
            modifier = Modifier.fillMaxWidth()
        ) { Text("สร้างรหัสเชิญ (ใช้ครั้งเดียว ภายใน 24 ชม.)") }

        if (inviteSecret.isNotBlank()) {
            Spacer(Modifier.height(8.dp))
            QgCard(Modifier.fillMaxWidth()) {
                Column {
                    Text("รหัสเชิญ", fontWeight = FontWeight.Black)
                    SelectionContainer {
                        Text(inviteSecret, color = QgRed, fontSize = 11.sp)
                    }
                    Text("คัดลอกส่งให้พนักงานและเก็บไว้ตอนนี้เท่านั้น", color = QgMuted, fontSize = 10.sp)
                }
            }
        }

        Spacer(Modifier.height(14.dp))
        snapshot.staff.forEach { staff ->
            QgCard(Modifier.fillMaxWidth().padding(bottom = 7.dp)) {
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(staff.displayName, fontWeight = FontWeight.ExtraBold)
                            Text(
                                posRoles.firstOrNull { it.first == staff.role }?.second ?: staff.role,
                                color = QgMuted,
                                fontSize = 11.sp
                            )
                        }
                        QgStatusPill(if (staff.active) "เปิดสิทธิ์" else "ปิดสิทธิ์", staff.active)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        OutlinedButton(onClick = { onCycleRole(staff) }, enabled = !busy) {
                            Text("เปลี่ยนหน้าที่", fontSize = 10.sp)
                        }
                        OutlinedButton(onClick = { onToggle(staff) }, enabled = !busy) {
                            Text(if (staff.active) "ปิดสิทธิ์" else "เปิดสิทธิ์", fontSize = 10.sp)
                        }
                    }
                }
            }
        }
        if (snapshot.staff.isEmpty()) {
            QgCard(Modifier.fillMaxWidth()) { Text("ยังไม่มีพนักงาน", color = QgMuted) }
        }
        Spacer(Modifier.height(28.dp))
    }
}

@Composable
private fun PosDeliveryView(
    snapshot: PosSnapshot,
    shop: MerchantShop?,
    loading: Boolean,
    busy: Boolean,
    onEnable: () -> Unit
) {
    val menuReady = snapshot.products.any { product ->
        product.deliveryAvailable &&
            (product.deliveryPrice ?: product.price).let { it.isFinite() && it >= 0.0 }
    }
    val checks = listOf(
        "ข้อมูลร้าน" to !shop?.name.isNullOrBlank(),
        "ที่อยู่และพิกัด" to (
            !shop?.address.isNullOrBlank() &&
                shop?.latitude?.isFinite() == true &&
                shop.longitude?.isFinite() == true
            ),
        "เมนูและราคา" to menuReady,
        "เวลาเปิดร้าน" to (!shop?.openTime.isNullOrBlank() && !shop?.closeTime.isNullOrBlank()),
        "อนุมัติร้าน" to (shop?.status == "active")
    )
    val ready = checks.all { it.second }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        QgSectionTitle(
            "QueueGo Delivery",
            "ใช้หน้าร้าน POS ต่อได้เสมอ · ตรวจความพร้อมก่อนเปิดรับ Delivery"
        )
        if (loading && shop == null) {
            QgCard(Modifier.fillMaxWidth()) { Text("กำลังตรวจข้อมูลร้าน…", color = QgMuted) }
        }
        checks.forEach { (label, complete) ->
            QgCard(Modifier.fillMaxWidth()) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (complete) "✓" else "○",
                        color = if (complete) QgRed else QgMuted,
                        fontWeight = FontWeight.Black,
                        fontSize = 18.sp
                    )
                    Spacer(Modifier.width(9.dp))
                    Text(label, modifier = Modifier.weight(1f), fontWeight = FontWeight.Bold)
                    Text(
                        if (complete) "พร้อมแล้ว" else "ยังไม่พร้อม",
                        color = if (complete) QgRed else QgMuted,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
        }
        QgCard(Modifier.fillMaxWidth()) {
            Column {
                Text("สถานะรับ Delivery", color = QgMuted, fontSize = 10.sp)
                Text(
                    if (shop?.deliveryEnabled == true) "เปิด" else "ปิด",
                    color = if (shop?.deliveryEnabled == true) QgRed else QgMuted,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Black
                )
            }
        }
        if (shop?.deliveryEnabled != true) {
            Button(
                onClick = onEnable,
                enabled = ready && !busy && !loading,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(if (busy) "กำลังเปิด Delivery…" else "เปิด Delivery เมื่อพร้อม", fontWeight = FontWeight.Bold)
            }
        } else {
            Text(
                "ข้อมูลพร้อมสำหรับ Delivery · จัดการเปิด/ปิดรับงานจากหน้าหลักร้าน",
                color = QgMuted,
                fontSize = 11.sp
            )
        }
    }
}

@Composable
private fun PosChoiceButton(
    label: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: String? = null,
    onClick: () -> Unit
) {
    // Menu categories and table chips are real actions, even on small phones.
    // Match the minimum POS touch target and keep labels readable at larger font scales.
    val target = modifier.heightIn(min = 48.dp)
    if (selected) {
        Button(onClick = onClick, enabled = enabled, modifier = target) { PosChoiceContent(label, icon) }
    } else {
        OutlinedButton(onClick = onClick, enabled = enabled, modifier = target) { PosChoiceContent(label, icon) }
    }
}

@Composable
private fun PosChoiceContent(label: String, icon: String?) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (icon != null) QgIcon(icon, Modifier.size(18.dp), androidx.compose.material3.LocalContentColor.current)
        Text(label, fontSize = 12.sp, maxLines = 2)
    }
}

@Composable
private fun PosTableChoiceButton(
    label: String,
    status: String,
    selected: Boolean,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    billNumber: String? = null,
    noTable: Boolean = false,
    onClick: () -> Unit
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier,
        shape = RoundedCornerShape(18.dp),
        border = BorderStroke(
            if (selected) 2.dp else 1.dp,
            if (selected) QgRed else Color(0xFFE5E7EB)
        ),
        colors = ButtonDefaults.buttonColors(
            containerColor = if (selected) Color(0xFFFFF1F3) else Color.White,
            contentColor = QgInk,
            disabledContainerColor = Color(0xFFF3F4F6),
            disabledContentColor = Color(0xFF9CA3AF)
        ),
        contentPadding = PaddingValues(12.dp)
    ) {
        Column(
            Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                Text(
                    label,
                    modifier = Modifier.weight(1f),
                    color = if (noTable && enabled) Color(0xFF1687E8) else Color.Unspecified,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 2,
                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis
                )
                Surface(
                    color = if (billNumber == null) Color(0xFFEAF7F0) else Color(0xFFFFE9ED),
                    shape = RoundedCornerShape(100.dp)
                ) {
                    Text(
                        status,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                        color = if (billNumber == null) Color(0xFF18835B) else QgRed,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1
                    )
                }
            }
            Text(
                if (billNumber == null) "แตะเพื่อเลือกโต๊ะ" else "บิล " + billNumber,
                color = QgMuted,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun PosReportLine(label: String, value: Double, strong: Boolean = false) {
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Text(label, Modifier.weight(1f), fontWeight = if (strong) FontWeight.Black else FontWeight.Normal)
        Text("฿" + money(value), fontWeight = if (strong) FontWeight.Black else FontWeight.Bold)
    }
}

@Composable
private fun PosReadinessLine(label: String, ready: Boolean) {
    Row(Modifier.fillMaxWidth().padding(vertical = 5.dp)) {
        Text(if (ready) "✓" else "○", color = if (ready) QgGreen else QgRed, fontWeight = FontWeight.Black)
        Spacer(Modifier.width(7.dp))
        Text(label, Modifier.weight(1f), fontWeight = FontWeight.Bold)
        Text(if (ready) "พร้อมแล้ว" else "ตั้งค่า", color = if (ready) QgGreen else QgRed, fontSize = 10.sp)
    }
}

private fun historyTypeLabel(row: PosHistoryRow): String = when {
    row.type == "DINE_IN" -> "ทานที่ร้าน"
    row.type == "TAKEAWAY" -> "รับกลับ"
    else -> row.type
}

private fun tableQrFileName(shopName: String, tableLabel: String): String {
    val raw = "QueueGo-" + shopName + "-" + tableLabel + "-QR"
    val safe = raw.map { ch ->
        if (ch.isLetterOrDigit() || ch == '-' || ch == '_') ch else '-'
    }.joinToString("").trim('-').take(90)
    return (safe.ifBlank { "QueueGo-Table-QR" }) + ".png"
}

private fun printTableQr(context: Context, title: String, bitmap: Bitmap) {
    val printManager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager
        ?: error("อุปกรณ์นี้ไม่มีบริการพิมพ์")
    val safeJobName = title.map { ch ->
        if (ch.isLetterOrDigit() || ch == '-' || ch == '_') ch else '-'
    }.joinToString("").trim('-').take(60).ifBlank { "QueueGo-Table-QR" }
    val defaultAttributes = PrintAttributes.Builder()
        .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
        .setResolution(PrintAttributes.Resolution("queuego-qr-300dpi", "QueueGo QR", 300, 300))
        .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
        .build()
    var currentAttributes = defaultAttributes
    printManager.print(
        safeJobName,
        object : PrintDocumentAdapter() {
            override fun onLayout(
                oldAttributes: PrintAttributes?,
                newAttributes: PrintAttributes,
                cancellationSignal: CancellationSignal,
                callback: LayoutResultCallback,
                extras: Bundle?
            ) {
                if (cancellationSignal.isCanceled) {
                    callback.onLayoutCancelled()
                    return
                }
                currentAttributes = newAttributes
                val info = PrintDocumentInfo.Builder("$safeJobName.pdf")
                    .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                    .setPageCount(1)
                    .build()
                callback.onLayoutFinished(info, true)
            }

            override fun onWrite(
                pages: Array<out PageRange>,
                destination: ParcelFileDescriptor,
                cancellationSignal: CancellationSignal,
                callback: WriteResultCallback
            ) {
                if (cancellationSignal.isCanceled) {
                    callback.onWriteCancelled()
                    return
                }
                val document = PrintedPdfDocument(context, currentAttributes)
                try {
                    val page = document.startPage(1)
                    val pageWidth = page.info.pageWidth.toFloat()
                    val pageHeight = page.info.pageHeight.toFloat()
                    val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        textSize = 20f
                        textAlign = Paint.Align.CENTER
                    }
                    page.canvas.drawText(title.take(56), pageWidth / 2f, pageHeight * 0.22f, titlePaint)
                    val size = minOf(pageWidth, pageHeight) * 0.52f
                    val left = (pageWidth - size) / 2f
                    val top = pageHeight * 0.29f
                    page.canvas.drawBitmap(
                        bitmap,
                        null,
                        RectF(left, top, left + size, top + size),
                        Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
                    )
                    document.finishPage(page)
                    ParcelFileDescriptor.AutoCloseOutputStream(destination).use { output ->
                        document.writeTo(output)
                    }
                    callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
                } catch (failure: Exception) {
                    callback.onWriteFailed(failure.message ?: "พิมพ์ QR Code ไม่สำเร็จ")
                } finally {
                    document.close()
                }
            }
        },
        defaultAttributes
    )
}

private fun tableQrLink(token: String): String =
    "https://chatchairins-source.github.io/QueuGo/table-order.html#scan/" + token

private fun createQrBitmap(value: String): Bitmap? = runCatching {
    val matrix = MultiFormatWriter().encode(value, BarcodeFormat.QR_CODE, 512, 512)
    Bitmap.createBitmap(512, 512, Bitmap.Config.ARGB_8888).also { bitmap ->
        for (y in 0 until 512) {
            for (x in 0 until 512) {
                bitmap.setPixel(
                    x,
                    y,
                    if (matrix[x, y]) android.graphics.Color.BLACK else android.graphics.Color.WHITE
                )
            }
        }
    }
}.getOrNull()

internal fun posBillReadyForPayment(bill: PosBill): Boolean =
    !bill.taxEnabledSnapshot || (
        posBillTaxSnapshotReady(bill) &&
        bill.taxRateSnapshot?.let { it.isFinite() && it in 0.0..100.0 } == true
    )

internal fun posTaxSettingsServiceError(failure: Throwable): String {
    val reason = failure.message.orEmpty().lowercase(java.util.Locale.ROOT)
    return when {
        reason.contains("permission denied") || reason.contains("forbidden") ||
            reason.contains("403") || reason.contains("401") ->
            "บัญชีนี้ไม่มีสิทธิ์จัดการภาษี กรุณาใช้บัญชีเจ้าของร้าน"
        reason.contains("pos_tax_settings") || reason.contains("pos_save_tax_settings") ->
            "เซิร์ฟเวอร์ยังไม่มีระบบภาษี POS ที่จำเป็น ต้องติดตั้งและทดสอบฐานข้อมูลก่อนเปิดใช้งาน"
        else -> "ตรวจสอบภาษีจากเซิร์ฟเวอร์ไม่ได้ กรุณาลองอีกครั้งหรือติดต่อผู้ดูแล"
    }
}

// Tax is displayed only from the immutable tax snapshot of the server-selected POS bill.
// Never recompute an authoritative amount from a product price or from a tax settings toggle.
internal fun posBillTaxSnapshotReady(bill: PosBill): Boolean {
    val base = bill.taxableBase ?: return false
    val tax = bill.taxAmount ?: return false
    if (!bill.taxEnabledSnapshot || !bill.total.isFinite() || bill.total < 0.0 ||
        !base.isFinite() || base < 0.0 || !tax.isFinite() || tax < 0.0) return false
    // A valid server snapshot reconciles to the same charged bill total.
    // Allow one satang of rounding tolerance but never silently display inconsistent VAT.
    return kotlin.math.abs((base + tax) - bill.total) <= 0.011
}

@Composable
private fun PosBillTaxSummary(bill: PosBill) {
    if (!bill.taxEnabledSnapshot) return
    if (!posBillTaxSnapshotReady(bill)) {
        Text(
            "ยังไม่มีรายละเอียดภาษีจากเซิร์ฟเวอร์สำหรับบิลนี้ กรุณาตรวจสอบก่อนออกใบกำกับภาษี",
            color = QgRed, fontSize = 12.sp
        )
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("ฐานภาษีตามบิล", modifier = Modifier.weight(1f), color = QgMuted, fontSize = 12.sp)
            Text("฿" + money(bill.taxableBase!!), fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            val rate = bill.taxRateSnapshot?.takeIf { it.isFinite() && it in 0.0..100.0 }
            Text(
                "ภาษี" + (rate?.let { " (" + money(it) + "%)" } ?: ""),
                modifier = Modifier.weight(1f), color = QgMuted, fontSize = 12.sp
            )
            Text("฿" + money(bill.taxAmount!!), fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
        }
    }
}

internal fun posConfirmedCashChange(bill: PosBill): Double? {
    if (bill.paymentStatus != "PAID" || bill.billStatus != "CLOSED" ||
        bill.paymentMethod != "cash") return null
    val amount = bill.cashChange ?: bill.cashTendered?.let { it - bill.total } ?: return null
    // Guard malformed server values; never display an invented or negative change.
    return amount.takeIf { it.isFinite() && it >= -0.005 }?.coerceAtLeast(0.0)
}

private fun money(value: Double): String =
    String.format(Locale.US, "%,.2f", value.coerceAtLeast(0.0))

private fun posNetworkValidated(context: Context): Boolean = try {
    val manager = context.getSystemService(ConnectivityManager::class.java) ?: return false
    val network = manager.activeNetwork ?: return false
    val capabilities = manager.getNetworkCapabilities(network) ?: return false
    capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
} catch (_: Exception) { false }

