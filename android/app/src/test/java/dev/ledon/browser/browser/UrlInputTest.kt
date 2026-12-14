package dev.ledon.browser.browser

import org.junit.Assert.assertEquals
import org.junit.Test

class UrlInputTest {
    private fun normalize(input: String, engine: SearchEngine = SearchEngine.DUCKDUCKGO) = UrlInput.normalize(input, engine)

    private fun assertLoads(input: String, expected: String) =
        assertEquals(UrlInputResult.Load(expected, isSearch = false), normalize(input))

    private fun assertSearch(input: String, expected: String, engine: SearchEngine = SearchEngine.DUCKDUCKGO) =
        assertEquals(UrlInputResult.Load(expected, isSearch = true), normalize(input, engine))

    private fun assertRejected(input: String, scheme: String) =
        assertEquals(UrlInputResult.Rejected(scheme), normalize(input))

    @Test
    fun `http and https URLs are used as is`() {
        assertLoads("https://example.com/a?b=c#d", "https://example.com/a?b=c#d")
        assertLoads("http://neverssl.com", "http://neverssl.com")
        assertLoads("  HTTPS://Example.com/  ", "HTTPS://Example.com/")
    }

    @Test
    fun `bare hosts get https`() {
        assertLoads("example.com", "https://example.com")
        assertLoads("news.ycombinator.com/item?id=1", "https://news.ycombinator.com/item?id=1")
        assertLoads("example.com:8443/path", "https://example.com:8443/path")
        assertLoads("8.8.8.8", "https://8.8.8.8")
        assertLoads("münchen.de", "https://münchen.de")
        assertLoads("xn--mnchen-3ya.de", "https://xn--mnchen-3ya.de")
    }

    @Test
    fun `local hosts get http`() {
        assertLoads("localhost", "http://localhost")
        assertLoads("localhost:8080", "http://localhost:8080")
        assertLoads("localhost:3000/app", "http://localhost:3000/app")
        assertLoads("10.0.2.2:8787/mcp", "http://10.0.2.2:8787/mcp")
        assertLoads("127.0.0.1", "http://127.0.0.1")
        assertLoads("192.168.1.20", "http://192.168.1.20")
        assertLoads("172.16.0.5:8000", "http://172.16.0.5:8000")
        assertLoads("[::1]:3000", "http://[::1]:3000")
    }

    @Test
    fun `about blank is allowed in any case`() {
        assertLoads("about:blank", "about:blank")
        assertLoads("ABOUT:BLANK", "about:blank")
    }

    @Test
    fun `other schemes are rejected`() {
        assertRejected("javascript:alert(1)", "javascript")
        assertRejected("JavaScript:void(0)", "javascript")
        assertRejected("file:///sdcard/secret.txt", "file")
        assertRejected("content://media/external/images/1", "content")
        assertRejected("intent://scan/#Intent;scheme=zxing;end", "intent")
        assertRejected("data:text/html,<h1>hi</h1>", "data")
        assertRejected("chrome://settings", "chrome")
        assertRejected("about:config", "about")
        assertRejected("tel:123", "tel")
        assertRejected("mailto:someone@example.com", "mailto")
    }

    @Test
    fun `everything else becomes a search`() {
        assertSearch("how to cook rice", "https://duckduckgo.com/?q=how+to+cook+rice")
        assertSearch("kotlin", "https://duckduckgo.com/?q=kotlin")
        assertSearch("c++ & java?", "https://duckduckgo.com/?q=c%2B%2B+%26+java%3F")
        assertSearch("example.com is down", "https://duckduckgo.com/?q=example.com+is+down")
        assertSearch("999.1.1.1", "https://duckduckgo.com/?q=999.1.1.1")
        assertSearch("what is 2+2", "https://duckduckgo.com/?q=what+is+2%2B2")
    }

    @Test
    fun `search uses the configured engine`() {
        assertSearch("weather", "https://www.google.com/search?q=weather", SearchEngine.GOOGLE)
        assertSearch("weather", "https://www.bing.com/search?q=weather", SearchEngine.BING)
        assertSearch("weather", "https://search.brave.com/search?q=weather", SearchEngine.BRAVE)
    }

    @Test
    fun `blank input is empty`() {
        assertEquals(UrlInputResult.Empty, normalize(""))
        assertEquals(UrlInputResult.Empty, normalize("   \n"))
    }

    @Test
    fun `unknown search engine id falls back to DuckDuckGo`() {
        assertEquals(SearchEngine.DUCKDUCKGO, SearchEngine.fromId("altavista"))
        assertEquals(SearchEngine.DUCKDUCKGO, SearchEngine.fromId(null))
        assertEquals(SearchEngine.BRAVE, SearchEngine.fromId("brave"))
    }
}
