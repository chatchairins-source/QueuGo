package com.queuego.shared

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class QgPageBannersTest {
    private fun row(title: String, active: Boolean = true, inherit: Boolean = false) = JSONObject()
        .put("title", title).put("active", active).put("inherit", inherit)
    @Test fun defaultCoversNewAndUnregisteredPagesWithoutInventingContent() {
        assertNull(managedPageBanner(JSONObject(), "customer", "express"))
        val cfg = JSONObject().put("android_customer_default", row("ประกาศจริง"))
        assertEquals("ประกาศจริง", managedPageBanner(cfg, "customer", "future_page")!!.title)
        assertNull(managedPageBanner(cfg, "rider", "home"))
    }
    @Test fun pageOverrideAndExplicitHideTakePrecedenceOverDefault() {
        val cfg = JSONObject().put("android_merchant_default", row("รวม"))
            .put("android_merchant_pos_counter", row("เฉพาะ POS"))
        assertEquals("เฉพาะ POS", managedPageBanner(cfg, "merchant", "pos_counter")!!.title)
        cfg.put("android_merchant_pos_counter", row("ปิด", active = false))
        assertNull(managedPageBanner(cfg, "merchant", "pos_counter"))
        cfg.put("android_merchant_pos_counter", row("ใช้ค่ารวม", inherit = true))
        assertEquals("รวม", managedPageBanner(cfg, "merchant", "pos_counter")!!.title)
    }
    @Test fun routeNormalizationMatchesAdminAndKeepsAccountsSeparate() {
        assertEquals("android_customer_market_cart", managedBannerKey("customer", "market-cart"))
        assertEquals("android_merchant_market_stock", managedBannerKey("merchant", "market-stock"))
    }
    @Test fun invalidLinksNeverLaunchPrivilegedSchemes() {
        for (value in listOf("javascript:alert(1)", "intent://x", "file:///data/x", "tel:123", "")) assertNull(managedBannerLink(value))
        assertEquals("https://chatchairins-source.github.io/QueuGo/#express", managedBannerLink("#express"))
        assertEquals("https://example.org", managedBannerLink("https://example.org"))
    }
    @Test fun emptyEnabledRecordProducesNoPlaceholder() {
        assertNull(managedPageBanner(JSONObject().put("android_rider_default", row("")), "rider", "home"))
    }
}
