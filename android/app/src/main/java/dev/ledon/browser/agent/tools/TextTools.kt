package dev.ledon.browser.agent.tools

import dev.ledon.browser.agent.ToolOutcome
import dev.ledon.browser.browser.Tab
import kotlinx.coroutines.delay
import org.json.JSONObject
import kotlin.math.abs

/** type_text and scroll (PROTOCOL.md section 2). */
internal object TextTools {
    private const val FOCUS_SETTLE_MS = 150L
    private const val FOCUSED_FIELD = "the focused field"
    private const val NOTHING_FOCUSED = "nothing is focused"
    private val DIRECTIONS = setOf("up", "down", "left", "right")

    suspend fun typeText(c: ToolContext): ToolOutcome {
        val text = c.args.string("text") ?: throw badArgs("text is required (it may be \"\")")
        val ref = c.args.string("ref")
        val clear = c.args.bool("clear", false)
        val submit = c.args.bool("submit", false)
        val tab = c.activeTab()
        if (ref != null) focusRef(c, tab, ref) else c.action("Claude: typing…")
        val mark = tab.nav.mark()
        val urlBefore = tab.currentUrl
        val description = insert(c, tab, text, clear)
        val count = text.codePointCount(0, text.length)
        // The typed text is never echoed (it may be a password).
        val lines = mutableListOf(
            if (count == 0 && clear) "Cleared $description" else "Typed ${ResultText.plural(count, "character")} into $description",
        )
        if (submit) {
            InputTools.sendKey(c, tab, "Enter")
            lines += "Pressed Enter"
        }
        InputTools.settleAndDescribe(c, tab, mark, urlBefore, lines)
        lines += c.pageLine(c.engine.activeTab ?: tab)
        return ToolOutcome.Success(lines.joinToString("\n"))
    }

    /**
     * Inserts [text] into the focused element the way an IME commit would (page script `type`) and
     * returns the element's description. When a rich editor ignores that (`insert_failed:`), types
     * the text with native key events instead, or fails with `not_editable` when it cannot.
     */
    private suspend fun insert(c: ToolContext, tab: Tab, text: String, clear: Boolean): String {
        val arg = JSONObject().put("text", text).put("clear", clear)
        return try {
            c.page(tab, "type", arg).str("description") ?: FOCUSED_FIELD
        } catch (e: InsertFailedException) {
            typeWithKeys(c, tab, text, e.message.orEmpty())
        } catch (e: ToolException) {
            if (e.code != ErrorCode.NOT_EDITABLE) throw e
            throw ToolException(ErrorCode.NOT_EDITABLE, notEditableMessage(e.message.orEmpty()))
        }
    }

    private suspend fun typeWithKeys(c: ToolContext, tab: Tab, text: String, ignored: String): String {
        val view = tab.webView
        val blocked = NativeInput.keyEventsUnavailable(view)
            ?: if (NativeInput.typeKeys(view, text)) null else "the text has characters a key event cannot type"
        if (blocked != null) throw ToolException(ErrorCode.NOT_EDITABLE, keyFallbackFailed(ignored, blocked))
        c.note("The editor ignored scripted input, so Ledon typed the text with key events.")
        return c.pageInfoOrNull(tab)?.str("focused") ?: FOCUSED_FIELD
    }

    /** The page script's `not_editable:` detail ("nothing is focused" or the element) as a message. */
    internal fun notEditableMessage(detail: String): String = when (detail.trim()) {
        "", NOTHING_FOCUSED -> "Nothing editable is focused. Pass ref to choose the field to type into."
        else -> "${detail.trim()} cannot take text."
    }

    /** The `not_editable` message when a rich editor ignored scripted input and key events could not be used. */
    internal fun keyFallbackFailed(ignored: String, blocked: String): String =
        ignored.trim().replaceFirstChar { it.uppercaseChar() }.ifEmpty { "The editor ignored scripted input" } +
            ", and Ledon could not type with key events instead: $blocked."

