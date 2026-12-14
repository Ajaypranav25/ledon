package dev.ledon.browser.agent.tools

import android.view.KeyEvent

/** `press_key` names (PROTOCOL.md section 2) and the Android key codes dispatched for them. */
object KeyNames {
    val NAMES: List<String> = listOf(
        "Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown",
        "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", "Space",
    )

    /** The canonical spelling of [name] (matched case-insensitively), or null if unsupported. */
    fun canonical(name: String): String? = NAMES.firstOrNull { it.equals(name.trim(), ignoreCase = true) }

    fun keyCode(name: String): Int? = when (canonical(name)) {
        "Enter" -> KeyEvent.KEYCODE_ENTER
        "Tab" -> KeyEvent.KEYCODE_TAB
        "Escape" -> KeyEvent.KEYCODE_ESCAPE
        "Backspace" -> KeyEvent.KEYCODE_DEL
        "Delete" -> KeyEvent.KEYCODE_FORWARD_DEL
        "ArrowUp" -> KeyEvent.KEYCODE_DPAD_UP
        "ArrowDown" -> KeyEvent.KEYCODE_DPAD_DOWN
        "ArrowLeft" -> KeyEvent.KEYCODE_DPAD_LEFT
        "ArrowRight" -> KeyEvent.KEYCODE_DPAD_RIGHT
        "PageUp" -> KeyEvent.KEYCODE_PAGE_UP
        "PageDown" -> KeyEvent.KEYCODE_PAGE_DOWN
        // KEYCODE_HOME is the system Home button; MOVE_HOME/MOVE_END are the editing keys.
        "Home" -> KeyEvent.KEYCODE_MOVE_HOME
        "End" -> KeyEvent.KEYCODE_MOVE_END
        "Space" -> KeyEvent.KEYCODE_SPACE
        else -> null
    }
}
