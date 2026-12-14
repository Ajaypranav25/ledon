package dev.ledon.browser.agent

import kotlin.math.roundToLong

/**
 * Reconnect delays for the relay socket: 1, 2, 4, 8, 16, 30 s (then 30 s) with ±20 % jitter.
 * The attempt counter lives in [RelayClient] and is reset after a successful hello/welcome.
 */
object Backoff {
    private val STEPS_MS = longArrayOf(1_000, 2_000, 4_000, 8_000, 16_000, 30_000)
    const val JITTER = 0.2

    /** Retry delay after the relay rejected the device token (HTTP 401). */
    const val AUTH_FAILED_RETRY_MS = 5 * 60_000L

    // No retry after another device took over (close code 4001): see ClosePolicy.

    /** Retry delay after the relay refused this protocol version (close code 4002). */
    const val UNSUPPORTED_RETRY_MS = 30 * 60_000L

    fun baseDelayMs(attempt: Int): Long = STEPS_MS[attempt.coerceIn(0, STEPS_MS.lastIndex)]

    /** [random] is a uniform sample in [0, 1); 0.5 gives the base delay. */
    fun delayMs(attempt: Int, random: Double): Long {
        val spread = (random.coerceIn(0.0, 1.0) * 2 - 1) * JITTER
        return (baseDelayMs(attempt) * (1 + spread)).roundToLong()
    }
}
