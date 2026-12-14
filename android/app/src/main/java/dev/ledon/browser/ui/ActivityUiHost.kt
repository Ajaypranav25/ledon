package dev.ledon.browser.ui

import android.content.ActivityNotFoundException
import android.net.Uri
import android.view.View
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.EditText
import android.widget.FrameLayout
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.snackbar.Snackbar
import dev.ledon.browser.R
import dev.ledon.browser.browser.BrowserUiHost
import dev.ledon.browser.browser.JsDialog

/** The browser screen's side of [BrowserUiHost]. Create it in onCreate (it registers a launcher). */
class ActivityUiHost(private val activity: AppCompatActivity, private val anchor: View) : BrowserUiHost {
    private var pendingChooser: ValueCallback<Array<Uri>>? = null
    private var openDialog: AlertDialog? = null
    private val chooserLauncher = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val callback = pendingChooser ?: return@registerForActivityResult
        pendingChooser = null
        callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
    }

    override fun showMessage(text: String) {
        Snackbar.make(anchor, text, Snackbar.LENGTH_LONG).show()
    }

    override fun showJsDialog(dialog: JsDialog) {
        if (activity.isFinishing || activity.isDestroyed) {
            dialog.cancel()
            return
        }
        openDialog?.dismiss()
        var resolved = false
        fun resolve(action: () -> Unit) {
            if (!resolved) {
                resolved = true
                action()
            }
        }
        val title = when {
            dialog is JsDialog.BeforeUnload -> activity.getString(R.string.leave_page_title)
            dialog.origin != null -> activity.getString(R.string.js_dialog_title, dialog.origin)
            else -> activity.getString(R.string.js_dialog_title_generic)
        }
        val builder = MaterialAlertDialogBuilder(activity).setTitle(title)
        when (dialog) {
            is JsDialog.Alert -> builder.setMessage(dialog.message)
                .setPositiveButton(android.R.string.ok) { _, _ -> resolve { dialog.result.confirm() } }
            is JsDialog.Confirm -> builder.setMessage(dialog.message)
                .setPositiveButton(android.R.string.ok) { _, _ -> resolve { dialog.result.confirm() } }
                .setNegativeButton(android.R.string.cancel) { _, _ -> resolve { dialog.result.cancel() } }
            is JsDialog.Prompt -> {
                val input = EditText(activity).apply {
                    setText(dialog.defaultValue)
                    setSingleLine()
                    selectAll()
                }
                val pad = (PROMPT_PADDING_DP * activity.resources.displayMetrics.density).toInt()
                val frame = FrameLayout(activity).apply {
                    setPadding(pad, 0, pad, 0)
                    addView(input)
                }
                builder.setMessage(dialog.message).setView(frame)
                    .setPositiveButton(android.R.string.ok) { _, _ -> resolve { dialog.result.confirm(input.text.toString()) } }
                    .setNegativeButton(android.R.string.cancel) { _, _ -> resolve { dialog.result.cancel() } }
            }
            is JsDialog.BeforeUnload -> builder.setMessage(R.string.leave_page_message)
                .setPositiveButton(R.string.leave) { _, _ -> resolve { dialog.result.confirm() } }
                .setNegativeButton(R.string.stay) { _, _ -> resolve { dialog.result.cancel() } }
        }
        // Back, outside taps and dismissal on rotation all answer the dialog exactly once.
        builder.setOnDismissListener {
            resolve { dialog.cancel() }
            openDialog = null
        }
        openDialog = builder.show()
    }

    override fun showFileChooser(
        callback: ValueCallback<Array<Uri>>,
        params: WebChromeClient.FileChooserParams,
    ): Boolean {
        pendingChooser?.onReceiveValue(null)
        pendingChooser = callback
        return try {
            chooserLauncher.launch(params.createIntent())
            true
        } catch (e: ActivityNotFoundException) {
            pendingChooser = null
            showMessage(activity.getString(R.string.no_file_picker))
            false
        }
    }

    override fun openExternal(uri: Uri): String? {
        val target = ExternalLinks.resolve(uri)
        if (target == null) {
            showMessage(activity.getString(R.string.no_app_for_link))
            return null
        }
        return try {
            activity.startActivity(target.intent)
            null
        } catch (e: ActivityNotFoundException) {
            target.fallbackUrl ?: null.also { showMessage(activity.getString(R.string.no_app_for_link)) }
        } catch (e: SecurityException) {
            showMessage(activity.getString(R.string.no_app_for_link))
            null
        }
    }

    /** Answers anything still open; called when the Activity is destroyed. */
    fun dispose() {
        pendingChooser?.onReceiveValue(null)
        pendingChooser = null
        openDialog?.dismiss()
        openDialog = null
    }

    private companion object {
        const val PROMPT_PADDING_DP = 20
    }
}
