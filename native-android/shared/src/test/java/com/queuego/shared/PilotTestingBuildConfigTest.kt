package com.queuego.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PilotTestingBuildConfigTest {
    @Test
    fun compiledVariantFlagsMatchSelectedBuildType() {
        if (BuildConfig.QG_PILOT_TESTING) {
            assertFalse(BuildConfig.DEBUG)
            assertEquals("https://ddauuodnxnclabevwmgu.supabase.co", BuildConfig.QG_DEBUG_BACKEND_URL)
            assertTrue(BuildConfig.QG_DEBUG_BACKEND_PUBLISHABLE_KEY.startsWith("sb_publishable_"))
            assertFalse(BuildConfig.QG_DEBUG_BACKEND_PUBLISHABLE_KEY.isBlank())
        } else {
            // Existing Debug CI also runs this shared test suite. It must not
            // require Pilot-only BuildConfig values on the Debug variant.
            assertTrue(BuildConfig.DEBUG)
        }
    }
}
