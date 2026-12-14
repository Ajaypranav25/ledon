package dev.ledon.browser.agent.tools

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ResultTextTest {
    @Test
    fun `page line`() {
        assertEquals("Tab #3 · Example Domain · https://example.com/", ResultText.pageLine(3, "Example Domain", "https://example.com/", false))
        assertEquals("Tab #1 · (untitled) · about:blank · loading", ResultText.pageLine(1, "  ", "about:blank", true))
    }

    @Test
    fun `tab list lines mark the active tab`() {
        assertEquals("* #3 · Example · https://example.com/", ResultText.tabListLine(3, "Example", "https://example.com/", true))
        assertEquals("  #4 · (untitled) · about:blank", ResultText.tabListLine(4, "", "about:blank", false))
    }

    @Test
    fun `notes are appended one per line`() {
        assertEquals("Clicked x", ResultText.withNotes("Clicked x", emptyList()))
        assertEquals(
            "Clicked x\nNotes: a\nNotes: b",
            ResultText.withNotes("Clicked x", listOf("a", "b")),
        )
    }

    @Test
    fun `numbers`() {
        assertEquals("2.3", ResultText.seconds(2_300))
        assertEquals("3", ResultText.seconds(3_000))
        assertEquals("0.5", ResultText.number(0.5))
        assertEquals("10", ResultText.number(10.0))
        assertEquals("1.84", ResultText.decimal2(1.8379))
        assertEquals("3", ResultText.decimal2(3.0))
        assertEquals("2.5", ResultText.decimal2(2.5))
        assertEquals("10", ResultText.decimal2(10.0))
        assertEquals("0.68", ResultText.decimal2(0.680414))
    }

    @Test
    fun `quotes collapse whitespace and shorten`() {
        assertEquals("\"Sign in\"", ResultText.quote("  Sign\n  in "))
        assertEquals("\"say \\\"hi\\\"\"", ResultText.quote("say \"hi\""))
        val long = ResultText.quote("x".repeat(200))
        assertTrue(long.length <= 82)
        assertTrue(long.endsWith("…\""))
    }

    @Test
    fun `banner form uses typographic quotes`() {
        assertEquals("link “Sign in”", ResultText.forBanner("link \"Sign in\""))
        assertEquals("the page", ResultText.forBanner("the page"))
    }

    @Test
    fun `plurals`() {
        assertEquals("1 character", ResultText.plural(1, "character"))
        assertEquals("14 characters", ResultText.plural(14, "character"))
        assertEquals("0 refs", ResultText.plural(0, "ref"))
    }
}
