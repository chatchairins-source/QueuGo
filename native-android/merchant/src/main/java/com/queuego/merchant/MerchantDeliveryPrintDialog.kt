package com.queuego.merchant

import android.content.Context
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import java.io.FileOutputStream
import java.text.NumberFormat
import java.util.Locale
import kotlinx.coroutines.launch
import org.json.JSONObject

/** Uses only the saved and validated order snapshot for both print destinations. */
internal fun merchantDeliveryTicketText(payload: String): String {
    val root = JSONObject(payload)
    val order = root.getJSONObject("order")
    val options = root.getJSONObject("options")
    val items = root.getJSONArray("items")
    val money = NumberFormat.getNumberInstance(Locale("th", "TH")).apply {
        minimumFractionDigits = 2
        maximumFractionDigits = 2
    }
    val lines = mutableListOf(
        "QueueGo · ใบออเดอร์ Delivery",
        options.getString("shopName"),
        "เลขออเดอร์ " + order.getString("order_number"),
        "วันที่ " + order.optString("created_at").takeUnless { it == "null" }.orEmpty(),
        "ลูกค้า " + options.getString("customerName"),
        "--------------------------------"
    )
    for (i in 0 until items.length()) {
        val item = items.getJSONObject(i)
        lines += item.getInt("quantity").toString() + " × " + item.getString("item_name")
        item.optString("description").takeIf { it.isNotBlank() && it != "null" }?.let { lines += "  " + it }
        lines += "  " + money.format(item.getDouble("total_price")) + " บาท"
    }
    lines += "--------------------------------"
    lines += "ค่าสินค้า " + money.format(order.getDouble("subtotal")) + " บาท"
    order.optString("note").takeIf { it.isNotBlank() && it != "null" }?.let { lines += "หมายเหตุ: " + it }
    lines += "ข้อมูลจากออเดอร์ที่บันทึกในระบบ"
    return lines.joinToString("\n")
}

/** PDF spooler uses Android Canvas, never an embedded browser. */
private class DeliveryTicketAdapter(private val label: String, receipt: String, widthMm: Int) :
    PrintDocumentAdapter() {
    private val pageWidth = if (widthMm == 58) 164 else 227
    private val pageHeight = 842
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = android.graphics.Color.BLACK
        textSize = if (widthMm == 58) 9f else 11f
    }
    private val lineHeight = paint.textSize + 5f
    private val lines = receipt.lines().flatMap { line ->
        if (line.isEmpty()) listOf("") else buildList {
            var rest = line
            while (rest.isNotEmpty()) {
                val count = paint.breakText(rest, true, pageWidth - 20f, null).coerceAtLeast(1)
                add(rest.take(count))
                rest = rest.drop(count)
            }
        }
    }
    private val perPage = ((pageHeight - 20f) / lineHeight).toInt()
    private val pageCount = (lines.size + perPage - 1) / perPage

    override fun onLayout(oldAttributes: PrintAttributes?, newAttributes: PrintAttributes,
                          cancellationSignal: CancellationSignal, callback: LayoutResultCallback, extras: Bundle?) {
        if (cancellationSignal.isCanceled) { callback.onLayoutCancelled(); return }
        callback.onLayoutFinished(PrintDocumentInfo.Builder(label + ".pdf")
            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).setPageCount(pageCount).build(), true)
    }
    override fun onWrite(pages: Array<out PageRange>, destination: ParcelFileDescriptor,
                         cancellationSignal: CancellationSignal, callback: WriteResultCallback) {
        val pdf = PdfDocument()
        try {
            val written = mutableListOf<PageRange>()
            for (index in 0 until pageCount) {
                if (cancellationSignal.isCanceled) { callback.onWriteCancelled(); return }
                if (pages.none { index in it.start..it.end }) continue
                val page = pdf.startPage(PdfDocument.PageInfo.Builder(pageWidth, pageHeight, index + 1).create())
                lines.drop(index * perPage).take(perPage).forEachIndexed { row, line ->
                    page.canvas.drawText(line, 10f, 10f + paint.textSize + row * lineHeight, paint)
                }
                pdf.finishPage(page)
                written += PageRange(index, index)
            }
            FileOutputStream(destination.fileDescriptor).use { pdf.writeTo(it) }
            callback.onWriteFinished(written.toTypedArray())
        } catch (e: Exception) {
            callback.onWriteFailed(e.message ?: "สร้าง PDF ไม่สำเร็จ")
        } finally {
            pdf.close()
        }
    }
}

