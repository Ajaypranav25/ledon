package dev.ledon.browser.agent.tools

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.PixelCopy
import android.view.View
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume

/** Captures the active WebView's visible area as a JPEG at the protocol's deterministic scale. */
class Screenshotter {
    data class Shot(val base64: String, val width: Int, val height: Int, val scale: Double, val usedPixelCopy: Boolean)

    /**
     * Uses PixelCopy of the window region when [activity] shows the WebView (captures video and
     * canvas too); otherwise draws the WebView in software, which is best-effort in the background.
     */
    suspend fun capture(view: View, activity: Activity?): Shot {
        val w = view.width
        val h = view.height
        if (w <= 0 || h <= 0) throw ToolException(ErrorCode.INTERNAL, "The page has no size yet; try again.")
        val scale = ScreenshotScale.scale(w, h)
        val size = ScreenshotScale.imageSize(w, h)
        val bitmap = Bitmap.createBitmap(size.width, size.height, Bitmap.Config.ARGB_8888)
        try {
            val copied = activity != null && view.isAttachedToWindow && view.isShown && pixelCopy(activity, view, bitmap)
            if (!copied) softwareDraw(view, bitmap)
            val base64 = withContext(Dispatchers.Default) { encode(bitmap) }
            return Shot(base64, size.width, size.height, scale, copied)
        } finally {
            bitmap.recycle()
        }
    }

    private suspend fun pixelCopy(activity: Activity, view: View, bitmap: Bitmap): Boolean {
        val location = IntArray(2)
        view.getLocationInWindow(location)
        val rect = Rect(location[0], location[1], location[0] + view.width, location[1] + view.height)
        return suspendCancellableCoroutine { cont ->
            try {
                PixelCopy.request(activity.window, rect, bitmap, { result ->
                    if (cont.isActive) cont.resume(result == PixelCopy.SUCCESS)
                }, Handler(Looper.getMainLooper()))
            } catch (e: IllegalArgumentException) {
                // The window has no surface (e.g. it is being torn down).
                if (cont.isActive) cont.resume(false)
            }
        }
    }

    private fun softwareDraw(view: View, bitmap: Bitmap) {
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        canvas.scale(bitmap.width / view.width.toFloat(), bitmap.height / view.height.toFloat())
        // View.draw does not apply the view's own scroll offset; the parent normally does.
        canvas.translate(-view.scrollX.toFloat(), -view.scrollY.toFloat())
        view.draw(canvas)
    }

    /** JPEG at quality 70, lowered if needed to keep the result under 2 MiB. */
    private fun encode(bitmap: Bitmap): String {
        var last = ""
        for (quality in QUALITIES) {
            val out = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
            last = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            if (last.length <= MAX_BASE64_CHARS) return last
        }
        return last
    }

    private companion object {
        val QUALITIES = intArrayOf(70, 55, 40, 25)

        /** 2 MiB minus room for the rest of the result frame. */
        const val MAX_BASE64_CHARS = 2 * 1024 * 1024 - 64 * 1024
    }
}
