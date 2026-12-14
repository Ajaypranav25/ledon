package dev.ledon.browser.agent.tools

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TypingTest {
    @Test
    fun `key events need an attached view in the focused window`() {
        assertNull(NativeInput.keyEventsUnavailable(attached = true, windowFocused = true))
        assertEquals("Ledon's browser window is closed", NativeInput.keyEventsUnavailable(attached = false, windowFocused = false))
        assertEquals(
            "Ledon is not in the foreground with the screen on",
            NativeInput.keyEventsUnavailable(attached = true, windowFocused = false),
        )
    }

    @Test
    fun `not_editable details become readable messages`() {
        assertEquals(
            "Nothing editable is focused. Pass ref to choose the field to type into.",
            TextTools.notEditableMessage("nothing is focused"),
        )
        assertEquals("button \"Count\" cannot take text.", TextTools.notEditableMessage("button \"Count\""))
        assertEquals(
            "Nothing editable is focused. Pass ref to choose the field to type into.",
            TextTools.notEditableMessage(" "),
        )
    }

    @Test
    fun `a failed key fallback explains both failures`() {
        assertEquals(
            "This editor ignored script input for textbox \"Notes\", and Ledon could not type with key events " +
                "instead: Ledon is not in the foreground with the screen on.",
            TextTools.keyFallbackFailed(
                "this editor ignored script input for textbox \"Notes\"",
                "Ledon is not in the foreground with the screen on",
            ),
        )
        assertEquals(
            "The editor ignored scripted input, and Ledon could not type with key events instead: why.",
            TextTools.keyFallbackFailed("", "why"),
        )
    }
}
