package dev.ledon.browser.browser

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.text.format.Formatter
import android.util.Log
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.URLUtil
import dev.ledon.browser.R
import dev.ledon.browser.agent.AgentState

/** Hands page downloads to DownloadManager, with the page's cookies and user agent. */
class Downloads(
    private val context: Context,
    private val agentState: AgentState,
    private val host: () -> BrowserUiHost?,
) {
    fun listener() = DownloadListener { url, userAgent, contentDisposition, mimeType, contentLength ->
        enqueue(url, userAgent, contentDisposition, mimeType, contentLength)
    }

    private fun enqueue(url: String, userAgent: String?, disposition: String?, mimeType: String?, length: Long) {
        val uri = Uri.parse(url)
        val scheme = uri.scheme?.lowercase().orEmpty()
        if (scheme != "http" && scheme != "https") {
            agentState.addNote("The page tried to download a $scheme: file, which Ledon cannot save.")
            host()?.showMessage(context.getString(R.string.download_unsupported, "$scheme:"))
            return
        }
        val fileName = URLUtil.guessFileName(url, disposition, mimeType)
        if (agentState.isAgentWindow) {
            // Files land in the public Downloads folder, so saving one is the person's decision,
            // not something a page (or a prompt-injected agent) can trigger during an agent action.
            agentState.addNote(
                "The page started a download of $fileName. Ledon did not save it: downloads during agent " +
                    "actions need the person, who can tap the link themselves.",
            )
            host()?.showMessage(context.getString(R.string.download_blocked_agent, fileName))
            return
        }
        try {
            val request = DownloadManager.Request(uri).apply {
                mimeType?.let { setMimeType(it) }
                CookieManager.getInstance().getCookie(url)?.let { addRequestHeader("Cookie", it) }
                if (!userAgent.isNullOrEmpty()) addRequestHeader("User-Agent", userAgent)
                setTitle(fileName)
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                } else {
                    // Before Android 10 the public Downloads folder needs a storage permission.
                    setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, fileName)
                }
            }
            context.getSystemService(DownloadManager::class.java).enqueue(request)
        } catch (e: RuntimeException) {
            Log.w(TAG, "Could not start a download: ${e.javaClass.simpleName}")
            agentState.addNote("A download of $fileName could not be started.")
            host()?.showMessage(context.getString(R.string.download_failed))
            return
        }
        val size = if (length > 0) " (${Formatter.formatShortFileSize(context, length)})" else ""
        agentState.addNote("A download started: $fileName$size, saved to Downloads.")
        host()?.showMessage(context.getString(R.string.download_started, fileName))
    }

    private companion object {
        const val TAG = "LedonDownloads"
    }
}
