package dev.ledon.browser.browser

import android.net.Uri
import android.os.Message
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import dev.ledon.browser.agent.AgentState

/** Progress, titles, popups, JavaScript dialogs, file chooser and permission prompts for one tab. */
class LedonChromeClient(
    private val engine: BrowserEngine,
    private val tab: Tab,
    private val agentState: AgentState,
) : WebChromeClient() {

    override fun onProgressChanged(view: WebView, newProgress: Int) {
        tab.progress = newProgress
        engine.onTabChanged(tab)
    }

    override fun onReceivedTitle(view: WebView, title: String?) {
        engine.onTitle(tab, view.url, title.orEmpty())
    }

    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean =
        engine.adoptPopup(tab, resultMsg)

    override fun onCloseWindow(window: WebView) {
        if (engine.closeTab(tab.id)) agentState.addNote("The page closed its own tab #${tab.id}.")
    }

    override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult): Boolean =
        handle(JsDialog.Alert(originOf(url), message.orEmpty(), result))

    override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult): Boolean =
        handle(JsDialog.Confirm(originOf(url), message.orEmpty(), result))

    override fun onJsPrompt(
        view: WebView,
        url: String?,
        message: String?,
        defaultValue: String?,
        result: JsPromptResult,
    ): Boolean = handle(JsDialog.Prompt(originOf(url), message.orEmpty(), defaultValue.orEmpty(), result))

    override fun onJsBeforeUnload(view: WebView, url: String?, message: String?, result: JsResult): Boolean =
        handle(JsDialog.BeforeUnload(originOf(url), message.orEmpty(), result))

    /** Always returns true: the dialog is answered here or by the Activity, never by WebView. */
    private fun handle(dialog: JsDialog): Boolean {
        if (agentState.isAgentWindow) {
            agentState.addNote(JsDialogs.autoAnswer(dialog))
            return true
        }
        val host = engine.uiHost
        if (host == null) dialog.cancel() else host.showJsDialog(dialog)
        return true
    }

    override fun onShowFileChooser(
        webView: WebView,
        filePathCallback: ValueCallback<Array<Uri>>,
        fileChooserParams: FileChooserParams,
    ): Boolean {
        if (agentState.isAgentWindow) {
            agentState.addNote("The page opened a file picker; only the person holding the phone can choose a file.")
        }
        return engine.uiHost?.showFileChooser(filePathCallback, fileChooserParams) ?: false
    }

    override fun onPermissionRequest(request: PermissionRequest) {
        // Camera and microphone are never granted to pages.
        request.deny()
    }

    override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback?) {
        callback?.invoke(origin, false, false)
    }

    private fun originOf(url: String?): String? = url?.let { Uri.parse(it).host }
}
