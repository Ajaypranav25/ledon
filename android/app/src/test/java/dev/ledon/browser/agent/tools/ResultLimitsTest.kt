package dev.ledon.browser.agent.tools

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ResultLimitsTest {
    @Test
    fun `short text is unchanged`() {
        assertEquals("abc", ResultLimits.shorten("abc", 3))
        assertEquals("", ResultLimits.shorten("", 1))
    }

    @Test
    fun `long text is cut with an ellipsis to exactly max chars`() {
        val cut = ResultLimits.shorten("abcdefghij", 5)
        assertEquals("abcd…", cut)
        assertEquals(5, cut.length)
    }

    @Test
    fun `cuts never split a surrogate pair`() {
        val emoji = "😀" // one code point, two chars
        val cut = ResultLimits.shorten("ab$emoji$emoji", 4)
        assertEquals("ab…", cut)
        assertTrue(cut.none { Character.isSurrogate(it) })
    }

    @Test
    fun `page lines cap huge titles and urls`() {
        val url = "https://example.com/?q=" + "x".repeat(100_000)
        val line = ResultText.pageLine(1, "t".repeat(10_000), url, loading = true)
        assertTrue(line.length < ResultLimits.MAX_TITLE_CHARS + ResultLimits.MAX_URL_CHARS + 40)
        assertTrue(line.endsWith("… · loading"))
        assertTrue(line.startsWith("Tab #1 · ttt"))
        val listed = ResultText.tabListLine(2, "", url, active = false)
        assertTrue(listed.startsWith("  #2 · (untitled) · https://example.com/?q=xxx"))
        assertEquals(ResultLimits.MAX_URL_CHARS, listed.substringAfter("(untitled) · ").length)
    }

    @Test
    fun `whole texts get a trailer when over the cap`() {
        assertEquals("hello", ResultLimits.text("hello", 10))
        val cut = ResultLimits.text("x".repeat(500), 100)
        assertEquals(100, cut.length)
        assertTrue(cut.endsWith("\n…[result cut to 100 chars]"))
    }

    @Test
    fun `errors are capped before and after their notes`() {
        val message = ResultLimits.error("boom: " + "y".repeat(10_000), listOf("alert(\"hi\") was dismissed."))
        assertTrue(message.length <= ResultLimits.MAX_ERROR_WITH_NOTES_CHARS)
        assertTrue(message.endsWith("\nNotes: alert(\"hi\") was dismissed."))
        assertEquals(ResultLimits.MAX_ERROR_CHARS, message.substringBefore("\nNotes:").length)

        val many = ResultLimits.error("short", List(50) { "note $it " + "z".repeat(900) })
        assertEquals(ResultLimits.MAX_ERROR_WITH_NOTES_CHARS, many.length)
        assertTrue(many.startsWith("short\nNotes: note 0"))
    }

    @Test
    fun `notes are capped`() {
        assertEquals(ResultLimits.MAX_NOTE_CHARS, ResultLimits.note("n".repeat(5_000)).length)
        assertEquals("A download started.", ResultLimits.note("A download started."))
    }
}
