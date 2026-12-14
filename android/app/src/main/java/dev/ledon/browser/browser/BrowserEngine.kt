package dev.ledon.browser.browser

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.MutableContextWrapper
import android.net.Uri
import android.net.http.SslError
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import android.widget.FrameLayout
import dev.ledon.browser.BuildConfig
import dev.ledon.browser.Prefs
import dev.ledon.browser.R
import dev.ledon.browser.agent.AgentState
import dev.ledon.browser.history.HistoryStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Owns the tabs and their WebViews, independent of any Activity, so agent mode keeps working
 * when the browser screen is gone. All methods run on the main thread.
 */
class BrowserEngine(
    private val app: Application,
    private val prefs: Prefs,
    private val history: HistoryStore,
    private val agentState: AgentState,
) {
    private val tabs = ArrayList<Tab>()
    private var nextId = 1
    private var started = false
    private var paused = false
    private var uiShown = false
    private var container: ViewGroup? = null
    private var activity: Activity? = null
    private val downloads = Downloads(app, agentState) { uiHost }
    private val sizeListener = View.OnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
        rememberSize(v.width, v.height)
    }
    private val _state = MutableStateFlow(BrowserState(emptyList(), null))

    val state: StateFlow<BrowserState> = _state.asStateFlow()
    var uiHost: BrowserUiHost? = null
        private set
    var activityResumed = false
    var activeTab: Tab? = null
        private set
    val tabCount: Int get() = tabs.size

    /** The browser screen is attached and resumed, i.e. the person can see it. */
    val isOnScreen: Boolean get() = activity != null && activityResumed

    /** The Activity showing the browser, when it is attached and resumed. */
    val visibleActivity: Activity? get() = activity?.takeIf { activityResumed }

    init {
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
    }

    fun allTabs(): List<Tab> = tabs.toList()

    fun tab(id: Int): Tab? = tabs.firstOrNull { it.id == id }

    /** Restores the saved tabs (only the active one loads now) or opens a start-page tab. */
    fun ensureStarted() {
        if (started) return
        started = true
        val saved = prefs.savedTabs()
        if (saved.urls.isEmpty()) {
            newTab(null)
            return
        }
        saved.urls.forEach { url -> tabs.add(createTab(url.ifBlank { START_PAGE_URL })) }
        activate(tabs[saved.activeIndex.coerceIn(0, tabs.lastIndex)])
    }

    fun newTab(url: String?): Tab {
        val tab = newBlankTab()
        load(tab, url ?: START_PAGE_URL)
        return tab
    }

    /** Opens and activates a tab without loading anything, so a caller can mark navigation first. */
    fun newBlankTab(): Tab {
        ensureStarted()
        val tab = createTab(null)
        tabs.add(tab)
        activate(tab)
        return tab
    }

    fun load(tab: Tab, url: String) {
        tab.pendingUrl = null
        tab.url = url
        tab.nav.onRequested(url)
        tab.webView.loadUrl(url)
        publish()
    }

    fun loadInActive(url: String) {
        ensureStarted()
        val tab = activeTab
        if (tab == null) newTab(url) else load(tab, url)
    }

    fun switchTo(id: Int): Boolean {
        ensureStarted()
        val tab = tab(id) ?: return false
        activate(tab)
        return true
    }

    /** Closes a tab; closing the last one opens a fresh start-page tab. */
    fun closeTab(id: Int): Boolean {
        val index = tabs.indexOfFirst { it.id == id }
        if (index < 0) return false
        val tab = tabs.removeAt(index)
        if (tab === activeTab) {
            activeTab = null
            val next = tabs.getOrNull(index) ?: tabs.getOrNull(index - 1)
            if (next != null) activate(next) else newTab(null)
        }
        destroy(tab)
        persist()
        publish()
        return true
    }

    fun attach(container: ViewGroup, activity: Activity, host: BrowserUiHost) {
        this.activity = activity
        this.container = container
        uiHost = host
        tabs.forEach { setBaseContext(it.webView, activity) }
        container.addOnLayoutChangeListener(sizeListener)
        ensureStarted()
        showActive()
    }

    fun detach(activity: Activity) {
        if (this.activity !== activity) return
        container?.removeOnLayoutChangeListener(sizeListener)
        container?.removeAllViews()
        container = null
        this.activity = null
        uiHost = null
        activityResumed = false
        tabs.forEach { setBaseContext(it.webView, app) }
    }

    /** Gives a WebView that is not on screen a size, so tools can lay out, tap and draw it. */
    fun ensureLayout(tab: Tab) {
        val view = tab.webView
        if (view.isAttachedToWindow && view.width > 0 && view.height > 0) return
        val metrics = app.resources.displayMetrics
        val (w, h) = prefs.containerSize ?: (metrics.widthPixels to metrics.heightPixels)
        if (view.width == w && view.height == h) return
        view.measure(
            View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY),
        )
        view.layout(0, 0, w, h)
    }

    /** Called when the browser screen starts: the person can see the pages again. */
    fun onUiShown() {
        uiShown = true
        resumeAll()
    }

    /** Called when the browser screen stops: pause WebViews to save battery, unless agent mode is on. */
    fun onUiHidden(from: Activity) {
        if (activity != null && activity !== from) return // a newer browser screen is already showing
        uiShown = false
        pauseUnlessAgent()
    }

    /**
     * Agent mode was switched: re-apply the WebViews' window-visibility rule, and keep the pages
     * running (on) or pause them again if no one can see them (off).
     */
    fun onAgentModeChanged(on: Boolean) {
        tabs.forEach { it.webView.refreshWindowVisibility() }
        if (on) resumeAll() else if (!uiShown) pauseUnlessAgent()
    }

    private fun pauseUnlessAgent() {
        if (agentState.agentMode.value || paused || tabs.isEmpty()) return
        paused = true
        tabs.forEach { it.webView.onPause() }
        tabs.first().webView.pauseTimers()
    }

    fun resumeAll() {
        if (!paused) return
        paused = false
        tabs.forEach { it.webView.onResume() }
        tabs.firstOrNull()?.webView?.resumeTimers()
    }

    fun setDesktopMode(tab: Tab, on: Boolean) {
        tab.desktopMode = on
        WebViewSetup.applyDesktopMode(tab.webView, on)
        tab.webView.reload()
        publish()
    }

    fun onTabChanged(tab: Tab) {
        if (tab in tabs) publish()
    }

    fun onPageFinished(tab: Tab) {
        persist()
        onTabChanged(tab)
    }

    fun onTitle(tab: Tab, url: String?, title: String) {
        tab.title = title
        if (url != null && HistoryStore.isRecordable(url) && title.isNotBlank()) history.updateTitleAsync(url, title)
        onTabChanged(tab)
    }

    /** onCreateWindow: the page opens a new tab, which becomes active. */
    fun adoptPopup(opener: Tab, resultMsg: Message): Boolean {
        val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
        val tab = createTab(null)
        tabs.add((tabs.indexOf(opener) + 1).coerceIn(0, tabs.size), tab)
        transport.webView = tab.webView
        resultMsg.sendToTarget()
        activate(tab)
        agentState.addNote("The page opened a new tab #${tab.id}; Ledon switched to it.")
        return true
    }

    fun onSslError(tab: Tab, error: SslError) {
        val requested = tab.nav.requestedUrl ?: return
        val errorHost = Uri.parse(error.url).host
        val mainFrame = error.url == requested || (errorHost != null && errorHost == Uri.parse(requested).host && tab.isLoading)
        if (!mainFrame) return
        tab.nav.onError("SSL certificate error (${sslErrorName(error.primaryError)})")
        uiHost?.showMessage(app.getString(R.string.ssl_blocked, errorHost ?: error.url))
        onTabChanged(tab)
    }

    /** The renderer died (crash or low memory): replace the tab's WebView and reload it. */
    fun onRendererGone(tab: Tab, view: WebView, crashed: Boolean) {
        if (tab.webView !== view || tab !in tabs) return
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
        tab.webView = newWebView(tab)
        tab.progress = 100
        val url = tab.url.ifBlank { START_PAGE_URL }
        if (tab === activeTab) {
            load(tab, url)
            showActive()
        } else {
            tab.pendingUrl = url
        }
        val why = if (crashed) "crashed" else "was stopped by Android to free memory"
        agentState.addNote("The page's renderer $why; tab #${tab.id} was reloaded.")
        uiHost?.showMessage(app.getString(R.string.renderer_restarted))
        publish()
    }

    /** Links to other apps: never while Claude is acting; otherwise only on a person's tap. */
    fun handleExternalLink(tab: Tab, uri: Uri, userInitiated: Boolean) {
        if (agentState.isAgentWindow) {
            agentState.addNote("Blocked a link that would open another app (${uri.scheme}:).")
            return
        }
        val host = uiHost ?: return
        if (!userInitiated || !activityResumed) return
        host.openExternal(uri)?.let { fallback -> load(tab, fallback) }
    }

    fun clearCookiesAndSiteData() {
        CookieManager.getInstance().removeAllCookies(null)
        CookieManager.getInstance().flush()
        WebStorage.getInstance().deleteAllData()
    }

    fun clearCache() {
        ensureStarted()
        activeTab?.webView?.clearCache(true)
    }

    fun clearTabHistories() = tabs.forEach { it.webView.clearHistory() }

    private fun activate(tab: Tab) {
        activeTab = tab
        tab.pendingUrl?.let { load(tab, it) }
        showActive()
        persist()
        publish()
    }

    private fun showActive() {
        val target = container ?: return
        val view = activeTab?.webView ?: return
        if (view.parent === target && target.childCount == 1) return
        (view.parent as? ViewGroup)?.removeView(view)
        target.removeAllViews()
        target.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }

    private fun createTab(pendingUrl: String?): Tab {
        val tab = Tab(nextId++, pendingUrl.orEmpty())
        tab.pendingUrl = pendingUrl
        tab.webView = newWebView(tab)
        return tab
    }

    private fun newWebView(tab: Tab): LedonWebView {
        val context = MutableContextWrapper(app)
        activity?.let { context.baseContext = it }
        val view = LedonWebView(context) { agentState.agentMode.value }
        WebViewSetup.configure(view, tab.desktopMode)
        view.webViewClient = LedonWebViewClient(this, tab, history)
        view.webChromeClient = LedonChromeClient(this, tab, agentState)
        view.setDownloadListener(downloads.listener())
        if (paused) view.onPause()
        return view
    }

    private fun setBaseContext(view: WebView, base: Context) {
        (view.context as? MutableContextWrapper)?.baseContext = base
    }

    private fun destroy(tab: Tab) {
        val view = tab.webView
        (view.parent as? ViewGroup)?.removeView(view)
        view.stopLoading()
        view.destroy()
    }

    private fun rememberSize(width: Int, height: Int) {
        if (width > 0 && height > 0 && prefs.containerSize != (width to height)) prefs.containerSize = width to height
    }

    private fun persist() {
        if (!started) return
        val urls = tabs.map { tab ->
            val url = tab.pendingUrl ?: tab.currentUrl
            if (HistoryStore.isRecordable(url)) url else ""
        }
        prefs.saveTabs(Prefs.SavedTabs(urls, tabs.indexOf(activeTab).coerceAtLeast(0)))
    }

    private fun publish() {
        _state.value = BrowserState(tabs.map { it.info() }, activeTab?.id)
    }

    private fun sslErrorName(code: Int): String = when (code) {
        SslError.SSL_EXPIRED -> "certificate expired"
        SslError.SSL_IDMISMATCH -> "name mismatch"
        SslError.SSL_NOTYETVALID -> "certificate not yet valid"
        SslError.SSL_UNTRUSTED -> "untrusted certificate"
        SslError.SSL_DATE_INVALID -> "invalid date"
        else -> "invalid certificate"
    }
}
