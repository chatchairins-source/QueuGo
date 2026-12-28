package com.queuego.merchant

import android.content.Context
import android.graphics.Paint
import android.graphics.Typeface
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.print.pdf.PrintedPdfDocument
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.FileOutputStream
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max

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
    val payload = remember(width, order, items, shopName) {
        runCatching { merchantDeliveryPrintPayload(order, items, shopName, width) }
    }
    val ticketLines = remember(payload) {
        payload.getOrNull()?.let(::merchantDeliveryTicketLines).orEmpty()
    }
    val ticketText = remember(ticketLines) { ticketLines.joinToString("\n") }

    Dialog(onDismissRequest = { if (!printing) onDismiss() }, properties = DialogProperties(
        usePlatformDefaultWidth = false, dismissOnBackPress = !printing, dismissOnClickOutside = false
    )) {
        Card(Modifier.fillMaxSize().padding(8.dp)) {
            Column(Modifier.fillMaxSize().padding(8.dp)) {
                Text("ใบออเดอร์ Delivery · " + order.number)
                Row(Modifier.fillMaxWidth()) {
                    for (size in listOf(58, 80)) TextButton(
                        onClick = { width = size }, enabled = !printing
                    ) { Text((if (width == size) "✓ " else "") + "$size มม.") }
                    TextButton(onClick = onDismiss, enabled = !printing) { Text("ปิด") }
                }
                (error ?: payload.exceptionOrNull()?.message)?.let { Text("เตรียมพิมพ์ไม่ได้: $it") }
                if (payload.isSuccess) {
                    Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) {
                        Text(ticketText, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
                    }
                }
                Button(modifier = Modifier.fillMaxWidth(), enabled = payload.isSuccess && !printing, onClick = {
                    runCatching {
                        val manager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager
                            ?: throw IllegalStateException("อุปกรณ์นี้ไม่มีบริการพิมพ์")
                        printing = true
                        val attributes = PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize(
                            "QUEUEGO_$width", "$width mm", if (width == 58) 2283 else 3150, 11693
                        )).setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                            .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME).build()
                        manager.print(
                            "QueueGo " + order.number,
                            MerchantDeliveryTicketPrintAdapter(context, ticketLines) { printing = false },
                            attributes
                        )
                    }.onFailure {
                        printing = false
                        error = it.message ?: "เปิดบริการพิมพ์ไม่ได้"
                    }
                }) { Text("พิมพ์ / บันทึก PDF") }
                if (printerSettings.bridgeUrl.isNotBlank()) Button(
                    modifier = Modifier.fillMaxWidth(), enabled = payload.isSuccess && !printing && shopId.isNotBlank(),
                    onClick = {
                        printing = true
                        scope.launch {
                            runCatching {
                                MerchantPrintBridge().print(
                                    printerSettings.copy(widthMm = width), "kitchen", ticketText, shopId, shopName
                                )
                            }.onFailure {
                                error = (it.message ?: "ส่งพิมพ์ไม่ได้") + " · ตรวจเครื่องก่อนพิมพ์ซ้ำ"
                            }
                            printing = false
                        }
                    }
                ) { Text("ส่งไป Print Bridge ของร้าน") }
            }
        }
    }
}

/** Render the saved order snapshot as plain text; never recompute prices or payment state. */
internal fun merchantDeliveryTicketLines(payload: String): List<String> {
    val root = JSONObject(payload)
    val order = root.getJSONObject("order")
    val options = root.optJSONObject("options") ?: JSONObject()
    val items = root.optJSONArray("items") ?: JSONArray()
    val lines = mutableListOf(
        options.optString("shopName", "ร้านค้า"),
        "ใบออเดอร์ DELIVERY",
        "เลขที่: " + order.optString("order_number"),
        "สถานะ: " + order.optString("status"),
        "ลูกค้า: " + options.optString("customerName", "ลูกค้า")
    )
    order.optString("created_at").takeIf { it.isNotBlank() && it != "null" }?.let { lines += "เวลา: $it" }
    lines += "--------------------------------"
    for (index in 0 until items.length()) {
        val item = items.optJSONObject(index) ?: continue
        val name = item.optString("item_name", "สินค้า")
        val quantity = item.optInt("quantity", 0)
        val total = item.optDouble("total_price", 0.0)
        lines += "$quantity x $name"
        item.optString("description").takeIf { it.isNotBlank() && it != "null" }?.let { lines += "  $it" }
        lines += "  รวม ฿" + String.format(Locale.US, "%.2f", total)
    }
    lines += "--------------------------------"
    lines += "ยอดสินค้า ฿" + String.format(Locale.US, "%.2f", order.optDouble("subtotal", 0.0))
    order.optString("note").takeIf { it.isNotBlank() && it != "null" }?.let {
        lines += "หมายเหตุ: $it"
    }
    lines += "ขอบคุณที่ใช้บริการ QueueGo"
    return lines
}

