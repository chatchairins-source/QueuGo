package com.queuego.shared

internal fun queueGoSafeMessage(raw: String?, fallback: String): String {
    val text = raw.orEmpty().trim()
    val technical = Regex("PGRST|PostgREST|schema cache|\\bSQL\\b|\\bRPC\\b|public\\.|java\\.|kotlin\\.|HTTP [0-9]|stacktrace|exception", RegexOption.IGNORE_CASE)
    return if (text.any { it in '\u0e00'..'\u0e7f' } && !technical.containsMatchIn(text)) text.take(240) else fallback
}

fun queueGoUserMessage(failure: Throwable, fallback: String): String {
    android.util.Log.e("QueueGo", fallback, failure)
    return queueGoSafeMessage(failure.message, fallback)
}
