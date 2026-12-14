package dev.ledon.browser.agent

import android.content.Context
import android.os.SystemClock
import dev.ledon.browser.R
import kotlin.math.ceil

/** The relay connection as the banner and the notification show it. Times are elapsedRealtime. */
sealed interface ConnectionState {
    data object Off : ConnectionState

    data object NotConfigured : ConnectionState

    data class Invalid(val reason: String) : ConnectionState

    data class Connecting(val host: String) : ConnectionState

    data class Connected(val host: String) : ConnectionState

    data class Waiting(val host: String, val retryAt: Long, val reason: String?) : ConnectionState

    data class AuthFailed(val host: String) : ConnectionState

    /** Another device took over (close code 4001); Ledon waits for the person to reconnect. */
    data class Replaced(val host: String) : ConnectionState
}

enum class StatusLevel { OK, PENDING, ERROR, IDLE }

object ConnectionText {
    fun describe(context: Context, state: ConnectionState, now: Long = SystemClock.elapsedRealtime()): String =
        when (state) {
            ConnectionState.Off -> context.getString(R.string.conn_off)
            ConnectionState.NotConfigured -> context.getString(R.string.conn_not_configured)
            is ConnectionState.Invalid -> context.getString(R.string.conn_invalid, state.reason)
            is ConnectionState.Connecting -> context.getString(R.string.conn_connecting, state.host)
            is ConnectionState.Connected -> context.getString(R.string.conn_connected, state.host)
            is ConnectionState.Waiting -> {
                val seconds = ceil((state.retryAt - now).coerceAtLeast(0) / 1000.0).toInt()
                if (state.reason == null) {
                    context.getString(R.string.conn_waiting, seconds)
                } else {
                    context.getString(R.string.conn_waiting_reason, seconds, state.reason)
                }
            }
            is ConnectionState.AuthFailed -> context.getString(R.string.conn_auth_failed)
            is ConnectionState.Replaced -> context.getString(R.string.conn_replaced)
        }

    /** States a "Reconnect" button can fix: they do not retry soon on their own. */
    fun offersReconnect(state: ConnectionState): Boolean =
        state is ConnectionState.Replaced || state is ConnectionState.AuthFailed

    fun level(state: ConnectionState): StatusLevel = when (state) {
        is ConnectionState.Connected -> StatusLevel.OK
        is ConnectionState.Connecting, is ConnectionState.Waiting -> StatusLevel.PENDING
        ConnectionState.Off -> StatusLevel.IDLE
        else -> StatusLevel.ERROR
    }
}
