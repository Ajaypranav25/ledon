package dev.ledon.browser.browser

import android.annotation.SuppressLint
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature

/** WebView settings for every tab. Ledon never uses addJavascriptInterface. */
object WebViewSetup {
    private val PLATFORM = Regex("\\([^)]*\\)")
    private val VERSION_TOKEN = Regex(" Version/[\\d.]+")

    @SuppressLint("SetJavaScriptEnabled")
    fun configure(view: WebView, desktopMode: Boolean) {
        with(view.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = false
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = true
            safeBrowsingEnabled = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            // Takes effect only while the app's theme is dark, i.e. when Ledon is in dark mode.
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(view.settings, true)
        }
        applyDesktopMode(view, desktopMode)
    }

    /** Desktop site: a desktop user agent; the wide viewport is on for every tab already. */
    fun applyDesktopMode(view: WebView, on: Boolean) {
        view.settings.userAgentString =
            if (on) desktopUserAgent(WebSettings.getDefaultUserAgent(view.context)) else null
        view.settings.useWideViewPort = true
    }

    internal fun desktopUserAgent(mobileUserAgent: String): String =
        mobileUserAgent.replaceFirst(PLATFORM, "(X11; Linux x86_64)")
            .replace(VERSION_TOKEN, "")
            .replace(" Mobile", "")
}
