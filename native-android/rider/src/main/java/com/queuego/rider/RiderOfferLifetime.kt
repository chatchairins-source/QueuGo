package com.queuego.rider

import java.time.Instant
import java.time.OffsetDateTime

/** Parse PostgreSQL offset timestamps on Android versions whose Instant parser accepts only Z. */
internal fun riderParseOfferInstant(value: String?): Instant? =
    value?.let { runCatching { OffsetDateTime.parse(it).toInstant() }.getOrNull() }

/** Invalid/missing deadlines never create an indefinitely actionable offer. */
internal fun riderOfferSecondsLeft(expiresAt: String?, nowMs: Long = RiderServerClock.nowEpochMillis()): Int {
    val deadline = riderParseOfferInstant(expiresAt)?.toEpochMilli() ?: return 0
    if (deadline <= nowMs) return 0
    return ((deadline - nowMs) / 1000L + if ((deadline - nowMs) % 1000L > 0L) 1L else 0L)
        .coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
}

internal fun RiderJob.matchesPushReference(reference: String): Boolean =
    reference.isNotBlank() && (id == reference || marketOrderId == reference)