private class MerchantDeliveryTicketPrintAdapter(
    private val context: Context,
    private val sourceLines: List<String>,
    private val onFinished: () -> Unit
) : PrintDocumentAdapter() {
    private var attributes: PrintAttributes? = null
    private var pages: List<List<String>> = emptyList()

    override fun onLayout(
        oldAttributes: PrintAttributes?,
        newAttributes: PrintAttributes,
        cancellationSignal: CancellationSignal,
        callback: LayoutResultCallback,
        extras: android.os.Bundle?
    ) {
        if (cancellationSignal.isCanceled) {
            callback.onLayoutCancelled()
            return
        }
        attributes = newAttributes
        val media = newAttributes.mediaSize
        val widthPoints = (media?.widthMils ?: 3150) / 1000f * 72f
        val heightPoints = (media?.heightMils ?: 11693) / 1000f * 72f
        val paint = ticketPaint()
        val usableWidth = max(1f, widthPoints - 24f)
        val wrapped = sourceLines.flatMap { wrapTicketLine(it, paint, usableWidth) }
        val capacity = max(1, ((heightPoints - 36f) / TICKET_LINE_HEIGHT).toInt())
        pages = wrapped.chunked(capacity).ifEmpty { listOf(listOf("")) }
        callback.onLayoutFinished(
            PrintDocumentInfo.Builder("QueueGo-Delivery-Ticket.pdf")
                .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                .setPageCount(pages.size)
                .build(),
            oldAttributes != newAttributes
        )
    }

    override fun onWrite(
        requestedPages: Array<out PageRange>,
        destination: ParcelFileDescriptor,
        cancellationSignal: CancellationSignal,
        callback: WriteResultCallback
    ) {
        val printAttributes = attributes
        if (printAttributes == null) {
            callback.onWriteFailed("ยังไม่ได้เตรียมรูปแบบกระดาษ")
            return
        }
        val document = PrintedPdfDocument(context, printAttributes)
        try {
            val selected = pages.indices.filter { index ->
                requestedPages.any { index in it.start..it.end }
            }
            for (index in selected) {
                if (cancellationSignal.isCanceled) {
                    callback.onWriteCancelled()
                    return
                }
                val page = document.startPage(index)
                val canvas = page.canvas
                val paint = ticketPaint()
                var y = 20f
                pages[index].forEach { line ->
                    canvas.drawText(line, 12f, y, paint)
                    y += TICKET_LINE_HEIGHT
                }
                document.finishPage(page)
            }
            FileOutputStream(destination.fileDescriptor).use { output -> document.writeTo(output) }
            callback.onWriteFinished(selected.map { PageRange(it, it) }.toTypedArray())
        } catch (failure: Exception) {
            callback.onWriteFailed(failure.message ?: "สร้างไฟล์พิมพ์ไม่สำเร็จ")
        } finally {
            document.close()
        }
    }

    override fun onFinish() {
        onFinished()
        super.onFinish()
    }

    private fun ticketPaint() = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = Typeface.create(Typeface.MONOSPACE, Typeface.NORMAL)
        textSize = 8.5f
    }

    private fun wrapTicketLine(value: String, paint: Paint, maxWidth: Float): List<String> {
        if (value.isEmpty()) return listOf("")
        val result = mutableListOf<String>()
        var current = StringBuilder()
        value.split(Regex("\\s+")).forEach { word ->
            val candidate = if (current.isEmpty()) word else "$current $word"
            if (current.isNotEmpty() && paint.measureText(candidate) > maxWidth) {
                result += current.toString()
                current = StringBuilder(word)
            } else {
                current = StringBuilder(candidate)
            }
        }
        if (current.isNotEmpty()) result += current.toString()
        return result
    }

    private companion object {
        const val TICKET_LINE_HEIGHT = 11f
    }
}
