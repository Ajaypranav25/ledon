package dev.ledon.browser.browser

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import android.webkit.WebView

/**
 * A WebView that keeps running at full speed in the background while agent mode is on.
 * Always created with a MutableContextWrapper so the engine can swap its base context between
 * the Activity and the Application without re-creating it.
 */
@SuppressLint("ViewConstructor")
class LedonWebView(context: Context, private val keepVisible: () -> Boolean) : WebView(context) {

    override fun onWindowVisibilityChanged(visibility: Int) {
        // Chromium marks a WebView hidden when its window stops being VISIBLE: it throttles JS
        // timers, stops requestAnimationFrame and deprioritises the renderer. When the person
        // leaves Ledon while agent mode is on, Claude is still driving this page, so we report
        // VISIBLE to keep it live. With agent mode off the real visibility goes through, which
        // lets Chromium save battery as usual.
        super.onWindowVisibilityChanged(if (keepVisible()) View.VISIBLE else visibility)
    }

    /**
     * Re-applies the rule above after agent mode changed. Android only reports window visibility
     * when it changes, so without this a page hidden before agent mode was turned on would stay
     * throttled, and one kept visible would keep running after agent mode was turned off.
     */
    fun refreshWindowVisibility() {
        onWindowVisibilityChanged(windowVisibility)
    }
}
