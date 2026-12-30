package com.queuego.rider

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.result.contract.ActivityResultContracts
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
    private val notificationPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { }

    private val locationPermission = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        requestNotificationOnFirstOpen()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        NativeExitDiagnostics.recordPreviousProcessExit(this, "rider")
        pushEventId = savedInstanceState?.getLong("rider_push_event_id") ?: 0L
        savedInstanceState?.getString("rider_push_reference")?.let { reference ->
            pushTarget = NativePushLaunchTarget(reference, savedInstanceState.getString("rider_push_type").orEmpty(), pushEventId)
        }
        acceptPushIntent(intent)
        setContent { QgPageBannerHost("rider") { QueueGoRiderApp(pushTarget = pushTarget) } }
        showFirstOpenPermissions()
    }

    private fun showFirstOpenPermissions() {
        val settings = getSharedPreferences("rider_permission_onboarding", MODE_PRIVATE)
        if (settings.getBoolean("shown", false)) return
        val locationGranted =
            checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val notificationNeeded = Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        if (locationGranted && !notificationNeeded) return

        AlertDialog.Builder(this)
            .setTitle("เตรียมพร้อมรับงาน Queue Rider")
            .setMessage(
                "แอปต้องใช้ตำแหน่งเพื่อค้นหางานใกล้ตัวและนำทาง และใช้การแจ้งเตือนเพื่อบอกเมื่อมีงานใหม่ " +
                    "คุณสามารถเปลี่ยนสิทธิ์ได้ในตั้งค่าโทรศัพท์"
            )
            .setPositiveButton("อนุญาตสิทธิ์") { _, _ ->
                settings.edit().putBoolean("shown", true).apply()
                if (locationGranted) {
                    requestNotificationOnFirstOpen()
                } else {
                    locationPermission.launch(
                        arrayOf(
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION
                        )
                    )
                }
            }
            .setNegativeButton("ภายหลัง") { _, _ ->
                settings.edit().putBoolean("shown", true).apply()
            }
            .show()
    }

    private fun requestNotificationOnFirstOpen() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putLong("rider_push_event_id", pushEventId)
        pushTarget?.let { target ->
            outState.putString("rider_push_reference", target.referenceId)
            outState.putString("rider_push_type", target.type)
        }
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        acceptPushIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        RiderReturnService.stop(this)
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
