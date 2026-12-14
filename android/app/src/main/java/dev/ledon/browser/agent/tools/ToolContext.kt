package dev.ledon.browser.agent.tools

import android.os.SystemClock
import dev.ledon.browser.LedonApp
import dev.ledon.browser.agent.CallNotes
import dev.ledon.browser.agent.RelayMessage
import dev.ledon.browser.browser.BrowserEngine
import dev.ledon.browser.browser.Tab
import dev.ledon.browser.browser.UrlInput
import dev.ledon.browser.browser.UrlInputResult
import org.json.JSONObject

/** Everything one tool call needs; lives for the duration of the call. */
class ToolContext(
    val app: LedonApp,
    val call: RelayMessage.Call,
    private val notes: CallNotes,
    private val pageScript: PageScript,
    val screenshotter: Screenshotter,
    /** elapsedRealtime by which the result must be sent (arrival + timeoutMs - 1500). */
    private val deadline: Long,
) {
    val engine: BrowserEngine get() = app.engine
    val args = Args(call.args)
    private var cachedDpr: Double? = null

    fun remainingMs(): Long = deadline - SystemClock.elapsedRealtime()

    fun note(text: String) = notes.add(text)

    /** Sets the banner's "last agent action" text. */
    fun action(text: String) = app.agentState.setAction(text)

    /** "Wait for load" bound: min(timeoutMs - 3000, 30000), never past the answer deadline. */
    fun loadBoundMs(): Long = minOf(call.timeoutMs - 3_000, 30_000L, remainingMs() - 500).coerceAtLeast(0)

    /** The active tab, laid out so it can be measured, tapped and drawn. */
    fun activeTab(): Tab {
        engine.ensureStarted()
        val tab = engine.activeTab ?: throw ToolException(ErrorCode.NO_TAB, "No tab is open.")
        engine.ensureLayout(tab)
        return tab
    }

    suspend fun page(tab: Tab, method: String, arg: JSONObject = JSONObject()): JSONObject =
        pageScript.obj(tab.webView, method, arg)

    suspend fun pageInfo(tab: Tab): JSONObject = page(tab, "pageInfo")

    /** pageInfo, or null when the page cannot answer right now. */
    suspend fun pageInfoOrNull(tab: Tab): JSONObject? = try {
        pageInfo(tab)
    } catch (e: ToolException) {
        null
    }

    /** The page's devicePixelRatio (visual CSS px → view px), falling back to the display density. */
    suspend fun dpr(tab: Tab): Double = cachedDpr ?: run {
        val fromPage = pageInfoOrNull(tab)?.num("dpr")?.takeIf { it > 0 }
        (fromPage ?: tab.webView.resources.displayMetrics.density.toDouble()).also { cachedDpr = it }
    }

    fun pageLine(tab: Tab): String = ResultText.pageLine(tab.id, tab.title, tab.currentUrl, tab.isLoading)

    /** navigate/new_tab URL normalisation; rejected schemes are bad_args. */
    fun normalizeUrl(raw: String): String = when (val result = UrlInput.normalize(raw, app.prefs.searchEngine)) {
        is UrlInputResult.Load -> result.url
        is UrlInputResult.Rejected ->
            throw badArgs("URL scheme \"${result.scheme}:\" is not allowed; use http, https or about:blank.")
        UrlInputResult.Empty -> throw badArgs("url is empty")
    }

    /** Locates [ref] (scrolling it into view when [scroll]); stale_ref when it is gone. */
    suspend fun locate(tab: Tab, ref: String, scroll: Boolean): JSONObject {
        val found = page(tab, "locate", JSONObject().put("ref", ref).put("scroll", scroll))
        if (!found.flag("found")) throw staleRef(ref)
        return found
    }
}
