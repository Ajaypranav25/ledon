package dev.ledon.browser.agent.tools

import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener

/** The section 3 calling convention: builds the wrapper and decodes `evaluateJavascript` results. */
object PageScriptCodec {
    sealed interface Decoded {
        /** The method returned; [value] is a JSONObject, String, Number, Boolean or JSONObject.NULL. */
        data class Value(val value: Any?) : Decoded

        /** The method threw; [message] is the error's message. */
        data class Thrown(val message: String) : Decoded

        /** `null` came back: the frame was not ready (or the script did not compile). */
        data object NotReady : Decoded

        /** The wrapper's envelope could not be read: a failure of the wrapper, not of the method. */
        data object Broken : Decoded
    }

    /**
     * A page-script error mapped to a protocol code. [insertFailed] marks `insert_failed:`, which
     * type_text answers by typing natively; everywhere else it stands for [code] `not_editable`.
     */
    data class Classified(val code: String, val message: String, val insertFailed: Boolean = false)

    private val PREFIX = Regex("^([a-z_]+):\\s*(.*)$", RegexOption.DOT_MATCHES_ALL)
    private val KNOWN_CODES = setOf(ErrorCode.STALE_REF, ErrorCode.NOT_EDITABLE, ErrorCode.BAD_ARGS)
    private const val INSERT_FAILED = "insert_failed"

    fun wrap(source: String, method: String, arg: JSONObject): String = buildString(source.length + 256) {
        append("(function () {\n")
        append(source)
        append("\ntry { return JSON.stringify({ ok: true, value: LEDON.")
        append(method).append('(').append(arg.toString()).append(") }); }\n")
        append("catch (e) { return JSON.stringify({ ok: false, error: String((e && e.message) || e) }); }\n")
        append("})()")
    }

    /** Decodes twice: the JSON string literal from evaluateJavascript, then the envelope inside. */
    fun decode(raw: String?): Decoded {
        if (raw == null) return Decoded.NotReady
        val outer = try {
            JSONTokener(raw).nextValue()
        } catch (e: JSONException) {
            return Decoded.Broken
        }
        val inner = outer as? String ?: return Decoded.NotReady
        val envelope = try {
            JSONObject(inner)
        } catch (e: JSONException) {
            return Decoded.Broken
        }
        return when (envelope.opt("ok")) {
            true -> Decoded.Value(envelope.opt("value"))
            false -> Decoded.Thrown(envelope.opt("error") as? String ?: "page script error")
            else -> Decoded.Broken
        }
    }

    /**
     * Page-script errors that map to a protocol code start with it ("stale_ref: …", "not_editable: …",
     * "bad_args: …"); "insert_failed: …" asks for native typing; any other error is `js_error`.
     */
    fun classify(message: String): Classified {
        val match = PREFIX.find(message) ?: return Classified(ErrorCode.JS_ERROR, message)
        val prefix = match.groupValues[1]
        val detail = match.groupValues[2]
        return when (prefix) {
            INSERT_FAILED -> Classified(ErrorCode.NOT_EDITABLE, detail, insertFailed = true)
            in KNOWN_CODES -> Classified(prefix, detail)
            else -> Classified(ErrorCode.JS_ERROR, message)
        }
    }
}
