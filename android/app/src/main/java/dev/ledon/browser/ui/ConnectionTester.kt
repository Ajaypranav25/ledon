package dev.ledon.browser.ui

import android.content.Context
import dev.ledon.browser.BuildConfig
import dev.ledon.browser.R
import dev.ledon.browser.agent.AgentController
import dev.ledon.browser.agent.ConnectionText
import dev.ledon.browser.agent.Protocol
import dev.ledon.browser.agent.RelayMessage
import dev.ledon.browser.agent.RelayUrl
import dev.ledon.browser.agent.RelayUrlResult
import dev.ledon.browser.agent.socketFailureReason
import dev.ledon.browser.ledon
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

/**
 * Settings → Test connection: one short WebSocket session with the configured relay URL and
 * token. The relay checks the token at the upgrade and sends `welcome` right after it, so the
 * test never sends `hello`: a hello would make the relay replace (close with 4001) whichever
 * phone is connected now. While agent mode is on it reports the live connection instead.
 */
class ConnectionTester(private val context: Context) {
    private sealed interface Outcome {
        data class Welcome(val server: String, val protocol: Int) : Outcome

        data object Unauthorized : Outcome

        data class Failed(val reason: String) : Outcome
    }

    suspend fun run(): String {
        val app = context.ledon
        val prefs = app.prefs
        if (!prefs.isAgentConfigured) return context.getString(R.string.test_missing)
        if (prefs.agentEnabled) {
            val state = ConnectionText.describe(context, app.agentState.connection.value)
            AgentController.reconnect(context)
            return context.getString(R.string.test_agent_on, state)
        }
        val target = when (val result = RelayUrl.deviceSocketUrl(prefs.relayUrl, BuildConfig.DEBUG)) {
            is RelayUrlResult.Ok -> result
            is RelayUrlResult.Invalid -> return context.getString(R.string.invalid_relay_url, result.reason)
        }
        return when (val outcome = withTimeoutOrNull(TIMEOUT_MS) { attempt(target.socketUrl, target.host, prefs.deviceToken) }) {
            null -> context.getString(R.string.test_timeout)
            is Outcome.Welcome -> if (outcome.protocol != Protocol.VERSION) {
                context.getString(R.string.test_protocol, outcome.protocol, Protocol.VERSION)
            } else {
                context.getString(R.string.test_ok, target.host, outcome.server.ifBlank { "relay" })
            }
            Outcome.Unauthorized -> context.getString(R.string.test_auth_failed)
            is Outcome.Failed -> context.getString(R.string.test_failed, outcome.reason)
        }
    }

    private suspend fun attempt(url: String, host: String, token: String): Outcome {
        val request = try {
            Request.Builder().url(url).header("Authorization", "Bearer $token").build()
        } catch (e: IllegalArgumentException) {
            return Outcome.Failed("the relay URL or device token has characters that cannot be sent")
        }
        val client = OkHttpClient.Builder()
            .connectTimeout(TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .readTimeout(TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .apply {
                // Remote relays: TLS only, so the device token can never go out in clear text.
                if (!BuildConfig.DEBUG && !RelayUrl.isLoopbackHost(host)) connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
            }
            .build()
        try {
            return suspendCancellableCoroutine { cont ->
                val done = AtomicBoolean(false)
                fun finish(socket: WebSocket, outcome: Outcome) {
                    if (!done.compareAndSet(false, true)) return
                    socket.close(CLOSE_NORMAL, "test finished")
                    cont.resume(outcome)
                }
                val socket = client.newWebSocket(
                    request,
                    object : WebSocketListener() {
                        override fun onMessage(webSocket: WebSocket, text: String) {
                            val message = Protocol.parse(text)
                            if (message is RelayMessage.Welcome) finish(webSocket, Outcome.Welcome(message.server, message.protocol))
                        }

                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            finish(webSocket, Outcome.Failed("the relay closed the connection (code $code)"))
                        }

                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                            val status = response?.code
                            response?.close()
                            val outcome = if (status == HTTP_UNAUTHORIZED) {
                                Outcome.Unauthorized
                            } else {
                                Outcome.Failed(socketFailureReason(t, status) ?: t.javaClass.simpleName)
                            }
                            finish(webSocket, outcome)
                        }
                    },
                )
                cont.invokeOnCancellation { socket.cancel() }
            }
        } finally {
            client.dispatcher.executorService.shutdown()
            client.connectionPool.evictAll()
        }
    }

    private companion object {
        const val TIMEOUT_MS = 10_000L
        const val CLOSE_NORMAL = 1000
        const val HTTP_UNAUTHORIZED = 401
    }
}
