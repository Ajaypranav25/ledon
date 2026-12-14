package dev.ledon.browser.agent.tools

import dev.ledon.browser.agent.ToolOutcome
import dev.ledon.browser.browser.Tab
import kotlinx.coroutines.delay
import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener
import kotlin.random.Random

/**
 * run_javascript: runs `(async () => { <script> })()` in the main frame. evaluateJavascript does
 * not await promises, so the outcome is parked on a randomly named, non-enumerable window
 * property and polled until it appears.
 */
internal object JsRunner {
    const val MAX_RESULT_CHARS = 20_000
    private const val POLL_MS = 100L
    private const val RETRY_DELAY_MS = 300L

    suspend fun run(c: ToolContext): ToolOutcome {
        if (!c.app.prefs.allowRunJavascript) {
            throw ToolException(
                ErrorCode.JS_DISABLED,
                "run_javascript is off on this phone (it is off by default). Use read_page, click, type_text " +
                    "and the other tools instead, or ask the person to turn on Ledon → Settings → Allow run_javascript.",
            )
        }
        val script = c.args.requireString("script")
        val tab = c.activeTab()
        c.action("Claude: running JavaScript…")
        val key = "__ledon_js_" + Random.nextLong().toULong().toString(16)
        start(tab, key, script)
        while (true) {
            delay(POLL_MS)
            when (val state = decodeString(PageScript.evaluate(tab.webView, pollScript(key)))) {
                null, "pending" -> if (c.remainingMs() < POLL_MS + 300) {
                    throw ToolException(ErrorCode.TIMEOUT, "The script was still running when time ran out; its result was dropped.")
                }
                "missing" -> throw ToolException(ErrorCode.JS_ERROR, "The page navigated away before the script finished.")
                else -> return finish(state)
            }
        }
    }

    private suspend fun start(tab: Tab, key: String, script: String) {
        val starter = starterScript(key, script)
        var state = decodeString(PageScript.evaluate(tab.webView, starter))
        if (state == null) {
            delay(RETRY_DELAY_MS)
            state = decodeString(PageScript.evaluate(tab.webView, starter))
        }
        when (state) {
            "started" -> return
            "no_holder" -> throw ToolException(ErrorCode.INTERNAL, "The page did not let Ledon store the script's result.")
            else -> throw diagnoseNotRun(tab, script)
        }
    }

    /** A null result means the wrapper did not run: usually a syntax error in [script]. */
    private suspend fun diagnoseNotRun(tab: Tab, script: String): ToolException {
        val probe = "(function () { try { new (Object.getPrototypeOf(async function () {}).constructor)(" +
            JSONObject.quote(script) + "); return 'ok'; } catch (e) { return String((e && e.name) || 'Error') + ': ' + " +
            "String((e && e.message) || e); } })()"
        val verdict = decodeString(PageScript.evaluate(tab.webView, probe))
        return when {
            verdict == null || verdict == "ok" ->
                ToolException(ErrorCode.INTERNAL, "The page did not run the script (it may still be loading). Try again.")
            verdict.startsWith("EvalError") -> ToolException(
                ErrorCode.JS_ERROR,
                "The script did not run. It may have a syntax error (this page's Content-Security-Policy stops Ledon from checking).",
            )
            else -> ToolException(ErrorCode.JS_ERROR, verdict)
        }
    }

    private fun finish(stateJson: String): ToolOutcome {
        val state = try {
            JSONObject(stateJson)
        } catch (e: JSONException) {
            throw ToolException(ErrorCode.INTERNAL, "Unreadable result from the script.")
        }
        if (state.opt("ok") != true) throw ToolException(ErrorCode.JS_ERROR, state.str("error") ?: "The script failed.")
        if (state.opt("undef") == true) return ToolOutcome.Success("undefined")
        val value = state.str("value") ?: "null"
        // The page already cut the value to MAX_RESULT_CHARS; `length` is the full length.
        val total = state.num("length")?.toInt()?.coerceAtLeast(value.length) ?: value.length
        return ToolOutcome.Success(truncate(value, total))
    }

    /** [value] cut to [MAX_RESULT_CHARS] (never inside a surrogate pair), with a trailer when [total] is longer. */
    internal fun truncate(value: String, total: Int = value.length): String {
        if (total <= MAX_RESULT_CHARS && value.length == total) return value
        var end = minOf(value.length, MAX_RESULT_CHARS)
        if (end in 1 until value.length && value[end - 1].isHighSurrogate()) end--
        if (end == value.length && value.isNotEmpty() && value[end - 1].isHighSurrogate()) end--
        return value.substring(0, end) + "\n…[truncated: showed $end of $total chars]"
    }

    internal fun starterScript(key: String, script: String): String = buildString(script.length + 900) {
        append("(function () {\n")
        append("  var k = ").append(JSONObject.quote(key)).append(";\n")
        append("  try { Object.defineProperty(window, k, { value: { done: false }, configurable: true, writable: true, enumerable: false }); }\n")
        append("  catch (e) { return 'no_holder'; }\n")
        // Values and messages are cut in the page, so a huge result never crosses into the app whole.
        append("  var max = ").append(MAX_RESULT_CHARS).append(";\n")
        append("  function cut(s, n) { var c = s.length > n ? s.slice(0, n) : s; ")
        append("return c.length < s.length && /[\\uD800-\\uDBFF]$/.test(c) ? c.slice(0, -1) : c; }\n")
        append("  function fail(e) {\n")
        append("    var msg = (e && e.name && e.message) ? e.name + ': ' + e.message : String((e && e.message) || e);\n")
        append("    window[k] = { done: true, ok: false, error: cut(String(msg), ").append(ResultLimits.MAX_ERROR_CHARS).append(") };\n")
        append("  }\n")
        append("  try {\n")
        append("    (async () => {\n")
        append(script)
        append("\n    })().then(function (v) {\n")
        append("      var s;\n")
        append("      try { s = JSON.stringify(v); } catch (e) { fail(new Error('the result is not JSON-serializable: ' + ((e && e.message) || e))); return; }\n")
        append("      window[k] = s === undefined ? { done: true, ok: true, undef: true, value: null, length: 0 }\n")
        append("        : { done: true, ok: true, undef: false, value: cut(s, max), length: s.length };\n")
        append("    }, fail);\n")
        append("  } catch (e) { fail(e); }\n")
        append("  return 'started';\n")
        append("})()")
    }

    private fun pollScript(key: String): String {
        val k = JSONObject.quote(key)
        return "(function () { var k = $k; if (!Object.prototype.hasOwnProperty.call(window, k)) return 'missing'; " +
            "var r = window[k]; if (!r || !r.done) return 'pending'; delete window[k]; return JSON.stringify(r); })()"
    }

    private fun decodeString(raw: String?): String? {
        if (raw == null) return null
        return try {
            JSONTokener(raw).nextValue() as? String
        } catch (e: JSONException) {
            null
        }
    }
}
