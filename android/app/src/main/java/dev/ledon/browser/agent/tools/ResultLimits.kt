package dev.ledon.browser.agent.tools

/**
 * Size caps for result texts. Page titles, URLs and script errors come from pages and can be
 * megabytes long; a result frame must stay far below the relay's 16 MiB frame limit (PROTOCOL.md
 * section 1), which is also the most OkHttp queues before it closes the socket.
 */
object ResultLimits {
    const val MAX_TITLE_CHARS = 200
    const val MAX_URL_CHARS = 2_048
    const val MAX_NOTE_CHARS = 1_000

    /** An error message before its notes. The relay shows at most 4000 chars of a message. */
    const val MAX_ERROR_CHARS = 2_000
    const val MAX_ERROR_WITH_NOTES_CHARS = 4_000

    /** Backstop for a whole result text: even at 6 bytes per char of JSON it stays under 16 MiB. */
    const val MAX_TEXT_CHARS = 1_000_000

    private const val ELLIPSIS = "…"

    /** [text] cut to at most [max] chars, ending in "…" when cut; never splits a surrogate pair. */
    fun shorten(text: String, max: Int): String {
        require(max >= 1) { "max must be at least 1" }
        if (text.length <= max) return text
        return cutAt(text, max - ELLIPSIS.length) + ELLIPSIS
    }

    fun title(title: String): String = shorten(title, MAX_TITLE_CHARS)

    fun url(url: String): String = shorten(url, MAX_URL_CHARS)

    fun note(note: String): String = shorten(note, MAX_NOTE_CHARS)

    /** A whole success text, cut with a trailer if it is over [MAX_TEXT_CHARS]. */
    fun text(text: String, max: Int = MAX_TEXT_CHARS): String {
        if (text.length <= max) return text
        val trailer = "\n…[result cut to $max chars]"
        return cutAt(text, (max - trailer.length).coerceAtLeast(0)) + trailer
    }

    /** An error message with its `Notes:` lines, each part capped. */
    fun error(message: String, notes: List<String>): String =
        shorten(ResultText.withNotes(shorten(message, MAX_ERROR_CHARS), notes), MAX_ERROR_WITH_NOTES_CHARS)

    private fun cutAt(text: String, end: Int): String {
        var cut = end.coerceIn(0, text.length)
        if (cut in 1 until text.length && Character.isHighSurrogate(text[cut - 1]) && Character.isLowSurrogate(text[cut])) {
            cut--
        }
        return text.substring(0, cut)
    }
}
