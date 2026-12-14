package dev.ledon.browser.agent.tools

import android.net.Uri
import dev.ledon.browser.agent.ToolOutcome
import dev.ledon.browser.browser.START_PAGE_URL
import dev.ledon.browser.browser.Tab

/** navigate, go_back, go_forward, reload and the tab tools (PROTOCOL.md section 2). */
internal object NavigationTools {
    private const val START_PAGE_WAIT_MS = 3_000L

    suspend fun navigate(c: ToolContext): ToolOutcome {
        val url = c.normalizeUrl(c.args.requireString("url"))
        val newTab = c.args.bool("newTab", false)
        c.action("Claude: opening ${displayHost(url)}…")
        val tab = if (newTab) c.engine.newBlankTab().also { c.engine.ensureLayout(it) } else c.activeTab()
        val firstLine = if (newTab) "Opened tab #${tab.id}" else null
        return loadAndReport(c, tab, firstLine) { c.engine.load(tab, url) }
    }

    suspend fun goBack(c: ToolContext): ToolOutcome {
        val tab = c.activeTab()
        if (!tab.webView.canGoBack()) {
            throw ToolException(ErrorCode.NO_HISTORY, "Tab #${tab.id} has no earlier page to go back to.")
        }
        c.action("Claude: going back…")
        return loadAndReport(c, tab) { tab.webView.goBack() }
    }

    suspend fun goForward(c: ToolContext): ToolOutcome {
        val tab = c.activeTab()
        if (!tab.webView.canGoForward()) {
            throw ToolException(ErrorCode.NO_HISTORY, "Tab #${tab.id} has no later page to go forward to.")
        }
        c.action("Claude: going forward…")
        return loadAndReport(c, tab) { tab.webView.goForward() }
    }

    suspend fun reload(c: ToolContext): ToolOutcome {
        val tab = c.activeTab()
        c.action("Claude: reloading the page…")
        return loadAndReport(c, tab) { tab.webView.reload() }
    }

    suspend fun newTab(c: ToolContext): ToolOutcome {
        val url = c.args.string("url")?.let { c.normalizeUrl(it) }
        c.action(if (url == null) "Claude: opening a new tab…" else "Claude: opening ${displayHost(url)} in a new tab…")
        val tab = c.engine.newBlankTab()
        c.engine.ensureLayout(tab)
        val mark = tab.nav.mark()
        c.engine.load(tab, url ?: START_PAGE_URL)
        val bound = if (url == null) minOf(START_PAGE_WAIT_MS, c.loadBoundMs()) else c.loadBoundMs()
        val result = LoadWaiter.await(tab, mark, bound)
        result.error?.let {
            throw ToolException(ErrorCode.NAVIGATION_FAILED, "Opened tab #${tab.id}, but ${url ?: "the start page"} failed to load: $it")
        }
        val lines = mutableListOf("Opened tab #${tab.id}")
        if (url != null && !result.finished) lines += "Still loading after ${ResultText.seconds(result.waitedMs)} s"
        lines += c.pageLine(tab)
        return ToolOutcome.Success(lines.joinToString("\n"))
    }

    fun switchTab(c: ToolContext): ToolOutcome {
        val id = c.args.int("tabId") ?: throw badArgs("tabId is required")
        if (!c.engine.switchTo(id)) throw noSuchTab(id)
        c.action("Claude: switching to tab #$id…")
        return ToolOutcome.Success("Switched to tab #$id\n${c.pageLine(c.activeTab())}")
    }

    fun closeTab(c: ToolContext): ToolOutcome {
        c.engine.ensureStarted()
        val id = c.args.int("tabId") ?: c.engine.activeTab?.id ?: throw ToolException(ErrorCode.NO_TAB, "No tab is open.")
        c.action("Claude: closing tab #$id…")
        if (!c.engine.closeTab(id)) throw noSuchTab(id)
        return ToolOutcome.Success("Closed tab #$id\n${c.pageLine(c.activeTab())}")
    }

    fun listTabs(c: ToolContext): ToolOutcome {
        c.engine.ensureStarted()
        val activeId = c.engine.activeTab?.id
        val lines = c.engine.allTabs().map { ResultText.tabListLine(it.id, it.title, it.currentUrl, it.id == activeId) }
        return ToolOutcome.Success(lines.joinToString("\n").ifEmpty { "No tabs are open." })
    }

    /** Runs a navigation [action] and waits for it like navigate does. */
    private suspend fun loadAndReport(c: ToolContext, tab: Tab, firstLine: String? = null, action: () -> Unit): ToolOutcome {
        val mark = tab.nav.mark()
        action()
        val result = LoadWaiter.await(tab, mark, c.loadBoundMs())
        result.error?.let { error ->
            val target = ResultLimits.url(tab.nav.requestedUrl ?: tab.currentUrl)
            throw ToolException(ErrorCode.NAVIGATION_FAILED, "Could not load $target: $error")
        }
        val lines = ArrayList<String>()
        firstLine?.let { lines += it }
        lines += if (result.finished) {
            "Loaded ${ResultLimits.url(tab.currentUrl)}"
        } else {
            "Still loading after ${ResultText.seconds(result.waitedMs)} s"
        }
        lines += "Title: ${ResultText.titleOrUntitled(tab.title)}"
        result.httpStatus?.takeIf { it >= 400 }?.let { lines += "HTTP $it" }
        lines += c.pageLine(tab)
        return ToolOutcome.Success(lines.joinToString("\n"))
    }

    private fun noSuchTab(id: Int) =
        ToolException(ErrorCode.NO_SUCH_TAB, "There is no tab #$id. Call list_tabs to see the open tabs.")

    private fun displayHost(url: String): String = Uri.parse(url).host ?: url
}
