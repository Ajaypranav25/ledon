package dev.ledon.browser.agent

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolTest {
    @Test
    fun `parses a call`() {
        val call = Protocol.parse(
            """{"type":"call","id":"c-17","tool":"click","args":{"ref":"e12"},"timeoutMs":20000,"extra":true}""",
        ) as RelayMessage.Call
        assertEquals("c-17", call.id)
        assertEquals("click", call.tool)
        assertEquals("e12", call.args.getString("ref"))
        assertEquals(20_000L, call.timeoutMs)
    }

    @Test
    fun `call defaults missing args and timeout`() {
        val call = Protocol.parse("""{"type":"call","id":"c1","tool":"status"}""") as RelayMessage.Call
        assertEquals(0, call.args.length())
        assertEquals(Protocol.DEFAULT_TIMEOUT_MS, call.timeoutMs)
    }

    @Test
    fun `parses cancel and welcome`() {
        assertEquals(RelayMessage.Cancel("c1"), Protocol.parse("""{"type":"cancel","id":"c1"}"""))
        assertEquals(
            RelayMessage.Welcome(1, "ledon-relay/0.1.0"),
            Protocol.parse("""{"type":"welcome","protocol":1,"server":"ledon-relay/0.1.0"}"""),
        )
    }

    @Test
    fun `malformed or unknown frames are ignored`() {
        val frames = listOf(
            "",
            "not json",
            "[]",
            "42",
            """{"type":"call","tool":"click"}""",
            """{"type":"call","id":"","tool":"click"}""",
            """{"type":"call","id":7,"tool":"click"}""",
            """{"type":"cancel"}""",
            """{"type":"pong"}""",
            """{"id":"c1"}""",
        )
        for (frame in frames) assertNull(frame, Protocol.parse(frame))
    }

    @Test
    fun `hello carries the protocol version and device`() {
        val hello = JSONObject(Protocol.hello(DeviceInfo("Test phone", "Google", "GKWS6", "15", 35, "0.1.0")))
        assertEquals("hello", hello.getString("type"))
        assertEquals(1, hello.getInt("protocol"))
        val device = hello.getJSONObject("device")
        assertEquals("Test phone", device.getString("name"))
        assertEquals("Google", device.getString("manufacturer"))
        assertEquals("GKWS6", device.getString("model"))
        assertEquals("15", device.getString("android"))
        assertEquals(35, device.getInt("sdk"))
        assertEquals("0.1.0", device.getString("app"))
    }

    @Test
    fun `success result with image`() {
        val json = JSONObject(Protocol.result("c1", ToolOutcome.Success("Screenshot", ToolImage("QUJD", "image/jpeg"))))
        assertEquals("result", json.getString("type"))
        assertEquals("c1", json.getString("id"))
        assertTrue(json.getBoolean("ok"))
        assertEquals("Screenshot", json.getString("text"))
        assertEquals("QUJD", json.getJSONObject("image").getString("data"))
        assertEquals("image/jpeg", json.getJSONObject("image").getString("mimeType"))
        assertFalse(json.has("error"))
    }

    @Test
    fun `failure result`() {
        val json = JSONObject(Protocol.result("c2", ToolOutcome.Failure("stale_ref", "No element e12 on this page.")))
        assertFalse(json.getBoolean("ok"))
        assertEquals("stale_ref", json.getJSONObject("error").getString("code"))
        assertEquals("No element e12 on this page.", json.getJSONObject("error").getString("message"))
        assertFalse(json.has("text"))
    }
}
