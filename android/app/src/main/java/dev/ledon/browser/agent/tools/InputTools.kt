package dev.ledon.browser.agent.tools

import dev.ledon.browser.agent.ToolOutcome
import dev.ledon.browser.browser.NavMark
import dev.ledon.browser.browser.Tab
import org.json.JSONObject

/** click, press_key and select_option (PROTOCOL.md section 2). */
internal object InputTools {
    /** Below this much time left, a click does not also wait for the tab it opened. */
    private const val POPUP_MIN_BUDGET_MS = 2_000L

    private data class Clicked(val description: String, val jsFallback: Boolean)

    suspend fun click(c: ToolContext): ToolOutcome {
        val ref = c.args.string("ref")
        val x = c.args.number("x")
        val y = c.args.number("y")
        if (ref != null && (x != null || y != null)) throw badArgs("Give either ref or x and y, not both.")
        if (ref == null && (x == null || y == null)) throw badArgs("Give ref, or both x and y (screenshot px).")
        val tab = c.activeTab()
        val mark = tab.nav.mark()
        val urlBefore = tab.currentUrl
        val clicked = if (ref != null) clickRef(c, tab, ref) else clickPoint(c, tab, x ?: 0.0, y ?: 0.0)
        val lines = mutableListOf("Clicked ${clicked.description}" + if (clicked.jsFallback) " (JS fallback)" else "")
        settleAndDescribe(c, tab, mark, urlBefore, lines)
        lines += c.pageLine(c.engine.activeTab ?: tab)
        return ToolOutcome.Success(lines.joinToString("\n"))
    }

    private suspend fun clickRef(c: ToolContext, tab: Tab, ref: String): Clicked {
        val location = c.locate(tab, ref, scroll = true)
        val description = location.str("description") ?: ref
        c.action("Claude: clicking ${ResultText.forBanner(description)}…")
        val dpr = c.dpr(tab)
        val vx = (location.num("x") ?: -1.0) * dpr
        val vy = (location.num("y") ?: -1.0) * dpr
        if (location.flag("inViewport") && NativeInput.canTouch(tab.webView, vx, vy)) {
            location.str("obscuredBy")?.let {
                c.note("$ref was covered by $it at its centre, so the tap may have reached that element instead.")
            }
            NativeInput.tap(tab.webView, vx.toFloat(), vy.toFloat())
            return Clicked(description, jsFallback = false)
        }
        c.page(tab, "click", JSONObject().put("ref", ref))
        return Clicked(description, jsFallback = true)
    }

    private suspend fun clickPoint(c: ToolContext, tab: Tab, x: Double, y: Double): Clicked {
        val view = tab.webView
        if (view.width <= 0 || view.height <= 0) throw ToolException(ErrorCode.INTERNAL, "The page has no size yet; try again.")
        val size = ScreenshotScale.imageSize(view.width, view.height)
        if (x < 0 || y < 0 || x > size.width || y > size.height) {
            throw badArgs(
                "x,y (${ResultText.number(x)}, ${ResultText.number(y)}) is outside the screenshot " +
                    "(${size.width}×${size.height} px).",
            )
        }
        val scale = ScreenshotScale.scale(view.width, view.height)
        val vx = ScreenshotScale.toViewPx(x, scale)
        val vy = ScreenshotScale.toViewPx(y, scale)
        val dpr = c.dpr(tab)
        val cssPoint = JSONObject().put("x", vx / dpr).put("y", vy / dpr)
        val description = c.page(tab, "describeAt", cssPoint).str("description") ?: "the page"
        c.action("Claude: clicking ${ResultText.forBanner(description)}…")
        if (NativeInput.canTouch(view, vx, vy)) {
            NativeInput.tap(view, vx.toFloat(), vy.toFloat())
            return Clicked(description, jsFallback = false)
        }
        c.page(tab, "click", cssPoint)
        return Clicked(description, jsFallback = true)
    }

    suspend fun pressKey(c: ToolContext): ToolOutcome {
        val raw = c.args.requireString("key")
        val key = KeyNames.canonical(raw) ?: throw badArgs("key must be one of: ${KeyNames.NAMES.joinToString(", ")}")
        val tab = c.activeTab()
        c.action("Claude: pressing $key…")
        val mark = tab.nav.mark()
        val urlBefore = tab.currentUrl
        sendKey(c, tab, key)
        val lines = mutableListOf("Pressed $key")
        settleAndDescribe(c, tab, mark, urlBefore, lines)
        lines += c.pageLine(c.engine.activeTab ?: tab)
        return ToolOutcome.Success(lines.joinToString("\n"))
    }

    suspend fun selectOption(c: ToolContext): ToolOutcome {
        val ref = c.args.requireString("ref")
        val value = c.args.string("value")
        val label = c.args.string("label")
        if ((value == null) == (label == null)) throw badArgs("Give exactly one of value or label.")
        val tab = c.activeTab()
        val location = c.locate(tab, ref, scroll = false)
        val wanted = ResultText.quote(value ?: label.orEmpty())
        c.action("Claude: choosing $wanted in ${ResultText.forBanner(location.str("description") ?: ref)}…")
        val arg = JSONObject().put("ref", ref)
        if (value != null) arg.put("value", value) else arg.put("label", label)
        val mark = tab.nav.mark()
        val urlBefore = tab.currentUrl
        val selected = c.page(tab, "selectOption", arg)
        val lines = mutableListOf(
            "Selected ${ResultText.quote(selected.str("label").orEmpty())} in ${selected.str("description") ?: ref}",
        )
        settleAndDescribe(c, tab, mark, urlBefore, lines)
        lines += c.pageLine(c.engine.activeTab ?: tab)
        return ToolOutcome.Success(lines.joinToString("\n"))
    }

    /** A native KeyEvent when Ledon's window has focus; the page script's synthetic key otherwise. */
    suspend fun sendKey(c: ToolContext, tab: Tab, key: String) {
        val view = tab.webView
        val code = KeyNames.keyCode(key)
        if (code != null && NativeInput.keyEventsUnavailable(view) == null) {
            if (!view.hasFocus()) view.requestFocus()
            NativeInput.pressKey(view, code)
        } else {
            c.page(tab, "key", JSONObject().put("key", key))
        }
    }

    /** Waits like click (~400 ms, then up to 8 s if it navigated) and reports where it went. */
    suspend fun settleAndDescribe(c: ToolContext, tab: Tab, mark: NavMark, urlBefore: String, lines: MutableList<String>) {
        val result = LoadWaiter.settle(tab, mark, c.remainingMs() - 1_000)
        result?.error?.let { c.note("A navigation failed: $it") }
        if (result != null && !result.finished) c.note("The page was still loading after ${ResultText.seconds(result.waitedMs)} s.")
        if (c.engine.activeTab === tab && tab.currentUrl != urlBefore) lines += "Navigated to ${ResultLimits.url(tab.currentUrl)}"
        // The action opened a new tab (target=_blank, window.open) and Ledon switched to it: its
        // main frame is the navigation that started, so wait for that one the same way.
        val popup = c.engine.activeTab?.takeIf { it !== tab } ?: return
        if (c.remainingMs() < POPUP_MIN_BUDGET_MS) return
        val loaded = LoadWaiter.settle(popup, NavMark(0, 0, 0, 0), c.remainingMs() - 1_000)
        loaded?.error?.let { c.note("The new tab #${popup.id} could not load its page: $it") }
        if (loaded != null && !loaded.finished) {
            c.note("The new tab #${popup.id} was still loading after ${ResultText.seconds(loaded.waitedMs)} s.")
        }
    }
}
