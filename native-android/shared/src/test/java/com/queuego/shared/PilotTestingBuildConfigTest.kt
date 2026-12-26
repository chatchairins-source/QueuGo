package com.queuego.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PilotTestingBuildConfigTest {
    @Test
    fun compiledVariantFlagsMatchSelectedBuildType() {
        if (BuildConfig.QG_PILOT_TESTING) {
            assertEquals("https://ddauuodnxnclabevwmgu.supabase.co", BuildConfig.QG_DEBUG_BACKEND_URL)
            assertTrue(BuildConfig.QG_DEBUG_BACKEND_PUBLISHABLE_KEY.startsWith("sb_publishable_"))
            assertFalse(BuildConfig.QG_DEBUG_BACKEND_PUBLISHABLE_KEY.isBlank())
        } else {
            // Android library BuildConfig.DEBUG is not an application-manifest
            // debuggable signal. The app AAB manifest is checked independently.
            // Debug may have no backend override, but must never target Production.
            assertFalse(BuildConfig.QG_DEBUG_BACKEND_URL.contains("pkypiqhlrmzocysgeqew.supabase.co"))
            assertFalse(BuildConfig.QG_DEBUG_BACKEND_PUBLISHABLE_KEY == "sb_publishable_Vn2Il4jp-iBtzNsGRNY8Lg_Tpvk2Vre")
            assertTrue(BuildConfig.QG_DEBUG_BACKEND_URL.isEmpty() || BuildConfig.QG_DEBUG_BACKEND_URL.startsWith("https://"))
        }
    }
}
