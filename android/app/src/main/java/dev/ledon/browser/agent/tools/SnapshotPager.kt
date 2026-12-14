package dev.ledon.browser.agent.tools

/** Builds the `read_page` text: header, then the snapshot body sliced to [offset, offset+maxChars). */
object SnapshotPager {
    data class Slice(val text: String, val start: Int, val end: Int, val total: Int) {
        val truncated: Boolean get() = end < total
    }

    /** Slices [body] without splitting a UTF-16 surrogate pair at either edge. */
    fun slice(body: String, offset: Int, maxChars: Int): Slice {
        require(offset >= 0 && maxChars > 0) { "offset must be >= 0 and maxChars > 0" }
        val total = body.length
        if (offset >= total) return Slice("", offset, offset, total)
        var start = offset
        if (start > 0 && body[start].isLowSurrogate() && body[start - 1].isHighSurrogate()) start -= 1
        var end = minOf(total, start + maxChars)
        if (end in (start + 2)..<total && body[end - 1].isHighSurrogate()) end -= 1
        return Slice(body.substring(start, end), start, end, total)
    }

    fun header(
        title: String,
        url: String,
        viewportWidth: Int,
        viewportHeight: Int,
        scrollY: Int,
        scrollHeight: Int,
        refCount: Int,
    ): String =
        "Page: ${ResultText.titleOrUntitled(title)} — ${ResultLimits.url(url)}\n" +
            "Viewport: ${viewportWidth}×$viewportHeight CSS px · scroll y $scrollY of $scrollHeight · " +
            ResultText.plural(refCount, "ref") + "\n---"

    fun page(header: String, body: String, offset: Int, maxChars: Int): String {
        val slice = slice(body, offset, maxChars)
        val out = StringBuilder(header).append('\n')
        when {
            slice.total == 0 -> out.append("(no readable content)")
            offset >= slice.total ->
                out.append("…[offset $offset is past the end; the snapshot has ${slice.total} chars]")
            else -> {
                out.append(slice.text)
                if (slice.truncated) {
                    out.append("\n…[truncated: showed chars ${slice.start}–${slice.end} of ${slice.total}; ")
                        .append("call read_page with offset=${slice.end} for more]")
                }
            }
        }
        return out.toString()
    }
}
