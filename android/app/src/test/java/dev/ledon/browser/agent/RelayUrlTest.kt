package dev.ledon.browser.agent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RelayUrlTest {
    private fun ok(input: String, allowInsecure: Boolean = false) =
        RelayUrl.deviceSocketUrl(input, allowInsecure) as RelayUrlResult.Ok

    @Test
    fun `https relay URL maps to wss device URL`() {
        assertEquals(RelayUrlResult.Ok("wss://relay.example.com/device", "relay.example.com"), ok("https://relay.example.com"))
    }

    @Test
    fun `trailing slash and mcp path are stripped`() {
        assertEquals("wss://x.dev/device", ok("https://x.dev/").socketUrl)
        assertEquals("wss://x.dev/device", ok("https://x.dev/mcp").socketUrl)
        assertEquals("wss://x.dev/device", ok("https://x.dev/mcp/").socketUrl)
        assertEquals("wss://x.dev/device", ok("https://x.dev/device").socketUrl)
    }

    @Test
    fun `port and path prefix are kept`() {
        assertEquals("wss://relay.example.com:8443/ledon/device", ok("https://relay.example.com:8443/ledon/mcp").socketUrl)
    }

    @Test
    fun `missing scheme means https and host is lower-cased`() {
        val result = ok("Relay.Example.com/mcp")
        assertEquals("wss://relay.example.com/device", result.socketUrl)
        assertEquals("relay.example.com", result.host)
    }

    @Test
    fun `loopback hosts may use plain http in debug and release`() {
        for (allowInsecure in listOf(true, false)) {
            assertEquals("ws://localhost:8787/device", ok("http://localhost:8787/mcp", allowInsecure).socketUrl)
            assertEquals("ws://127.0.0.1:8787/device", ok("http://127.0.0.1:8787/", allowInsecure).socketUrl)
            assertEquals("ws://[::1]:8787/device", ok("http://[::1]:8787", allowInsecure).socketUrl)
        }
    }

    @Test
    fun `the emulator host 10_0_2_2 is a LAN address on phones, so plain http needs a debug build`() {
        assertEquals("ws://10.0.2.2:8787/device", ok("http://10.0.2.2:8787", allowInsecure = true).socketUrl)
        assertTrue(RelayUrl.deviceSocketUrl("http://10.0.2.2:8787", allowInsecure = false) is RelayUrlResult.Invalid)
        assertEquals("wss://10.0.2.2:8443/device", ok("https://10.0.2.2:8443").socketUrl)
    }

    @Test
    fun `loopback relays can be refused`() {
        for (url in listOf("http://localhost:8787", "https://127.0.0.1", "http://[::1]:9")) {
            val result = RelayUrl.deviceSocketUrl(url, allowInsecure = true, allowLoopback = false)
            assertTrue(url, result is RelayUrlResult.Invalid)
        }
        assertEquals("wss://relay.example.com/device", (RelayUrl.deviceSocketUrl("https://relay.example.com", false, allowLoopback = false) as RelayUrlResult.Ok).socketUrl)
        assertTrue(RelayUrl.isLoopbackHost("LOCALHOST"))
        assertTrue(!RelayUrl.isLoopbackHost("10.0.2.2"))
    }

    @Test
    fun `other plain http hosts only in debug builds`() {
        assertEquals("ws://192.168.1.5:8787/device", ok("http://192.168.1.5:8787", allowInsecure = true).socketUrl)
        val release = RelayUrl.deviceSocketUrl("http://192.168.1.5:8787", allowInsecure = false)
        assertTrue(release is RelayUrlResult.Invalid)
        assertTrue(RelayUrl.deviceSocketUrl("http://relay.example.com", allowInsecure = false) is RelayUrlResult.Invalid)
    }

    @Test
    fun `invalid inputs are rejected with a reason`() {
        for (input in listOf("", "   ", "ftp://relay.example.com", "https://", "https://exa mple.com")) {
            val result = RelayUrl.deviceSocketUrl(input, allowInsecure = true)
            assertTrue("$input should be invalid", result is RelayUrlResult.Invalid)
            assertTrue((result as RelayUrlResult.Invalid).reason.isNotBlank())
        }
    }
}
