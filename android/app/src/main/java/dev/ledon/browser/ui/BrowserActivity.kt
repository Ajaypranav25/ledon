package dev.ledon.browser.ui

import android.content.DialogInterface
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.PopupMenu
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isInvisible
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import dev.ledon.browser.BuildConfig
import dev.ledon.browser.R
import dev.ledon.browser.agent.AgentController
import dev.ledon.browser.browser.BrowserEngine
import dev.ledon.browser.browser.BrowserState
import dev.ledon.browser.browser.Tab
import dev.ledon.browser.browser.UrlInput
import dev.ledon.browser.browser.UrlInputResult
import dev.ledon.browser.browser.isStartPage
import dev.ledon.browser.databinding.ActivityBrowserBinding
import dev.ledon.browser.history.HistoryStore
import dev.ledon.browser.ledon
import kotlinx.coroutines.launch

/** The browser screen. Tabs and WebViews live in [BrowserEngine]; this shows the active one. */
class BrowserActivity : AppCompatActivity() {
    private lateinit var binding: ActivityBrowserBinding
    private lateinit var uiHost: ActivityUiHost
    private val agentToggle = AgentToggleFlow(this, { this }, { text -> uiHost.showMessage(text) })
    private lateinit var tabSwitcher: TabSwitcher
    private var nightMode = 0
    private val engine: BrowserEngine get() = ledon.engine
    private val backCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() = onBackGesture()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        binding = ActivityBrowserBinding.inflate(layoutInflater)
        setContentView(binding.root)
        binding.root.padForSystemBars()
        nightMode = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        uiHost = ActivityUiHost(this, binding.webContainer)
        tabSwitcher = TabSwitcher(this, engine) { focusAddressBar() }
        AgentBanner(this, binding, ledon.agentState) { agentToggle.turnOff() }.bind()
        setUpAddressBar()
        binding.tabsButton.setOnClickListener { tabSwitcher.show() }
        binding.menuButton.setOnClickListener { showMenu(it) }
        onBackPressedDispatcher.addCallback(this, backCallback)
        engine.attach(binding.webContainer, this, uiHost)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch { engine.state.collect(::render) }
                launch { ledon.agentState.agentMode.collect { updateKeepScreenOn() } }
            }
        }
        if (savedInstanceState == null) handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        engine.onUiShown()
    }

    override fun onResume() {
        super.onResume()
        engine.activityResumed = true
        updateKeepScreenOn()
    }

    override fun onPause() {
        engine.activityResumed = false
        super.onPause()
    }

    override fun onStop() {
        super.onStop()
        engine.onUiHidden(this)
    }

    override fun onDestroy() {
        tabSwitcher.dismiss()
        uiHost.dispose()
        engine.detach(this)
        super.onDestroy()
    }

    /** uiMode is in configChanges so WebViews survive; only a day/night switch rebuilds the UI. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if ((newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK) != nightMode) recreate()
    }

    private fun handleIntent(intent: Intent?) {
        if (intent?.action != Intent.ACTION_VIEW) return
        val data = intent.data ?: return
        when (data.scheme?.lowercase()) {
            "http", "https" -> {
                val tab = engine.newTab(data.toString())
                // Claude's next call would act on a tab it did not open: say so in its result.
                ledon.agentState.noteForNextCall("Another app opened tab #${tab.id} ($data) and Ledon switched to it.")
            }
            "ledon" -> confirmPairing(intent.dataString.orEmpty())
        }
    }

    private fun confirmPairing(link: String) {
        when (val result = PairingLink.parse(link, allowLoopback = BuildConfig.DEBUG)) {
            is PairingLink.Result.Invalid -> uiHost.showMessage(getString(R.string.pair_invalid, result.reason))
            is PairingLink.Result.Ok -> showPairingDialog(result)
        }
    }

    /**
     * Pairing decides which relay may drive the browser, so it takes a deliberate tap: the dialog
     * names the relay's scheme, host and port (and the relay it replaces), the Pair button comes
     * alive only after a moment and ignores taps through overlays, and agent mode is switched off
     * afterwards so the person turns it on again knowingly.
     */
    private fun showPairingDialog(result: PairingLink.Result.Ok) {
        val prefs = ledon.prefs
        val target = PairingLink.displayOrigin(result.relayUrl)
        val current = prefs.relayUrl.takeIf { it.isNotEmpty() }?.let(PairingLink::displayOrigin)
        val message = if (current != null && current != target) {
            getString(R.string.pair_message_replace, target, current)
        } else {
            getString(R.string.pair_message, target)
        }
        val dialog = MaterialAlertDialogBuilder(this)
            .setTitle(R.string.pair_title)
            .setMessage(message)
            .setPositiveButton(R.string.pair) { _, _ ->
                prefs.savePairing(result.relayUrl, result.token)
                if (prefs.agentEnabled) AgentController.setEnabled(this, false)
                uiHost.showMessage(getString(R.string.paired, target))
            }
            .setNegativeButton(android.R.string.cancel, null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(DialogInterface.BUTTON_POSITIVE)?.apply {
                filterTouchesWhenObscured = true
                isEnabled = false
                postDelayed({ isEnabled = true }, PAIR_BUTTON_DELAY_MS)
            }
        }
        dialog.show()
    }

    private fun setUpAddressBar() {
        val bar = binding.addressBar
        bar.setAdapter(AddressSuggestions(this, ledon.history))
        bar.setOnEditorActionListener { _, actionId, event ->
            val enter = event != null && event.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN
            if (actionId == EditorInfo.IME_ACTION_GO || enter) {
                submit(bar.text.toString())
                true
            } else {
                false
            }
        }
        bar.setOnItemClickListener { parent, _, position, _ ->
            (parent.getItemAtPosition(position) as? HistoryStore.Visit)?.let { submit(it.url) }
        }
        bar.setOnFocusChangeListener { _, hasFocus ->
            if (!hasFocus) render(engine.state.value)
            updateBackCallback()
        }
    }

    private fun submit(raw: String) {
        when (val result = UrlInput.normalize(raw, ledon.prefs.searchEngine)) {
            is UrlInputResult.Load -> {
                engine.loadInActive(result.url)
                clearAddressFocus()
            }
            is UrlInputResult.Rejected -> uiHost.showMessage(getString(R.string.scheme_blocked, result.scheme))
            UrlInputResult.Empty -> Unit
        }
    }

    private fun render(state: BrowserState) {
        val count = state.tabs.size
        binding.tabCount.text = if (count < MAX_TAB_COUNT_SHOWN) count.toString() else getString(R.string.tab_count_many)
        binding.tabsButton.contentDescription = getString(R.string.tabs_button, count)
        val active = state.active
        val loading = active != null && active.loading && active.progress < 100
        binding.progress.isInvisible = !loading
        if (active != null && loading) binding.progress.setProgressCompat(active.progress, true)
        if (!binding.addressBar.hasFocus()) {
            val text = displayUrl(active?.url)
            if (binding.addressBar.text.toString() != text) binding.addressBar.setText(text, false)
        }
        updateBackCallback()
    }

    private fun displayUrl(url: String?): String =
        if (url == null || isStartPage(url) || url.equals("about:blank", ignoreCase = true)) "" else url

    private fun updateBackCallback() {
        backCallback.isEnabled = binding.addressBar.hasFocus() || engine.activeTab?.webView?.canGoBack() == true
    }

    private fun onBackGesture() {
        val webView = engine.activeTab?.webView
        when {
            binding.addressBar.hasFocus() -> clearAddressFocus()
            webView != null && webView.canGoBack() -> webView.goBack()
            else -> {
                backCallback.isEnabled = false
                onBackPressedDispatcher.onBackPressed()
            }
        }
    }

    private fun focusAddressBar() {
        binding.addressBar.requestFocus()
        WindowCompat.getInsetsController(window, binding.addressBar).show(WindowInsetsCompat.Type.ime())
    }

    private fun clearAddressFocus() {
        binding.addressBar.dismissDropDown()
        WindowCompat.getInsetsController(window, binding.addressBar).hide(WindowInsetsCompat.Type.ime())
        binding.addressBar.clearFocus()
        engine.activeTab?.webView?.requestFocus()
    }

    private fun showMenu(anchor: View) {
        val info = engine.activeTab?.info()
        PopupMenu(this, anchor).apply {
            menuInflater.inflate(R.menu.browser_menu, menu)
            menu.findItem(R.id.action_back).isEnabled = info?.canGoBack == true
            menu.findItem(R.id.action_forward).isEnabled = info?.canGoForward == true
            menu.findItem(R.id.action_reload).setTitle(if (info?.loading == true) R.string.stop else R.string.reload)
            menu.findItem(R.id.action_desktop).isChecked = info?.desktopMode == true
            menu.findItem(R.id.action_share).isEnabled = HistoryStore.isRecordable(info?.url)
            menu.findItem(R.id.action_agent).isChecked = ledon.agentState.agentMode.value
            setOnMenuItemClickListener { item ->
                onMenuItem(item.itemId)
                true
            }
            show()
        }
    }

    private fun onMenuItem(id: Int) {
        val tab = engine.activeTab
        when (id) {
            R.id.action_back -> tab?.webView?.goBack()
            R.id.action_forward -> tab?.webView?.goForward()
            R.id.action_reload -> tab?.let { if (it.isLoading) it.webView.stopLoading() else it.webView.reload() }
            R.id.action_new_tab -> {
                engine.newTab(null)
                focusAddressBar()
            }
            R.id.action_tabs -> tabSwitcher.show()
            R.id.action_history -> startActivity(Intent(this, HistoryActivity::class.java))
            R.id.action_desktop -> tab?.let { engine.setDesktopMode(it, !it.desktopMode) }
            R.id.action_share -> tab?.let(::share)
            R.id.action_agent -> if (ledon.agentState.agentMode.value) agentToggle.turnOff() else agentToggle.turnOn()
            R.id.action_settings -> startActivity(Intent(this, SettingsActivity::class.java))
        }
    }

    private fun share(tab: Tab) {
        val url = tab.currentUrl
        if (!HistoryStore.isRecordable(url)) return
        val send = Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, url)
            .putExtra(Intent.EXTRA_SUBJECT, tab.title)
        startActivity(Intent.createChooser(send, getString(R.string.share_link)))
    }

    private fun updateKeepScreenOn() {
        val keepOn = ledon.agentState.agentMode.value && ledon.prefs.keepScreenOn
        if (keepOn) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private companion object {
        const val PAIR_BUTTON_DELAY_MS = 1_000L
        const val MAX_TAB_COUNT_SHOWN = 100
    }
}
