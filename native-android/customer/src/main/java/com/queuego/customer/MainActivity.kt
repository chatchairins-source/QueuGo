package com.queuego.customer

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import com.queuego.shared.QgPageBannerHost
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.queuego.shared.NativeExitDiagnostics

data class NativePushLaunchTarget(
    val referenceId: String,
    val type: String,
    val eventId: Long
)

class MainActivity : ComponentActivity() {
    private var pushTarget by mutableStateOf<NativePushLaunchTarget?>(null)
    private var pushEventId = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        NativeExitDiagnostics.recordPreviousProcessExit(this, "customer")
        acceptPushIntent(intent)
        setContent { QgPageBannerHost("customer") { QueueGoCustomerApp(pushTarget = pushTarget) } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        acceptPushIntent(intent)
    }

    private fun acceptPushIntent(source: Intent?) {
        if (source == null) return
        val referenceId = (
            source.getStringExtra("queuego_push_reference_id")
                ?: source.getStringExtra("referenceId")
                ?: source.getStringExtra("reference_id")
            ).orEmpty().trim()
        val type = (
            source.getStringExtra("queuego_push_type")
                ?: source.getStringExtra("type")
            ).orEmpty().trim()
        source.removeExtra("queuego_push_reference_id")
        source.removeExtra("queuego_push_type")
        source.removeExtra("referenceId")
        source.removeExtra("reference_id")
        source.removeExtra("type")
        if (referenceId.isBlank() && type.isBlank()) return
        pushEventId += 1
        pushTarget = NativePushLaunchTarget(referenceId, type, pushEventId)
    }
}
