package dev.ledon.browser.browser

import android.net.Uri
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import dev.ledon.browser.agent.tools.ResultText

/** What the engine needs from the Activity that is currently showing the browser. */
interface BrowserUiHost {
    fun showMessage(text: String)

    /** Shows [dialog] and resolves its JsResult exactly once. */
    fun showJsDialog(dialog: JsDialog)

    fun showFileChooser(
        callback: ValueCallback<Array<Uri>>,
        params: WebChromeClient.FileChooserParams,
    ): Boolean

    /** Hands [uri] to another app; returns a web fallback URL to load instead, if there is one. */
    fun openExternal(uri: Uri): String?
}

/** A JavaScript dialog raised by a page. */
sealed interface JsDialog {
    val origin: String?
    val message: String

    fun cancel()

    data class Alert(override val origin: String?, override val message: String, val result: JsResult) : JsDialog {
        override fun cancel() = result.cancel()
    }

    data class Confirm(override val origin: String?, override val message: String, val result: JsResult) : JsDialog {
        override fun cancel() = result.cancel()
    }

    data class Prompt(
        override val origin: String?,
        override val message: String,
        val defaultValue: String,
        val result: JsPromptResult,
    ) : JsDialog {
        override fun cancel() = result.cancel()
    }

    data class BeforeUnload(override val origin: String?, override val message: String, val result: JsResult) : JsDialog {
        override fun cancel() = result.cancel()
    }
}

object JsDialogs {
    /**
     * During an agent call (and 5 s after): alert is dismissed, confirm and prompt are answered
     * Cancel, beforeunload lets the page leave. Returns the note for the call's result.
     */
    fun autoAnswer(dialog: JsDialog): String = when (dialog) {
        is JsDialog.Alert -> {
            dialog.result.confirm()
            "alert(${ResultText.quote(dialog.message)}) was dismissed."
        }
        is JsDialog.Confirm -> {
            dialog.result.cancel()
            "confirm(${ResultText.quote(dialog.message)}) was dismissed (answered Cancel)."
        }
        is JsDialog.Prompt -> {
            dialog.result.cancel()
            "prompt(${ResultText.quote(dialog.message)}) was dismissed (answered Cancel)."
        }
        is JsDialog.BeforeUnload -> {
            dialog.result.confirm()
            "The page asked to confirm leaving (beforeunload); Ledon let it leave."
        }
    }
}
