package dev.ledon.browser.agent

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import dev.ledon.browser.BuildConfig
import dev.ledon.browser.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/**
 * The phone side of PROTOCOL.md section 1: one outbound WebSocket to the relay, `hello` first,
 * calls handed to [executor], reconnects with backoff. State is confined to the main thread;
 * OkHttp callbacks are posted there and tagged with a generation so stale sockets are ignored.
 */
class RelayClient(
    private val prefs: Prefs,
    private val agentState: AgentState,
    private val executor: ToolExecutor,
    private val scope: CoroutineScope,
    private val device: DeviceInfo,
) {
    private val main = Handler(Looper.getMainLooper())
    private val http = OkHttpClient.Builder()
        .pingInterval(PING_INTERVAL_S, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .connectTimeout(CONNECT_TIMEOUT_S, TimeUnit.SECONDS)
        .build()

    /** For remote relays: TLS only, so no future URL bug can send the device token in clear text. */
    private val tlsOnly = http.newBuilder().connectionSpecs(listOf(ConnectionSpec.MODERN_TLS)).build()
    private var socket: WebSocket? = null
    private var generation = 0
    private var attempt = 0
    private var host = ""
    private var running = false
    private var retryJob: Job? = null

    fun start() {
        if (running) return
        running = true
        connect()
    }

    fun stop() {
        running = false
        retryJob?.cancel()
        executor.cancelAll()
        generation++
        socket?.close(ClosePolicy.NORMAL, "agent mode off")
        socket = null
    }

    /** Reconnect at once with a fresh backoff (settings changed, or "Test connection"). */
    fun reconnectNow() {
        if (!running) return
        attempt = 0
        dropSocket()
        connect()
    }

    /** A default network became available; [changed] when it differs from the previous one. */
    fun onNetworkAvailable(changed: Boolean) {
        if (!running) return
        when (agentState.connection.value) {
            is ConnectionState.Waiting -> reconnectNow()
            is ConnectionState.Connected, is ConnectionState.Connecting -> if (changed) reconnectNow()
            else -> Unit // auth failures, replacement and bad settings are not fixed by a network change
        }
    }

    private fun connect() {
        if (!running) return
        retryJob?.cancel()
        if (!prefs.isAgentConfigured) {
            agentState.setConnection(ConnectionState.NotConfigured)
            return
        }
        val target = when (val result = RelayUrl.deviceSocketUrl(prefs.relayUrl, BuildConfig.DEBUG)) {
            is RelayUrlResult.Ok -> result
            is RelayUrlResult.Invalid -> {
                agentState.setConnection(ConnectionState.Invalid("relay URL: ${result.reason}"))
                return
            }
        }
        host = target.host
        val request = try {
            Request.Builder()
                .url(target.socketUrl)
                .header("Authorization", "Bearer ${prefs.deviceToken}")
                .header("User-Agent", "Ledon/${BuildConfig.VERSION_NAME}")
                .build()
        } catch (e: IllegalArgumentException) {
            agentState.setConnection(ConnectionState.Invalid("the relay URL or device token has characters that cannot be sent"))
            return
        }
        val gen = ++generation
        agentState.setConnection(ConnectionState.Connecting(host))
        val client = if (BuildConfig.DEBUG || RelayUrl.isLoopbackHost(target.host)) http else tlsOnly
        socket = client.newWebSocket(request, Listener(gen))
    }

    private fun dropSocket() {
        retryJob?.cancel()
        val old = socket ?: return
        executor.cancelGeneration(generation)
        generation++
        socket = null
        // A close frame tells the relay this is a deliberate reconnect (1000), not a dropped phone
        // (1006). The bumped generation already mutes the old socket's callbacks, and OkHttp cancels
        // it on its own if the relay never answers the close.
        old.close(ClosePolicy.NORMAL, "reconnecting")
    }

    private fun onOpen(gen: Int, webSocket: WebSocket) {
        if (gen != generation) {
            webSocket.cancel()
            return
        }
        webSocket.send(Protocol.hello(device))
    }

    private fun onText(gen: Int, text: String) {
        if (gen != generation) return
        when (val message = Protocol.parse(text)) {
            null -> Log.w(TAG, "Ignored an unreadable or unknown relay frame (${text.length} chars)")
            is RelayMessage.Welcome -> {
                if (message.protocol != Protocol.VERSION) Log.w(TAG, "Relay speaks protocol ${message.protocol}")
                attempt = 0
                agentState.setConnection(ConnectionState.Connected(host))
            }
            is RelayMessage.Call -> if (agentState.agentMode.value) {
                executor.submit(message, gen) { frame -> send(gen, frame) }
            } else {
                // Agent mode was switched off and the service is stopping: run nothing more. Closing
                // the socket makes the relay fail the call with phone_disconnected.
                stop()
            }
            is RelayMessage.Cancel -> executor.cancel(message.id)
        }
    }

    private fun send(gen: Int, frame: String) {
        val current = socket
        if (gen != generation || current == null) return
        if (!current.send(frame)) Log.w(TAG, "Could not send a result (${frame.length} chars); the socket is closing")
    }

    private fun onClosed(gen: Int, code: Int) {
        if (gen != generation || socket == null) return
        socket = null
        executor.cancelGeneration(gen)
        when (val action = ClosePolicy.after(code)) {
            ClosePolicy.Action.StayReplaced -> {
                // No retry: the person reconnects from the banner, the notification or Settings.
                retryJob?.cancel()
                agentState.setConnection(ConnectionState.Replaced(host))
            }
            is ClosePolicy.Action.RetryLater -> scheduleRetry(action.delayMs) {
                ConnectionState.Invalid("the relay does not support this version of Ledon")
            }
            is ClosePolicy.Action.Reconnect -> backoff(action.reason)
        }
    }

    private fun onFailure(gen: Int, error: Throwable, status: Int?) {
        if (gen != generation || socket == null) return
        socket = null
        executor.cancelGeneration(gen)
        if (status == HTTP_UNAUTHORIZED) {
            scheduleRetry(Backoff.AUTH_FAILED_RETRY_MS) { ConnectionState.AuthFailed(host) }
            return
        }
        backoff(socketFailureReason(error, status))
    }

    private fun backoff(reason: String?) {
        val delayMs = Backoff.delayMs(attempt++, Random.nextDouble())
        scheduleRetry(delayMs) { retryAt -> ConnectionState.Waiting(host, retryAt, reason) }
    }

    private fun scheduleRetry(delayMs: Long, state: (retryAt: Long) -> ConnectionState) {
        retryJob?.cancel()
        agentState.setConnection(state(SystemClock.elapsedRealtime() + delayMs))
        retryJob = scope.launch {
            delay(delayMs)
            connect()
        }
    }

    private inner class Listener(private val gen: Int) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) = post { onOpen(gen, webSocket) }

        override fun onMessage(webSocket: WebSocket, text: String) = post { onText(gen, text) }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(ClosePolicy.NORMAL, null)
            post { onClosed(gen, code) }
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = post { onClosed(gen, code) }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            val status = response?.code
            response?.close()
            post { onFailure(gen, t, status) }
        }
    }

    private fun post(block: () -> Unit) {
        main.post(block)
    }

    private companion object {
        const val TAG = "LedonRelay"
        const val PING_INTERVAL_S = 25L
        const val CONNECT_TIMEOUT_S = 15L
        const val HTTP_UNAUTHORIZED = 401
    }
}