    /** Focuses [ref] by script; taps it when that does not take (some editors need a real tap). */
    private suspend fun focusRef(c: ToolContext, tab: Tab, ref: String) {
        val location = c.locate(tab, ref, scroll = true)
        val description = location.str("description") ?: ref
        c.action("Claude: typing into ${ResultText.forBanner(description)}…")
        val focused = try {
            c.page(tab, "focus", JSONObject().put("ref", ref)).flag("editable")
        } catch (e: ToolException) {
            if (e.code == ErrorCode.STALE_REF) throw staleRef(ref)
            false
        }
        if (focused) return
        val dpr = c.dpr(tab)
        val vx = (location.num("x") ?: -1.0) * dpr
        val vy = (location.num("y") ?: -1.0) * dpr
        if (location.flag("inViewport") && NativeInput.canTouch(tab.webView, vx, vy)) {
            NativeInput.tap(tab.webView, vx.toFloat(), vy.toFloat())
            delay(FOCUS_SETTLE_MS)
        }
        if (c.pageInfoOrNull(tab)?.str("focused") == null) {
            throw ToolException(ErrorCode.NOT_EDITABLE, "$description cannot take text.")
        }
    }

    suspend fun scroll(c: ToolContext): ToolOutcome {
        val ref = c.args.string("ref")
        val x = c.args.number("x")
        val y = c.args.number("y")
        if (ref != null && (x != null || y != null)) throw badArgs("Give either ref or x and y, not both.")
        if ((x == null) != (y == null)) throw badArgs("Give both x and y, or neither.")
        val tab = c.activeTab()
        if (ref != null) {
            val location = c.locate(tab, ref, scroll = true)
            c.action("Claude: scrolling to ${ResultText.forBanner(location.str("description") ?: ref)}…")
            return ToolOutcome.Success("Scrolled $ref into view\n${c.pageLine(tab)}")
        }
        val direction = c.args.string("direction") ?: "down"
        if (direction !in DIRECTIONS) throw badArgs("direction must be up, down, left or right")
        val amount = c.args.number("amount", 0.8, 0.1..10.0)
        c.action("Claude: scrolling $direction…")
        val before = c.pageInfo(tab)
        val vertical = direction == "up" || direction == "down"
        val sign = if (direction == "down" || direction == "right") 1.0 else -1.0
        val viewport = if (vertical) {
            before.num("vvHeight") ?: before.num("innerHeight") ?: 0.0
        } else {
            before.num("vvWidth") ?: before.num("innerWidth") ?: 0.0
        }
        val delta = sign * amount * viewport
        val arg = JSONObject().put("dx", if (vertical) 0.0 else delta).put("dy", if (vertical) delta else 0.0)
        if (x != null && y != null) {
            val view = tab.webView
            if (view.width <= 0 || view.height <= 0) throw ToolException(ErrorCode.INTERNAL, "The page has no size yet; try again.")
            val scale = ScreenshotScale.scale(view.width, view.height)
            val dpr = c.dpr(tab)
            arg.put("x", ScreenshotScale.toViewPx(x, scale) / dpr).put("y", ScreenshotScale.toViewPx(y, scale) / dpr)
        }
        val after = c.page(tab, "scroll", arg)
        return ToolOutcome.Success(describeScroll(direction, vertical, before, after) + "\n" + c.pageLine(tab))
    }

    private fun describeScroll(direction: String, vertical: Boolean, before: JSONObject, after: JSONObject): String {
        val target = after.str("target") ?: "page"
        val isPage = target == "page"
        val axis = if (vertical) "y" else "x"
        val position = after.px(if (vertical) "scrollY" else "scrollX")
        val total = after.px(if (vertical) "scrollHeight" else "scrollWidth")
        val viewport = after.px(if (vertical) "clientHeight" else "clientWidth")
        val where = if (isPage) "" else " in $target"
        return when {
            !after.flag("moved") -> "Already at the ${edge(direction)}$where ($axis $position of $total, viewport $viewport)"
            !isPage -> "Scrolled $direction$where; now at $axis $position of $total (viewport $viewport)"
            else -> {
                val moved = abs(position - before.px(if (vertical) "scrollY" else "scrollX"))
                "Scrolled $direction $moved px; now at $axis $position of $total (viewport $viewport)"
            }
        }
    }

    private fun edge(direction: String): String = when (direction) {
        "down" -> "bottom"
        "up" -> "top"
        "left" -> "left edge"
        else -> "right edge"
    }
}
