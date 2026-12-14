package dev.ledon.browser.agent.tools

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class JsRunnerTest {
    private val max = JsRunner.MAX_RESULT_CHARS

    @Test
    fun `short results are returned as they are`() {
        assertEquals("{\"a\":1}", JsRunner.truncate("{\"a\":1}"))
        assertEquals("x".repeat(max), JsRunner.truncate("x".repeat(max)))
    }

    @Test
    fun `long results are cut to 20000 chars with a trailer`() {
        val out = JsRunner.truncate("y".repeat(max + 5))
        assertEquals("y".repeat(max) + "\n…[truncated: showed $max of ${max + 5} chars]", out)
    }

    @Test
    fun `a value the page already cut reports the full length`() {
        val out = JsRunner.truncate("z".repeat(max), total = 1_000_000)
        assertEquals("z".repeat(max) + "\n…[truncated: showed $max of 1000000 chars]", out)
    }

    @Test
    fun `cuts never end inside a surrogate pair`() {
        val value = "a".repeat(max - 1) + "😀" + "b"
        val out = JsRunner.truncate(value)
        assertTrue(out.startsWith("a".repeat(max - 1) + "\n…[truncated: showed ${max - 1} of ${max + 2} chars]"))
    }

    @Test
    fun `the starter script cuts values and errors in the page`() {
        val script = JsRunner.starterScript("__k", "return 1;")
        assertTrue(script.contains("var max = $max;"))
        assertTrue(script.contains("value: cut(s, max), length: s.length"))
        assertTrue(script.contains("error: cut(String(msg), ${ResultLimits.MAX_ERROR_CHARS})"))
        assertTrue(script.contains("(async () => {\nreturn 1;\n    })()"))
    }
}
