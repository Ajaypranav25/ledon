package dev.ledon.browser.agent.tools

import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import kotlinx.coroutines.delay
import kotlinx.coroutines.yield

/** Real input events dispatched to a WebView, in WebView-local physical pixels. */
object NativeInput {
    private const val TAP_HOLD_MS = 50L
    private const val KEY_BATCH = 64

    /** True when a touch at (x, y) can reach [view]: attached, laid out and inside its bounds. */
    fun canTouch(view: View, x: Double, y: Double): Boolean =
        view.isAttachedToWindow && view.width > 0 && view.height > 0 &&
            x >= 0 && y >= 0 && x < view.width && y < view.height

    /** ACTION_DOWN, then ACTION_UP ~50 ms later, from a touchscreen finger. */
    suspend fun tap(view: View, x: Float, y: Float) {
        val downTime = SystemClock.uptimeMillis()
        touch(view, downTime, downTime, MotionEvent.ACTION_DOWN, x, y)
        delay(TAP_HOLD_MS)
        touch(view, downTime, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y)
    }

    private fun touch(view: View, downTime: Long, eventTime: Long, action: Int, x: Float, y: Float) {
        val properties = arrayOf(
            MotionEvent.PointerProperties().apply {
                id = 0
                toolType = MotionEvent.TOOL_TYPE_FINGER
            },
        )
        val coords = arrayOf(
            MotionEvent.PointerCoords().apply {
                this.x = x
                this.y = y
                pressure = 1f
                size = 1f
            },
        )
        val event = MotionEvent.obtain(
            downTime, eventTime, action, 1, properties, coords,
            0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0,
        )
        try {
            view.dispatchTouchEvent(event)
        } finally {
            event.recycle()
        }
    }

    /** A key down/up pair, as a soft keyboard would send it. */
    fun pressKey(view: View, keyCode: Int) {
        val downTime = SystemClock.uptimeMillis()
        view.dispatchKeyEvent(keyEvent(downTime, downTime, KeyEvent.ACTION_DOWN, keyCode))
        view.dispatchKeyEvent(keyEvent(downTime, SystemClock.uptimeMillis(), KeyEvent.ACTION_UP, keyCode))
    }

    /** Why key events cannot reach [view]'s focused element right now, or null when they can. */
    fun keyEventsUnavailable(view: View): String? =
        keyEventsUnavailable(view.isAttachedToWindow, view.isAttachedToWindow && view.hasWindowFocus())

    /** Pure form of [keyEventsUnavailable]: key events need an attached view in the focused window. */
    fun keyEventsUnavailable(attached: Boolean, windowFocused: Boolean): String? = when {
        !attached -> "Ledon's browser window is closed"
        !windowFocused -> "Ledon is not in the foreground with the screen on"
        else -> null
    }

    /**
     * Types [text] with the key events the virtual keyboard's character map gives for it
     * (`KeyCharacterMap.getEvents`). Returns false, typing nothing, when some character has no key.
     * The caller checks [keyEventsUnavailable] first.
     */
    suspend fun typeKeys(view: View, text: String): Boolean {
        if (text.isEmpty()) return true
        val events = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).getEvents(text.toCharArray()) ?: return false
        if (!view.hasFocus()) view.requestFocus()
        events.forEachIndexed { index, event ->
            view.dispatchKeyEvent(event)
            // Lets the main thread breathe during long texts; also a cancellation point.
            if (index % KEY_BATCH == KEY_BATCH - 1) yield()
        }
        return true
    }

    private fun keyEvent(downTime: Long, eventTime: Long, action: Int, keyCode: Int) = KeyEvent(
        downTime, eventTime, action, keyCode, 0, 0,
        KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD,
    )
}
