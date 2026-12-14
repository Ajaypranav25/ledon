package dev.ledon.browser.browser

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import dev.ledon.browser.history.HistoryStore

/** Navigation policy, main-frame load tracking and history recording for one tab. */
class LedonWebViewClient(
    private val engine: BrowserEngine,
    private val tab: Tab,
    private val history: HistoryStore,
) : WebViewClient() {

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val uri = request.url
        if (isWebContent(uri)) {
            if (request.isForMainFrame) tab.nav.onRequested(uri.toString())
            return false
        }
        if (request.isForMainFrame) {
            // Only a real tap counts. A server redirect is not a gesture of its own (WebView carries the
            // original navigation's gesture through redirects), or a page could 302 into another app.
            engine.handleExternalLink(tab, uri, userInitiated = request.hasGesture())
        }
        return true
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        tab.nav.onStarted()
        if (url != null) tab.url = url
        engine.onTabChanged(tab)
    }

    override fun onPageFinished(view: WebView, url: String?) {
        tab.nav.onFinished()
        if (url != null) tab.url = url
        engine.onPageFinished(tab)
    }

    override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
        tab.nav.onHistoryUpdated()
        if (url != null) {
            tab.url = url
            // The title arrives later through onReceivedTitle and is filled in then.
            if (!isReload && HistoryStore.isRecordable(url)) history.recordAsync(url, "")
        }
        engine.onTabChanged(tab)
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (!request.isForMainFrame) return
        tab.nav.onError(error.description?.toString()?.takeIf { it.isNotBlank() } ?: "network error ${error.errorCode}")
        engine.onTabChanged(tab)
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (request.isForMainFrame) tab.nav.onHttpError(response.statusCode)
    }

    // Certificate errors are never bypassed: the load is cancelled and the person is told.
    @SuppressLint("WebViewClientOnReceivedSslError")
    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
        handler.cancel()
        engine.onSslError(tab, error)
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        engine.onRendererGone(tab, view, detail.didCrash())
        return true
    }

    private fun isWebContent(uri: Uri): Boolean = when (uri.scheme?.lowercase()) {
        "http", "https", "data" -> true
        // blob: URLs are page-generated content of the same origin (e.g. a PDF opened in a new tab).
        "blob" -> true
        "about" -> uri.toString().equals("about:blank", ignoreCase = true)
        else -> false
    }
}
