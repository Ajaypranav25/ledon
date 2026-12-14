package dev.ledon.browser.agent.tools

import android.os.PowerManager
import android.os.SystemClock
import dev.ledon.browser.agent.ToolImage
import dev.ledon.browser.agent.ToolOutcome
import dev.ledon.browser.browser.Tab
import kotlinx.coroutines.delay
import org.json.JSONObject
import kotlin.math.roundToInt

/** status, read_page, screenshot and wait_for (PROTOCOL.md section 2). */
internal object PageTools {
    private const val DEFAULT_MAX_CHARS = 12_000
    private const val DEFAULT_WAIT_S = 10.0
    private const val MAX_PLAIN_WAIT_S = 10.0
    private const val POLL_MS = 250L

    suspend fun status(c: ToolContext): ToolOutcome {
        val tab = c.activeTab()
        val power = c.app.getSystemService(PowerManager::class.java)
        val foreground = if (c.engine.isOnScreen) "foreground" else "background"
        val screen = if (power?.isInteractive != false) "on" else "off"
        val info = c.pageInfoOrNull(tab)
        val dpr = info?.num("dpr")?.takeIf { it > 0 } ?: c.dpr(tab)
        val view = tab.webView
        val laidOut = view.width > 0 && view.height > 0
        val shot = if (laidOut) ScreenshotScale.imageSize(view.width, view.height) else null
        // Visual CSS px, like the screenshot text: viewport × DPR × s = the screenshot size.
        val (cssW, cssH) = if (laidOut) {
            ScreenshotScale.cssSize(view.width, view.height, dpr).let { it.width to it.height }
        } else {
            cssViewport(info, tab, dpr)
        }
        val lines = listOf(
            "Agent mode: on",
            "App: $foreground · screen $screen",
            "Tabs: ${c.engine.tabCount} (active #${tab.id})",
            c.pageLine(tab),
            "Viewport: ${cssW}×$cssH CSS px · DPR ${ResultText.decimal2(dpr)} · screenshot " +
                (shot?.let { "${it.width}×${it.height} px" } ?: "unavailable"),
        )
        return ToolOutcome.Success(lines.joinToString("\n"))
    }

    suspend fun readPage(c: ToolContext): ToolOutcome {
        val mode = c.args.string("mode") ?: "full"
        if (mode != "full" && mode != "interactive") throw badArgs("mode must be \"full\" or \"interactive\"")
        val offset = c.args.int("offset", 0, 0..Int.MAX_VALUE)
        val maxChars = c.args.int("maxChars", DEFAULT_MAX_CHARS, 1_000..50_000)
        val tab = c.activeTab()
        c.action("Claude: reading the page…")
        val snapshot = c.page(tab, "snapshot", JSONObject().put("mode", mode))
        val info = c.pageInfoOrNull(tab)
        val (cssW, cssH) = cssViewport(info, tab, info?.num("dpr")?.takeIf { it > 0 } ?: c.dpr(tab))
        // URL and title come from the WebView, never from page-script output: a hostile page can
        // forge everything its script returns, but must not be able to claim another site's URL.
        val header = SnapshotPager.header(
            title = tab.title,
            url = tab.currentUrl,
            viewportWidth = cssW,
            viewportHeight = cssH,
            scrollY = info?.px("scrollY") ?: 0,
            scrollHeight = info?.px("scrollHeight") ?: 0,
            refCount = snapshot.px("refCount"),
        )
        return ToolOutcome.Success(SnapshotPager.page(header, snapshot.str("text").orEmpty(), offset, maxChars))
    }

