package com.queuego.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PilotTestingBuildConfigTest {
    @Test
    fun compiledPilotVariantUsesTestingBackendWithoutDebugFlag() {
        assertTrue(BuildConfig.QG_PILOT_TESTING)
        assertFalse(BuildConfig.DEBUG)
        assertEquals("https://ddauuodnxnclabevwmgu.supabase.co", BuildConfig.QG_DEBUG_BACKEND_URL)
        assertTrue(BuildConfig.QG_DEBUG_BACKEND_PUBLISHABLE_KEY.startsWith("sb_publishable_"))
        assertFalse(BuildConfig.QG_DEBUG_BACKEND_PUBLISHABLE_KEY.isBlank())
    }
}
