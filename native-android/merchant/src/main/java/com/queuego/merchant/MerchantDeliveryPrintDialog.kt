package com.queuego.merchant

import android.content.Context
import android.graphics.Paint
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.print.pdf.PrintedPdfDocument
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch
import kotlin.math.ceil

@Composable
internal fun MerchantDeliveryPrintDialog(order: MerchantOrder, items: List<MerchantOrderItem>, shopId: String, shopName: String, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val printerSettings = remember { MerchantPrinterStore(context).load() }
    var width by remember { mutableIntStateOf(printerSettings.widthMm) }
    var printing by remember { mutableStateOf(false) }
    var error by remember(width, order, items) { mutableStateOf<String?>(null) }
    val ticketLines = remember(width, order, items, shopName) {
        runCatching { merchantDeliveryTicketLines(order, items, shopName, width) }
    }
    Dialog(onDismissRequest = { if (!printing) onDismiss() }, properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnBackPress = !printing, dismissOnClickOutside = false)) {
        Card(Modifier.fillMaxSize().padding(8.dp)) {
            Column(Modifier.fillMaxSize().padding(12.dp)) {
                Text("ใบออเดอร์ Delivery · " + order.number)
                Row(Modifier.fillMaxWidth()) {
                    listOf(58, 80).forEach { size ->
                        TextButton(onClick = { width = size }, enabled = !printing) { Text((if (width == size) "✓ " else "") + size + " มม.") }
                    }
                    TextButton(onClick = onDismiss, enabled = !printing) { Text("ปิด") }
                }
                (error ?: ticketLines.exceptionOrNull()?.message)?.let { Text("เตรียมพิมพ์ไม่ได้: " + it) }
                if (ticketLines.isSuccess) Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) {
                    ticketLines.getOrThrow().forEach { Text(it.ifEmpty { " " }, fontSize = 12.sp, lineHeight = 16.sp) }
                }
                Button(Modifier.fillMaxWidth(), enabled = ticketLines.isSuccess && !printing, onClick = {
                    runCatching {
                        val manager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager ?: throw IllegalStateException("อุปกรณ์นี้ไม่มีบริการพิมพ์")
                        printing = true
                        manager.print("QueueGo-" + order.number, merchantDeliveryPrintAdapter(context, ticketLines.getOrThrow(), width) { printing = false }, merchantDeliveryPrintAttributes(width))
                    }.onFailure { printing = false; error = it.message ?: "เปิดบริการพิมพ์ไม่ได้" }
                }) { Text("พิมพ์ / บันทึก PDF") }
                if (printerSettings.bridgeUrl.isNotBlank()) Button(Modifier.fillMaxWidth(), enabled = ticketLines.isSuccess && !printing && shopId.isNotBlank(), onClick = {
                    printing = true
                    scope.launch {
                        runCatching { MerchantPrintBridge().print(printerSettings.copy(widthMm = width), "kitchen", ticketLines.getOrThrow().joinToString("\n"), shopId, shopName) }
                            .onFailure { error = (it.message ?: "ส่งพิมพ์ไม่ได้") + " · ตรวจเครื่องก่อนพิมพ์ซ้ำ" }
                        printing = false
                    }
                }) { Text("ส่งไป Print Bridge ของร้าน") }
            }
        }
    }
}

private fun merchantDeliveryPrintAttributes(widthMm: Int): PrintAttributes {
    require(widthMm in setOf(58, 80))
    val widthMils = if (widthMm == 58) 2283 else 3150
    return PrintAttributes.Builder()
        .setMediaSize(PrintAttributes.MediaSize("QUEUEGO_" + widthMm, widthMm.toString() + " mm", widthMils, 11693))
        .setResolution(PrintAttributes.Resolution("queuego-thermal-300dpi", "QueueGo Thermal", 300, 300))
        .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
        .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME).build()
}

private fun wrapMerchantTicketLines(lines: List<String>, paint: Paint, width: Float): List<String> =
    lines.flatMap { line ->
        if (line.isEmpty()) listOf("") else buildList {
            var remaining = line
            while (remaining.isNotEmpty()) {
                val count = paint.breakText(remaining, true, width, null).coerceAtLeast(1)
                add(remaining.substring(0, count))
                remaining = remaining.substring(count)
            }
        }
    }

private fun merchantDeliveryPrintAdapter(context: Context, lines: List<String>, widthMm: Int, onFinished: () -> Unit): PrintDocumentAdapter {
    var attributes = merchantDeliveryPrintAttributes(widthMm)
    val measurePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 9f }
    fun wrapped(value: PrintAttributes): List<String> {
        val media = value.mediaSize ?: merchantDeliveryPrintAttributes(widthMm).mediaSize!!
        return wrapMerchantTicketLines(lines, measurePaint, (media.widthMils * 72f / 1000f - 20f).coerceAtLeast(40f))
    }
    fun pages(value: PrintAttributes): Int {
        val media = value.mediaSize ?: merchantDeliveryPrintAttributes(widthMm).mediaSize!!
        val perPage = (((media.heightMils * 72f / 1000f) - 28f) / 12f).toInt().coerceAtLeast(1)
        return ceil(wrapped(value).size.toDouble() / perPage).toInt().coerceAtLeast(1)
    }
    return object : PrintDocumentAdapter() {
        override fun onLayout(oldAttributes: PrintAttributes?, newAttributes: PrintAttributes, cancellationSignal: CancellationSignal, callback: LayoutResultCallback, extras: Bundle?) {
            if (cancellationSignal.isCanceled) { callback.onLayoutCancelled(); return }
            attributes = newAttributes
            callback.onLayoutFinished(PrintDocumentInfo.Builder("QueueGo-" + widthMm + "mm.pdf").setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).setPageCount(pages(newAttributes)).build(), oldAttributes != newAttributes)
        }
        override fun onWrite(pages: Array<out PageRange>, destination: ParcelFileDescriptor, cancellationSignal: CancellationSignal, callback: WriteResultCallback) {
            if (cancellationSignal.isCanceled) { callback.onWriteCancelled(); return }
            val document = PrintedPdfDocument(context, attributes)
            try {
                val media = attributes.mediaSize ?: merchantDeliveryPrintAttributes(widthMm).mediaSize!!
                val perPage = (((media.heightMils * 72f / 1000f) - 28f) / 12f).toInt().coerceAtLeast(1)
                val linesWrapped = wrapped(attributes)
                val written = mutableListOf<PageRange>()
                pages.forEach { range ->
                    for (index in range.start..minOf(range.end, pages(attributes) - 1)) {
                        if (cancellationSignal.isCanceled) { callback.onWriteCancelled(); return }
                        val page = document.startPage(index + 1)
                        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = android.graphics.Color.BLACK; textSize = 9f }
                        linesWrapped.drop(index * perPage).take(perPage).forEachIndexed { lineIndex, line ->
                            page.canvas.drawText(line, 10f, 18f + lineIndex * 12f, paint)
                        }
                        document.finishPage(page)
                        written += PageRange(index, index)
                    }
                }
                ParcelFileDescriptor.AutoCloseOutputStream(destination).use { document.writeTo(it) }
                callback.onWriteFinished(written.toTypedArray().ifEmpty { arrayOf(PageRange.ALL_PAGES) })
            } catch (failure: Exception) {
                callback.onWriteFailed(failure.message ?: "สร้าง PDF ใบออเดอร์ไม่สำเร็จ")
            } finally { document.close() }
        }
        override fun onFinish() = onFinished()
    }
}
