package dev.ledon.browser.agent

/** The relay's close codes (PROTOCOL.md section 1, rule 5) and what the phone does after each. */
object ClosePolicy {
    const val NORMAL = 1000
    const val GOING_AWAY = 1001
    const val REPLACED = 4001
    const val UNSUPPORTED = 4002

    sealed interface Action {
        /**
         * Another phone, or another copy of Ledon, connected with this device token. Reconnecting
         * would push it off again and the two would take turns forever, so stay off until the
         * person asks to reconnect.
         */
        data object StayReplaced : Action

        /** The relay refused this protocol version: retry rarely (an app update restarts agent mode). */
        data class RetryLater(val delayMs: Long) : Action

        /** A normal close, the relay shutting down, or anything else: reconnect with the usual backoff. */
        data class Reconnect(val reason: String?) : Action
    }

    fun after(code: Int): Action = when (code) {
        REPLACED -> Action.StayReplaced
        UNSUPPORTED -> Action.RetryLater(Backoff.UNSUPPORTED_RETRY_MS)
        GOING_AWAY -> Action.Reconnect("the relay is restarting")
        else -> Action.Reconnect(null)
    }
}
