package dev.ledon.browser.agent.tools

import android.content.res.AssetManager
import android.webkit.WebView
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.IOException
import kotlin.coroutines.resume

/**
 * Runs methods of `assets/ledon-agent.js` in a tab's main frame using the PROTOCOL.md section 3
 * calling convention. The script is loaded once and re-sent with every call.
 */
class PageScript(private val assets: AssetManager) {
    private var source: String? = null

    private fun source(): String = source ?: try {
        assets.open(ASSET).bufferedReader().use { it.readText() }
    } catch (e: IOException) {
        throw ToolException(ErrorCode.INTERNAL, "The page script ($ASSET) is missing from this build of Ledon.")
    }.also { source = it }

    /**
     * Calls `LEDON.[method]([arg])` and returns its value. A thrown "code: message" error becomes a
     * [ToolException] with that code, `insert_failed:` an [InsertFailedException], and any other
     * thrown error `js_error`. A failure of the wrapper itself is `internal`.
     */
    suspend fun call(webView: WebView, method: String, arg: JSONObject = JSONObject()): Any? {
        val script = PageScriptCodec.wrap(source(), method, arg)
        var decoded = PageScriptCodec.decode(evaluate(webView, script))
        if (decoded is PageScriptCodec.Decoded.NotReady) {
            delay(RETRY_DELAY_MS)
            decoded = PageScriptCodec.decode(evaluate(webView, script))
        }
        return when (decoded) {
            is PageScriptCodec.Decoded.Value -> decoded.value
            is PageScriptCodec.Decoded.Thrown -> throw scriptError(decoded.message)
            PageScriptCodec.Decoded.Broken -> throw ToolException(
                ErrorCode.INTERNAL,
                "Unreadable result from Ledon's page script ($method).",
            )
            PageScriptCodec.Decoded.NotReady -> throw ToolException(
                ErrorCode.INTERNAL,
                "The page did not run Ledon's page script (it may still be loading). Try again.",
            )
        }
    }

    /** Like [call] for methods that return an object. */
    suspend fun obj(webView: WebView, method: String, arg: JSONObject = JSONObject()): JSONObject =
        call(webView, method, arg) as? JSONObject
            ?: throw ToolException(ErrorCode.INTERNAL, "Unexpected result from the page script ($method).")

    private fun scriptError(message: String): ToolException {
        val classified = PageScriptCodec.classify(message)
        return if (classified.insertFailed) {
            InsertFailedException(classified.message)
        } else {
            ToolException(classified.code, classified.message)
        }
    }

    private class Raw(val text: String?)

    companion object {
        const val ASSET = "ledon-agent.js"
        private const val RETRY_DELAY_MS = 300L
        private const val EVAL_TIMEOUT_MS = 10_000L

        /** evaluateJavascript as a suspend call; must run on the main thread. */
        suspend fun evaluate(webView: WebView, script: String): String? {
            val raw = withTimeoutOrNull(EVAL_TIMEOUT_MS) {
                suspendCancellableCoroutine<Raw> { cont ->
                    webView.evaluateJavascript(script) { result -> if (cont.isActive) cont.resume(Raw(result)) }
                }
            } ?: throw ToolException(ErrorCode.TIMEOUT, "The page did not respond within 10 s (a script may be blocking it).")
            return raw.text
        }
    }
}
