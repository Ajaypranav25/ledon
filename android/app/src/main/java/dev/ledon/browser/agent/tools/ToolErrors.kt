package dev.ledon.browser.agent.tools

import org.json.JSONObject

/** Error codes the phone sends in `result.error.code` (PROTOCOL.md section 1). */
object ErrorCode {
    const val BAD_ARGS = "bad_args"
    const val NO_TAB = "no_tab"
    const val NO_SUCH_TAB = "no_such_tab"
    const val STALE_REF = "stale_ref"
    const val NOT_EDITABLE = "not_editable"
    const val NO_HISTORY = "no_history"
    const val NAVIGATION_FAILED = "navigation_failed"
    const val TIMEOUT = "timeout"
    const val JS_ERROR = "js_error"
    const val JS_DISABLED = "js_disabled"
    const val UNSUPPORTED = "unsupported"
    const val INTERNAL = "internal"
}

/** A tool failure; becomes `{ ok: false, error: { code, message } }`. */
open class ToolException(val code: String, message: String) : Exception(message)

/**
 * The page script's `insert_failed:` error: a rich editor ignored scripted input. type_text then
 * types with native key events; anywhere else it is reported as `not_editable` (PROTOCOL.md section 3).
 */
class InsertFailedException(message: String) : ToolException(ErrorCode.NOT_EDITABLE, message)

fun badArgs(message: String) = ToolException(ErrorCode.BAD_ARGS, message)

fun staleRef(ref: String) = ToolException(
    ErrorCode.STALE_REF,
    "No element $ref on this page. The page changed; call read_page again.",
)

/** Typed, validating access to a call's `args`: the phone re-validates what the relay sent. */
class Args(private val obj: JSONObject) {
    fun has(key: String): Boolean = obj.has(key) && !obj.isNull(key)

    fun string(key: String): String? {
        if (!has(key)) return null
        return obj.opt(key) as? String ?: throw badArgs("$key must be a string")
    }

    fun requireString(key: String): String = string(key) ?: throw badArgs("$key is required")

    fun bool(key: String, default: Boolean): Boolean {
        if (!has(key)) return default
        return obj.opt(key) as? Boolean ?: throw badArgs("$key must be true or false")
    }

    fun number(key: String): Double? {
        if (!has(key)) return null
        val value = (obj.opt(key) as? Number)?.toDouble() ?: throw badArgs("$key must be a number")
        if (!value.isFinite()) throw badArgs("$key must be a finite number")
        return value
    }

    fun number(key: String, default: Double, range: ClosedFloatingPointRange<Double>): Double {
        val value = number(key) ?: return default
        if (value !in range) {
            throw badArgs("$key must be between ${ResultText.number(range.start)} and ${ResultText.number(range.endInclusive)}")
        }
        return value
    }

    fun int(key: String): Int? {
        val value = number(key) ?: return null
        if (value % 1.0 != 0.0 || value < Int.MIN_VALUE || value > Int.MAX_VALUE) {
            throw badArgs("$key must be a whole number")
        }
        return value.toInt()
    }

    fun int(key: String, default: Int, range: IntRange): Int {
        val value = int(key) ?: return default
        if (value !in range) {
            val upper = if (range.last == Int.MAX_VALUE) "" else " and at most ${range.last}"
            throw badArgs("$key must be at least ${range.first}$upper")
        }
        return value
    }
}

/** Lenient readers for page-script results (numbers may be ints or doubles, fields may be absent). */
internal fun JSONObject.num(key: String): Double? =
    (opt(key) as? Number)?.toDouble()?.takeIf { it.isFinite() }

internal fun JSONObject.px(key: String): Int = num(key)?.let { Math.round(it).toInt() } ?: 0

internal fun JSONObject.str(key: String): String? = opt(key) as? String

internal fun JSONObject.flag(key: String): Boolean = opt(key) as? Boolean ?: false
