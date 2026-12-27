package com.queuego.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Android Gradle Plugin creates a separate host-test source set for the
 * non-debuggable pilotTesting build type. Keep this test in
 * src/testPilotTesting so testPilotTestingUnitTest executes a real compiled
 * variant assertion instead of silently running an empty test component.
 */
class QueueGoPilotBackendEnvironmentTest {
    @Test
    fun compiledPilotTestingUsesDedicatedNonProductionBackend() {
        assertFalse("Pilot Testing must not be debuggable", BuildConfig.DEBUG)
        assertTrue("Pilot Testing marker must be compiled into this variant", BuildConfig.QG_PILOT_TESTING)
        assertEquals(QUEUEGO_PILOT_TESTING_BACKEND, QueueGoBackendEnvironment.baseUrl)
        assertEquals("wss://ddauuodnxnclabevwmgu.supabase.co", QueueGoBackendEnvironment.websocketOrigin)
        assertTrue(QueueGoBackendEnvironment.publishableKey.startsWith("sb_publishable_"))
        assertFalse(QueueGoBackendEnvironment.publishableKey == QUEUEGO_PRODUCTION_PUBLISHABLE_KEY)
    }
}
