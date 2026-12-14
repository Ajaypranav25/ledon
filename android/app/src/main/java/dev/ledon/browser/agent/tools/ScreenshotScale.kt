package dev.ledon.browser.agent.tools

import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * The deterministic screenshot scale of PROTOCOL.md section 2 ("Coordinate spaces"), so the
 * phone can map click/scroll coordinates without remembering the last screenshot.
 */
object ScreenshotScale {
    const val MAX_LONG_SIDE = 1568.0
    const val MAX_PIXELS = 1_100_000.0

    data class Size(val width: Int, val height: Int)

    /** `s = min(1, 1568 / max(W, H), sqrt(1_100_000 / (W*H)))` for a W×H WebView in physical px. */
    fun scale(width: Int, height: Int): Double {
        require(width > 0 && height > 0) { "view size must be positive" }
        val w = width.toDouble()
        val h = height.toDouble()
        return min(1.0, min(MAX_LONG_SIDE / maxOf(w, h), sqrt(MAX_PIXELS / (w * h))))
    }

    /** Image size `round(W*s) × round(H*s)`. */
    fun imageSize(width: Int, height: Int): Size {
        val s = scale(width, height)
        return Size((width * s).roundToInt().coerceAtLeast(1), (height * s).roundToInt().coerceAtLeast(1))
    }

    /** Screenshot px → WebView-local view px. */
    fun toViewPx(screenshotPx: Double, scale: Double): Double = screenshotPx / scale

    /**
     * Screenshot px per visual CSS px, `s * devicePixelRatio`: the inverse of the mapping click and
     * scroll apply (screenshot px / s = view px, view px / devicePixelRatio = visual CSS px).
     */
    fun pxPerCssPx(width: Int, height: Int, devicePixelRatio: Double): Double =
        scale(width, height) * devicePixelRatio

    /** The view's visible area in visual CSS px (view px / devicePixelRatio), whatever the pinch zoom. */
    fun cssSize(width: Int, height: Int, devicePixelRatio: Double): Size {
        require(devicePixelRatio > 0) { "devicePixelRatio must be positive" }
        return Size((width / devicePixelRatio).roundToInt(), (height / devicePixelRatio).roundToInt())
    }
}
