package com.queuego.merchant

import android.annotation.SuppressLint
import android.content.Context
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch
import org.json.JSONObject

@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun MerchantDeliveryPrintDialog(
    order: MerchantOrder, items: List<MerchantOrderItem>, shopId: String, shopName: String,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val printerSettings = remember { MerchantPrinterStore(context).load() }
    var width by remember { mutableStateOf(printerSettings.widthMm) }
    var webView by remember { mutableStateOf<WebView?>(null) }
    var ready by remember(width, order, items) { mutableStateOf(false) }
    var text by remember(width, order, items) { mutableStateOf("") }
    var printing by remember { mutableStateOf(false) }
    var error by remember(width, order, items) { mutableStateOf<String?>(null) }
    val payload = remember(width, order, items, shopName) {
        runCatching { merchantDeliveryPrintPayload(order, items, shopName, width) }
    }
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
                if (payload.isSuccess) key(width, order, items) {
                    AndroidView(modifier = Modifier.weight(1f).fillMaxWidth(), factory = { ctx ->
                        WebView(ctx).apply {
                            webView = this
                            settings.javaScriptEnabled = true
                            settings.allowFileAccess = false
                            settings.allowContentAccess = false
                            settings.domStorageEnabled = false
                            settings.blockNetworkLoads = true
                            var rendered = false
                            webViewClient = object : WebViewClient() {
                                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?) = true
                                override fun onReceivedError(view: WebView?, request: WebResourceRequest?, failure: WebResourceError?) {
                                    if (request?.isForMainFrame == true) error = "โหลดแบบใบออเดอร์ไม่สำเร็จ"
                                }
                                override fun onPageFinished(view: WebView, url: String?) {
                                    if (rendered) { ready = error == null; return }
                                    if (url != "file:///android_asset/delivery-print.html") return
                                    rendered = true
                                    val json = JSONObject.quote(payload.getOrThrow())
                                    view.evaluateJavascript("(function(){try{const p=JSON.parse($json);return QueueGoDeliveryTicket.build(p.order,p.items,p.options)}catch(e){return {error:String(e.message)}}})()") { result ->
                                        runCatching {
                                            val slip = JSONObject(result)
                                            require(!slip.has("error")) { slip.optString("error") }
                                            text = slip.getString("text")
                                            val html = slip.getString("html").replace("<div class=\"tools\">", "<div class=\"tools\" style=\"display:none\">")
                                            view.loadDataWithBaseURL("about:blank", html, "text/html", "UTF-8", null)
                                        }.onFailure { error = it.message ?: "ข้อมูลใบออเดอร์ไม่ครบ" }
                                    }
                                }
                            }
                            loadUrl("file:///android_asset/delivery-print.html")
                        }
                    }, onRelease = { view ->
                        ready = false
                        if (webView === view) webView = null
                        view.stopLoading(); view.destroy()
                    }, update = {})
                }
                Button(modifier = Modifier.fillMaxWidth(), enabled = ready && !printing, onClick = {
                    runCatching {
                        val view = requireNotNull(webView)
                        val manager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager
                            ?: throw IllegalStateException("อุปกรณ์นี้ไม่มีบริการพิมพ์")
                        val adapter = view.createPrintDocumentAdapter("QueueGo-" + order.number)
                        printing = true
                        manager.print("QueueGo " + order.number, object : PrintDocumentAdapter() {
                            override fun onStart() = adapter.onStart()
                            override fun onLayout(old: PrintAttributes?, new: PrintAttributes, signal: CancellationSignal, callback: LayoutResultCallback, extras: Bundle?) = adapter.onLayout(old, new, signal, callback, extras)
                            override fun onWrite(pages: Array<out PageRange>, destination: ParcelFileDescriptor, signal: CancellationSignal, callback: WriteResultCallback) = adapter.onWrite(pages, destination, signal, callback)
                            override fun onFinish() { adapter.onFinish(); printing = false }
                        }, PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize(
                            "QUEUEGO_$width", "$width mm", if (width == 58) 2283 else 3150, 11693
                        )).setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                            .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME).build())
                    }.onFailure { printing = false; error = it.message ?: "เปิดบริการพิมพ์ไม่ได้" }
                }) { Text("พิมพ์ / บันทึก PDF") }
                if (printerSettings.bridgeUrl.isNotBlank()) Button(
                    modifier = Modifier.fillMaxWidth(), enabled = ready && !printing && shopId.isNotBlank(),
                    onClick = {
                        printing = true
                        scope.launch {
                            runCatching { MerchantPrintBridge().print(printerSettings.copy(widthMm = width), "kitchen", text, shopId, shopName) }
                                .onFailure { error = (it.message ?: "ส่งพิมพ์ไม่ได้") + " · ตรวจเครื่องก่อนพิมพ์ซ้ำ" }
                            printing = false
                        }
                    }
                ) { Text("ส่งไป Print Bridge ของร้าน") }
            }
        }
    }
}
