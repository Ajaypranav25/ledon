package dev.ledon.browser.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingLinkTest {
    @Test
    fun `valid link with an encoded relay URL and a base64 token`() {
        val result = PairingLink.parse("ledon://pair?relay=https%3A%2F%2Frelay.example.com%2Fmcp&token=ab+cd%2F%3D")
        assertEquals(PairingLink.Result.Ok("https://relay.example.com/mcp", "ab+cd/=", "relay.example.com"), result)
    }

    @Test
    fun `unencoded values and parameter order do not matter`() {
        val result = PairingLink.parse("ledon://pair?token=t0k3n&relay=https://relay.example.com")
        assertEquals(PairingLink.Result.Ok("https://relay.example.com", "t0k3n", "relay.example.com"), result)
    }

    @Test
    fun `loopback relay over http is allowed only when loopback is allowed`() {
        val link = "ledon://pair?relay=http%3A%2F%2Flocalhost%3A8787&token=dev"
        assertEquals("localhost", (PairingLink.parse(link) as PairingLink.Result.Ok).host)
        assertTrue(PairingLink.parse(link, allowLoopback = false) is PairingLink.Result.Invalid)
    }

    @Test
    fun `plain http to the emulator host is refused, since 10_0_2_2 is a LAN address on phones`() {
        assertTrue(PairingLink.parse("ledon://pair?relay=http%3A%2F%2F10.0.2.2%3A8787&token=dev") is PairingLink.Result.Invalid)
    }

    @Test
    fun `display origin keeps scheme and port and drops the path`() {
        assertEquals("https://relay.example.com", PairingLink.displayOrigin("https://Relay.Example.com/mcp"))
        assertEquals("https://relay.example.com:8443", PairingLink.displayOrigin("relay.example.com:8443/mcp"))
        assertEquals("http://localhost:8787", PairingLink.displayOrigin("http://localhost:8787"))
    }

    @Test
    fun `invalid links are rejected`() {
        val links = listOf(
            "https://relay.example.com",
            "ledon://pair",
            "ledon://pair?relay=https%3A%2F%2Frelay.example.com",
            "ledon://pair?relay=https%3A%2F%2Frelay.example.com&token=",
            "ledon://pair?token=abc",
            "ledon://pair?relay=http%3A%2F%2Frelay.example.com&token=abc",
            "ledon://pair?relay=https%3A%2F%2Frelay.example.com&token=a%20b",
        )
        for (link in links) assertTrue(link, PairingLink.parse(link) is PairingLink.Result.Invalid)
    }

    @Test
    fun `percent decoding is UTF-8 and keeps plus signs and malformed escapes`() {
        assertEquals("✓ ok", PairingLink.percentDecode("%E2%9C%93%20ok"))
        assertEquals("a+b", PairingLink.percentDecode("a+b"))
        assertEquals("100%zz%", PairingLink.percentDecode("100%zz%"))
    }
}
