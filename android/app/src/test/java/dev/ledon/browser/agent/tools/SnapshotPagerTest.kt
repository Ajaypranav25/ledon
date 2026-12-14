package dev.ledon.browser.agent.tools

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SnapshotPagerTest {
    private val header = SnapshotPager.header("Example Domain", "https://example.com/", 412, 915, 0, 2380, 37)
    private val body = "0123456789abcdefghijklmnopqrst" // 30 chars

    @Test
    fun `header format`() {
        assertEquals(
            "Page: Example Domain — https://example.com/\n" +
                "Viewport: 412×915 CSS px · scroll y 0 of 2380 · 37 refs\n---",
            header,
        )
        assertTrue(SnapshotPager.header("", "about:blank", 1, 1, 0, 0, 1).startsWith("Page: (untitled) — about:blank"))
        assertTrue(SnapshotPager.header("t", "u", 1, 1, 0, 0, 1).contains("· 1 ref\n"))
    }

    @Test
    fun `whole body fits`() {
        assertEquals("$header\n$body", SnapshotPager.page(header, body, 0, 12_000))
    }

    @Test
    fun `first page is truncated with a trailer`() {
        assertEquals(
            "$header\n0123456789\n…[truncated: showed chars 0–10 of 30; call read_page with offset=10 for more]",
            SnapshotPager.page(header, body, 0, 10),
        )
    }

    @Test
    fun `offset continues where the trailer said`() {
        assertEquals(
            "$header\nabcdefghij\n…[truncated: showed chars 10–20 of 30; call read_page with offset=20 for more]",
            SnapshotPager.page(header, body, 10, 10),
        )
        assertEquals("$header\nklmnopqrst", SnapshotPager.page(header, body, 20, 10))
    }

    @Test
    fun `offset past the end and empty pages`() {
        assertEquals("$header\n…[offset 50 is past the end; the snapshot has 30 chars]", SnapshotPager.page(header, body, 50, 10))
        assertEquals("$header\n(no readable content)", SnapshotPager.page(header, "", 0, 10))
    }

    @Test
    fun `slices never split a surrogate pair`() {
        val emoji = "ab😀cd" // a b 😀 c d
        val first = SnapshotPager.slice(emoji, 0, 3)
        assertEquals("ab", first.text)
        assertEquals(2, first.end)
        assertTrue(first.truncated)
        val second = SnapshotPager.slice(emoji, 3, 10)
        assertEquals("😀cd", second.text)
        assertEquals(2, second.start)
        assertFalse(second.truncated)
    }
}