@Composable
internal fun MerchantDeliveryPrintDialog(
    order: MerchantOrder, items: List<MerchantOrderItem>, shopId: String, shopName: String,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val printerSettings = remember { MerchantPrinterStore(context).load() }
    var width by remember { mutableStateOf(printerSettings.widthMm) }
    var printing by remember { mutableStateOf(false) }
    var error by remember(width, order, items) { mutableStateOf<String?>(null) }
    val receipt = remember(width, order, items, shopName) {
        runCatching { merchantDeliveryTicketText(merchantDeliveryPrintPayload(order, items, shopName, width)) }
    }
    Dialog(onDismissRequest = { if (!printing) onDismiss() }, properties = DialogProperties(
        usePlatformDefaultWidth = false, dismissOnBackPress = !printing, dismissOnClickOutside = false
    )) {
        Card(Modifier.fillMaxSize().padding(8.dp)) {
            Column(Modifier.fillMaxSize().padding(8.dp)) {
                Text("ใบออเดอร์ Delivery · " + order.number)
                Row(Modifier.fillMaxWidth()) {
                    for (size in listOf(58, 80)) TextButton(onClick = { width = size }, enabled = !printing) {
                        Text((if (width == size) "✓ " else "") + size + " มม.")
                    }
                    TextButton(onClick = onDismiss, enabled = !printing) { Text("ปิด") }
                }
                (error ?: receipt.exceptionOrNull()?.message)?.let { Text("เตรียมพิมพ์ไม่ได้: " + it) }
                receipt.getOrNull()?.let { Text(it, Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) }
                Button(modifier = Modifier.fillMaxWidth(), enabled = receipt.isSuccess && !printing, onClick = {
                    runCatching {
                        val manager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager
                            ?: throw IllegalStateException("อุปกรณ์นี้ไม่มีบริการพิมพ์")
                        val adapter = DeliveryTicketAdapter("QueueGo-" + order.number, receipt.getOrThrow(), width)
                        printing = true
                        manager.print("QueueGo " + order.number, object : PrintDocumentAdapter() {
                            override fun onStart() = adapter.onStart()
                            override fun onLayout(old: PrintAttributes?, new: PrintAttributes, signal: CancellationSignal,
                                                  callback: LayoutResultCallback, extras: Bundle?) =
                                adapter.onLayout(old, new, signal, callback, extras)
                            override fun onWrite(pages: Array<out PageRange>, destination: ParcelFileDescriptor,
                                                 signal: CancellationSignal, callback: WriteResultCallback) =
                                adapter.onWrite(pages, destination, signal, callback)
                            override fun onFinish() { adapter.onFinish(); printing = false }
                        }, PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize(
                            "QUEUEGO_" + width, width.toString() + " mm", if (width == 58) 2283 else 3150, 11693
                        )).setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                            .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME).build())
                    }.onFailure { printing = false; error = it.message ?: "เปิดบริการพิมพ์ไม่ได้" }
                }) { Text("พิมพ์ / บันทึก PDF") }
                if (printerSettings.bridgeUrl.isNotBlank()) Button(
                    modifier = Modifier.fillMaxWidth(), enabled = receipt.isSuccess && !printing && shopId.isNotBlank(),
                    onClick = {
                        printing = true
                        scope.launch {
                            runCatching { MerchantPrintBridge().print(printerSettings.copy(widthMm = width),
                                "kitchen", receipt.getOrThrow(), shopId, shopName) }
                                .onFailure { error = (it.message ?: "ส่งพิมพ์ไม่ได้") + " · ตรวจเครื่องก่อนพิมพ์ซ้ำ" }
                            printing = false
                        }
                    }
                ) { Text("ส่งไป Print Bridge ของร้าน") }
            }
        }
    }
}
