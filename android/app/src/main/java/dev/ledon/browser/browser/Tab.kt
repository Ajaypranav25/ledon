package dev.ledon.browser.browser

/** The local start page; never recorded in history and shown as an empty address bar. */
const val START_PAGE_URL = "file:///android_asset/start.html"

fun isStartPage(url: String?): Boolean = url == START_PAGE_URL

/**
 * Main-frame navigation counters for one tab, fed by its WebViewClient. Tools take a [NavMark]
 * before acting so they wait for the navigation that started after the action.
 */
class NavTracker {
    var startedSeq = 0
        private set
    var finishedSeq = 0
        private set
    var errorSeq = 0
        private set
    var httpSeq = 0
        private set
    var historySeq = 0
        private set
    var lastError: String? = null
        private set
    var lastHttpStatus = 0
        private set
    var requestedUrl: String? = null
        private set

    val isLoading: Boolean get() = startedSeq > finishedSeq

    fun mark() = NavMark(startedSeq, errorSeq, httpSeq, historySeq)

    fun onRequested(url: String) {
        requestedUrl = url
    }

    fun onStarted() {
        startedSeq++
    }

    fun onFinished() {
        finishedSeq = startedSeq
    }

    fun onError(description: String) {
        errorSeq++
        lastError = description
    }

    fun onHttpError(status: Int) {
        httpSeq++
        lastHttpStatus = status
    }

    fun onHistoryUpdated() {
        historySeq++
    }
}

data class NavMark(val started: Int, val errors: Int, val http: Int, val history: Int)

/** One browser tab. Mutated only on the main thread. */
class Tab(val id: Int, initialUrl: String) {
    lateinit var webView: LedonWebView
        internal set

    var title = ""
    var url = initialUrl
    var progress = 100
    var desktopMode = false

    /** A restored tab's URL, loaded when the tab is first activated. */
    var pendingUrl: String? = null
    val nav = NavTracker()

    val isLoading: Boolean get() = nav.isLoading || progress < 100

    /** The URL the WebView reports, falling back to the last known one. */
    val currentUrl: String get() = webView.url ?: url

    fun info() = TabInfo(
        id = id,
        title = title,
        url = currentUrl,
        progress = progress,
        loading = isLoading,
        canGoBack = webView.canGoBack(),
        canGoForward = webView.canGoForward(),
        desktopMode = desktopMode,
    )
}

/** Immutable tab snapshot for the UI. */
data class TabInfo(
    val id: Int,
    val title: String,
    val url: String,
    val progress: Int,
    val loading: Boolean,
    val canGoBack: Boolean,
    val canGoForward: Boolean,
    val desktopMode: Boolean,
)

data class BrowserState(val tabs: List<TabInfo>, val activeId: Int?) {
    val active: TabInfo? get() = tabs.firstOrNull { it.id == activeId }
}
