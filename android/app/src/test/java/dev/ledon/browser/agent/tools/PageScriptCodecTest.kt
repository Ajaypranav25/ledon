package dev.ledon.browser.agent.tools

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PageScriptCodecTest {
    @Test
    fun `wrapper follows the section 3 convention`() {
        val script = PageScriptCodec.wrap("var LEDON = {};", "snapshot", JSONObject().put("mode", "full"))
        assertTrue(script.startsWith("(function () {\nvar LEDON = {};\n"))
        assertTrue(script.contains("return JSON.stringify({ ok: true, value: LEDON.snapshot({\"mode\":\"full\"}) });"))
        assertTrue(script.contains("catch (e) { return JSON.stringify({ ok: false, error: String((e && e.message) || e) }); }"))
        assertTrue(script.endsWith("})()"))
    }

    @Test
    fun `null and non-string results mean not ready`() {
        assertEquals(PageScriptCodec.Decoded.NotReady, PageScriptCodec.decode(null))
        assertEquals(PageScriptCodec.Decoded.NotReady, PageScriptCodec.decode("null"))
        assertEquals(PageScriptCodec.Decoded.NotReady, PageScriptCodec.decode("42"))
    }

    @Test
    fun `values are decoded twice`() {
        val inner = JSONObject().put("ok", true).put("value", JSONObject().put("refCount", 3)).toString()
        val decoded = PageScriptCodec.decode(JSONObject.quote(inner)) as PageScriptCodec.Decoded.Value
        assertEquals(3, (decoded.value as JSONObject).getInt("refCount"))
    }

    @Test
    fun `thrown errors are decoded`() {
        val inner = JSONObject().put("ok", false).put("error", "stale_ref: no element e12 on this page").toString()
        assertEquals(
            PageScriptCodec.Decoded.Thrown("stale_ref: no element e12 on this page"),
            PageScriptCodec.decode(JSONObject.quote(inner)),
        )
    }

    @Test
    fun `an unreadable envelope is a wrapper failure, not a script error`() {
        // Not JSON at all, a string that is not a JSON object, and an object without the envelope's ok flag.
        for (raw in listOf("{oops", JSONObject.quote("not an object"), JSONObject.quote("{\"value\":1}"))) {
            assertTrue(raw, PageScriptCodec.decode(raw) is PageScriptCodec.Decoded.Broken)
        }
    }

    @Test
    fun `error prefixes become protocol codes`() {
        assertEquals(
            PageScriptCodec.Classified(ErrorCode.STALE_REF, "no element e12 on this page"),
            PageScriptCodec.classify("stale_ref: no element e12 on this page"),
        )
        assertEquals(ErrorCode.NOT_EDITABLE, PageScriptCodec.classify("not_editable: nothing is focused").code)
        assertEquals(ErrorCode.BAD_ARGS, PageScriptCodec.classify("bad_args: unknown key \"F5\"").code)
        assertFalse(PageScriptCodec.classify("not_editable: nothing is focused").insertFailed)
    }

    @Test
    fun `insert_failed asks for native typing and falls back to not_editable`() {
        val classified = PageScriptCodec.classify("insert_failed: this editor ignored script input for textbox \"Notes\"")
        assertEquals(ErrorCode.NOT_EDITABLE, classified.code)
        assertTrue(classified.insertFailed)
        assertEquals("this editor ignored script input for textbox \"Notes\"", classified.message)
    }

    @Test
    fun `any other script error is js_error with the whole message`() {
        assertEquals(PageScriptCodec.Classified(ErrorCode.JS_ERROR, "nothing at 3,4"), PageScriptCodec.classify("nothing at 3,4"))
        assertEquals(
            PageScriptCodec.Classified(ErrorCode.JS_ERROR, "TypeError: x is undefined"),
            PageScriptCodec.classify("TypeError: x is undefined"),
        )
        assertEquals(ErrorCode.JS_ERROR, PageScriptCodec.classify("no option matching label \"Narnia\"; options: \"France\"").code)
        assertEquals(ErrorCode.JS_ERROR, PageScriptCodec.classify("internal: not a code the page script may claim").code)
        assertEquals(ErrorCode.JS_ERROR, PageScriptCodec.classify("").code)
    }
}
