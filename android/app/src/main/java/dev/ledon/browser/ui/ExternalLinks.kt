package dev.ledon.browser.ui

import android.content.Intent
import android.net.Uri
import dev.ledon.browser.BuildConfig
import java.net.URISyntaxException

/** Turns a non-web link (intent:, market:, tel:, mailto:, …) into a safe Intent for another app. */
object ExternalLinks {
    data class Target(val intent: Intent, val fallbackUrl: String?)

    /**
     * Schemes that are never handed to other apps: local files, content providers, scripts, and
     * Ledon's own `ledon:` links. A web page must never reach the pairing flow (re-pairing points
     * the agent at another relay); pairing links work only when opened from outside Ledon.
     */
    private val BLOCKED = setOf("file", "content", "javascript", "data", "blob", "about", "http", "https", "ledon")

    private const val GRANT_FLAGS = Intent.FLAG_GRANT_READ_URI_PERMISSION or
        Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
        Intent.FLAG_GRANT_PREFIX_URI_PERMISSION

    /** Returns null for links that must not leave the browser. */
    fun resolve(uri: Uri): Target? {
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme in BLOCKED) return null
        if (scheme != "intent" && scheme != "android-app") {
            return Target(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE), null)
        }
        val flags = if (scheme == "intent") Intent.URI_INTENT_SCHEME else Intent.URI_ANDROID_APP_SCHEME
        val intent = try {
            Intent.parseUri(uri.toString(), flags)
        } catch (e: URISyntaxException) {
            return null
        }
        // Like Chrome: only BROWSABLE activities, no explicit component or selector, no URI grants.
        intent.addCategory(Intent.CATEGORY_BROWSABLE)
        intent.component = null
        intent.selector = null
        intent.flags = intent.flags and GRANT_FLAGS.inv()
        if (intent.data?.scheme?.lowercase() in setOf("file", "content", "javascript", "ledon")) return null
        // Nothing a page links to may come back into Ledon itself (pairing, or tabs it did not ask for).
        if (intent.`package` == BuildConfig.APPLICATION_ID) return null
        val fallback = intent.getStringExtra("browser_fallback_url")
            ?.takeIf { it.startsWith("https://", ignoreCase = true) || it.startsWith("http://", ignoreCase = true) }
        return Target(intent, fallback)
    }
}