    suspend fun screenshot(c: ToolContext): ToolOutcome {
        val tab = c.activeTab()
        c.action("Claude: taking a screenshot…")
        val power = c.app.getSystemService(PowerManager::class.java)
        val activity = c.engine.visibleActivity?.takeIf { power?.isInteractive != false }
        val view = tab.webView
        val shot = c.screenshotter.capture(view, activity)
        val dpr = c.dpr(tab)
        // Visual CSS px (section 2): the units click and scroll map screenshot px into, so pinch
        // zoom and overview-mode pages need no extra factor here.
        val css = ScreenshotScale.cssSize(view.width, view.height, dpr)
        if (activity == null) c.note("Ledon is in the background; the image may be stale.")
        val text = "Screenshot ${shot.width}×${shot.height} px (viewport ${css.width}×${css.height} CSS px; " +
            "${ResultText.decimal2(shot.scale * dpr)} screenshot px per CSS px). " +
            "click/scroll x,y use these pixels.\n${c.pageLine(tab)}"
        return ToolOutcome.Success(text, ToolImage(shot.base64, "image/jpeg"))
    }

    suspend fun waitFor(c: ToolContext): ToolOutcome {
        val text = c.args.string("text")?.takeIf { it.isNotEmpty() }
        val selector = c.args.string("selector")?.takeIf { it.isNotBlank() }
        val gone = c.args.bool("gone", false)
        val timeoutS = c.args.number("timeoutS", DEFAULT_WAIT_S, 0.5..30.0)
        val tab = c.activeTab()
        val start = SystemClock.elapsedRealtime()
        if (text == null && selector == null) {
            val waitMs = (minOf(timeoutS, MAX_PLAIN_WAIT_S) * 1000).toLong()
                .coerceAtMost((c.remainingMs() - 300).coerceAtLeast(0))
            c.action("Claude: waiting ${ResultText.seconds(waitMs)} s…")
            delay(waitMs)
            return ToolOutcome.Success("Waited ${ResultText.seconds(waitMs)} s\n${c.pageLine(tab)}")
        }
        val target = describeTarget(text, selector)
        c.action("Claude: waiting for ${if (gone) "$target to disappear" else target}…")
        val arg = JSONObject().put("gone", gone)
        text?.let { arg.put("text", it) }
        selector?.let { arg.put("selector", it) }
        val limitMs = (timeoutS * 1000).toLong()
        while (true) {
            if (matches(c, tab, arg)) {
                val took = ResultText.seconds(SystemClock.elapsedRealtime() - start)
                val line = if (gone) "$target gone after $took s" else "Found $target after $took s"
                return ToolOutcome.Success("$line\n${c.pageLine(tab)}")
            }
            val elapsed = SystemClock.elapsedRealtime() - start
            if (elapsed >= limitMs || c.remainingMs() < POLL_MS + 500) {
                val what = if (gone) "$target was still there" else "$target did not appear"
                throw ToolException(ErrorCode.TIMEOUT, "$what after ${ResultText.seconds(elapsed)} s.")
            }
            delay(POLL_MS)
        }
    }

    /** One `check` poll; a page that cannot answer (mid-navigation) counts as "not yet". */
    private suspend fun matches(c: ToolContext, tab: Tab, arg: JSONObject): Boolean = try {
        c.page(tab, "check", arg).flag("matched")
    } catch (e: ToolException) {
        if (e.code == ErrorCode.BAD_ARGS) throw e
        false
    }

    private fun describeTarget(text: String?, selector: String?): String = when {
        text != null && selector != null -> "${ResultText.quote(text)} in selector ${ResultText.quote(selector)}"
        text != null -> ResultText.quote(text)
        else -> "selector ${ResultText.quote(selector.orEmpty())}"
    }

    /** The visible viewport in CSS px, from the page or derived from the WebView size. */
    private fun cssViewport(info: JSONObject?, tab: Tab, dpr: Double): Pair<Int, Int> {
        val view = tab.webView
        val w = info?.px("vvWidth")?.takeIf { it > 0 } ?: info?.px("innerWidth")?.takeIf { it > 0 }
            ?: (view.width / dpr).roundToInt()
        val h = info?.px("vvHeight")?.takeIf { it > 0 } ?: info?.px("innerHeight")?.takeIf { it > 0 }
            ?: (view.height / dpr).roundToInt()
        return w to h
    }
}
