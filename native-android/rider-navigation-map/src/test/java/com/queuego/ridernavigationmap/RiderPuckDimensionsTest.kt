package com.queuego.ridernavigationmap

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RiderPuckDimensionsTest {
    @Test fun footprintIsThirtyFourDpIncludingStroke() {
        assertEquals(34f, 2f * (RIDER_PUCK_RADIUS_DP + RIDER_PUCK_STROKE_DP), 0.001f)
    }
    @Test fun arrowRasterHasOneDensityConversionAcrossDevices() {
        for (density in listOf(1f, 1.5f, 2f, 2.75f, 3f, 4f)) {
            assertEquals(20f, riderPuckArrowPixels(density) / density, 0.5f / density)
            assertTrue(riderPuckArrowPixels(density) / density < 2 * RIDER_PUCK_RADIUS_DP)
        }
    }
}
