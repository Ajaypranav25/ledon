package dev.ledon.browser.agent.tools

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class KeyNamesTest {
    @Test
    fun `every protocol key maps to its Android key code`() {
        val expected = mapOf(
            "Enter" to 66,
            "Tab" to 61,
            "Escape" to 111,
            "Backspace" to 67,
            "Delete" to 112,
            "ArrowUp" to 19,
            "ArrowDown" to 20,
            "ArrowLeft" to 21,
            "ArrowRight" to 22,
            "PageUp" to 92,
            "PageDown" to 93,
            "Home" to 122,
            "End" to 123,
            "Space" to 62,
        )
        assertEquals(expected.keys.toList(), KeyNames.NAMES)
        for ((name, code) in expected) assertEquals(name, code, KeyNames.keyCode(name))
    }

    @Test
    fun `names match case-insensitively`() {
        assertEquals("Enter", KeyNames.canonical("enter"))
        assertEquals("ArrowUp", KeyNames.canonical(" ARROWUP "))
        assertEquals(66, KeyNames.keyCode("ENTER"))
    }

    @Test
    fun `unknown keys are rejected`() {
        assertNull(KeyNames.canonical("F5"))
        assertNull(KeyNames.keyCode("Ctrl+A"))
        assertNull(KeyNames.keyCode(""))
    }
}
