package com.queuego.shared

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject

internal data class ManagedPageBanner(val image: String?, val title: String, val subtitle: String, val link: String?)
internal fun managedBannerKey(role: String, page: String) = "android_${role}_${page.replace('-', '_')}"
internal fun managedPageBanner(config: JSONObject, role: String, page: String): ManagedPageBanner? {
    val specific = config.optJSONObject(managedBannerKey(role, page))
    val row = if (specific != null && !specific.optBoolean("inherit", true)) specific
        else config.optJSONObject(managedBannerKey(role, "default")) ?: return null
    if (!row.optBoolean("active", false)) return null
    val image = row.optString("image_url").trim().takeIf { it.startsWith("https://") || it.startsWith("http://") }
    val title = row.optString("title").trim().take(80)
    val subtitle = row.optString("subtitle").trim().take(180)
    if (image == null && title.isBlank() && subtitle.isBlank()) return null
    return ManagedPageBanner(image, title, subtitle, managedBannerLink(row.optString("link").ifBlank { row.optString("link_target") }))
}
internal fun managedBannerLink(raw: String): String? {
    val value = raw.trim().take(500)
    return when {
        value.startsWith("#") -> "https://chatchairins-source.github.io/QueuGo/" + value
        value.startsWith("https://", true) || value.startsWith("http://", true) -> value
        else -> null
    }
}
private class BannerRoutes { val pages = mutableStateMapOf<Any, Pair<Int, String>>() }
private val LocalBannerRoutes = staticCompositionLocalOf<BannerRoutes?> { null }
private data class BannerSnapshot(val role: String, val config: JSONObject)
private val LocalBannerSnapshot = staticCompositionLocalOf<BannerSnapshot?> { null }
@Composable fun qgManagedLoginBackground(role: String): String? =
    LocalBannerSnapshot.current?.let { managedPageBanner(it.config, role, "login")?.image }
private val LocalManagedBannerVisible = staticCompositionLocalOf { false }
/** Lower priority auth routes cannot overwrite active shell/subpage routes. */
@Composable fun QgBannerPage(page: String, priority: Int = 1) {
    val routes = LocalBannerRoutes.current ?: return
    val owner = remember { Any() }
    SideEffect { if (routes.pages[owner] != (priority to page)) routes.pages[owner] = priority to page }
    DisposableEffect(routes, owner) { onDispose { routes.pages.remove(owner) } }
}
@Composable fun qgManagedPageBannerVisible(): Boolean = LocalManagedBannerVisible.current

/** One public settings read per foreground host, independent of account/order state. */
@Composable fun QgPageBannerHost(role: String, content: @Composable () -> Unit) {
    val routes = remember { BannerRoutes() }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val api = remember { QueueGoNativeApi() }
    var config by remember { mutableStateOf(JSONObject()) }
    LaunchedEffect(lifecycle, role) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                try {
                    val rows = api.array(api.get("system_settings?select=value&key=eq.service_banners&limit=1"))
                    config = rows.optJSONObject(0)?.optJSONObject("value") ?: JSONObject()
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (failure: Exception) {
                    // Do not block checkout/dispatch on optional content, or keep a withdrawn banner indefinitely.
                    config = JSONObject()
                    android.util.Log.w("QueueGoBanners", "Banner refresh unavailable", failure)
                }
                delay(30_000L)
            }
        }
    }
    val page = routes.pages.values.maxByOrNull { it.first }?.second ?: "entry"
    val banner = if (page == "login") null else managedPageBanner(config, role, page)
    CompositionLocalProvider(LocalBannerRoutes provides routes, LocalBannerSnapshot provides BannerSnapshot(role, config)) {
        QgPageBannerFrame(banner, content)
    }
}
/** Full-page dialogs reuse the root host's live settings, without another network subscription. */
@Composable fun QgPageBannerSurface(page: String, content: @Composable () -> Unit) {
    val snapshot = LocalBannerSnapshot.current
    val banner = snapshot?.let { managedPageBanner(it.config, it.role, page) }
    if (banner == null) CompositionLocalProvider(LocalManagedBannerVisible provides false) { content() }
    else QgPageBannerFrame(banner, content)
}
@Composable private fun QgPageBannerFrame(banner: ManagedPageBanner?, content: @Composable () -> Unit) {
    val context = LocalContext.current
    CompositionLocalProvider(LocalManagedBannerVisible provides (banner != null)) {
        Column(Modifier.fillMaxSize().background(Color.White)
            .then(if (banner != null) Modifier.windowInsetsPadding(WindowInsets.statusBars) else Modifier)) {
            if (banner != null) {
                Column(Modifier.fillMaxWidth().heightIn(min = if (banner.link != null) 48.dp else 0.dp)
                    .clickable(enabled = banner.link != null) {
                        banner.link?.let { link ->
                            try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link))) }
                            catch (failure: Exception) { android.util.Log.w("QueueGoBanners", "Banner link unavailable", failure) }
                        }
                    }) {
                    banner.image?.let { source -> BoxWithConstraints(Modifier.fillMaxWidth()) {
                        QgRemoteImage(source, Modifier.fillMaxWidth().height(minOf(maxWidth / 3.2f, 116.dp)),
                            fallback = "", cornerRadius = 0.dp, showFallback = false, maxDecodeSide = 1024)
                    } }
                    if (banner.title.isNotBlank() || banner.subtitle.isNotBlank()) Column(Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) {
                        if (banner.title.isNotBlank()) Text(banner.title, color = QgInk, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (banner.subtitle.isNotBlank()) Text(banner.subtitle, color = QgMuted, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) { content() }
        }
    }
}
