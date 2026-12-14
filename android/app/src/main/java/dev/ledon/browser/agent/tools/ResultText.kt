package dev.ledon.browser.agent.tools

import java.util.Locale
import kotlin.math.roundToLong

/** Formatting shared by tool result texts (PROTOCOL.md section 2). */
object ResultText {
    const val UNTITLED = "(untitled)"

    /** `Tab #3 · Example Domain · https://example.com/`, plus ` · loading` while loading. */
    fun pageLine(tabId: Int, title: String, url: String, loading: Boolean): String {
        val line = "Tab #$tabId · ${titleOrUntitled(title)} · ${ResultLimits.url(url)}"
        return if (loading) "$line · loading" else line
    }

    /** One `list_tabs` line: `* #3 · Example Domain · https://example.com/`. */
    fun tabListLine(tabId: Int, title: String, url: String, active: Boolean): String =
        (if (active) "* " else "  ") + "#$tabId · ${titleOrUntitled(title)} · ${ResultLimits.url(url)}"

    /** The trimmed title, shortened, or `(untitled)`. */
    fun titleOrUntitled(title: String): String = ResultLimits.title(title.trim()).ifEmpty { UNTITLED }

    /** Appends one `Notes: …` line per note. */
    fun withNotes(text: String, notes: List<String>): String =
        if (notes.isEmpty()) text else text + notes.joinToString(separator = "\n", prefix = "\n") { "Notes: $it" }

    /** 2300 ms → "2.3", 3000 ms → "3". */
    fun seconds(ms: Long): String = number(ms / 1000.0)

    /** At most one decimal and no trailing ".0": 0.5 → "0.5", 10.0 → "10". */
    fun number(value: Double): String {
        val rounded = (value * 10).roundToLong() / 10.0
        return if (rounded % 1.0 == 0.0) rounded.toLong().toString() else String.format(Locale.US, "%.1f", rounded)
    }

    /** Two decimals with trailing zeros trimmed: 2.625 → "2.63", 3.0 → "3". */
    fun decimal2(value: Double): String =
        String.format(Locale.US, "%.2f", value).trimEnd('0').trimEnd('.')

    /** Quotes page text for a result line: whitespace collapsed, shortened, quotes escaped. */
    fun quote(text: String, max: Int = 80): String {
        val collapsed = text.replace(WHITESPACE, " ").trim()
        val short = if (collapsed.length > max) collapsed.take(max - 1) + "…" else collapsed
        return "\"" + short.replace("\"", "\\\"") + "\""
    }

    /** Banner form of a page-script description: `link "Sign in"` → `link “Sign in”`. */
    fun forBanner(description: String): String {
        val first = description.indexOf('"')
        val last = description.lastIndexOf('"')
        if (first < 0 || last <= first) return description
        return description.substring(0, first) + "“" + description.substring(first + 1, last) + "”" +
            description.substring(last + 1)
    }

    fun plural(count: Int, singular: String, plural: String = singular + "s"): String =
        "$count ${if (count == 1) singular else plural}"

    private val WHITESPACE = Regex("\\s+")
}
