package com.queuego.ridernavigationmap

import kotlin.math.roundToInt

internal const val RIDER_PUCK_RADIUS_DP = 16f
internal const val RIDER_PUCK_STROKE_DP = 1f
internal const val RIDER_PUCK_ARROW_DP = 20f
internal fun riderPuckArrowPixels(density: Float): Int {
    require(density.isFinite() && density > 0f)
    return (RIDER_PUCK_ARROW_DP * density).roundToInt().coerceAtLeast(1)
}
