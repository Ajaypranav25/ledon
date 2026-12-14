package dev.ledon.browser.ui

import android.Manifest
import android.content.pm.PackageManager
import android.database.sqlite.SQLiteException
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.preference.EditTextPreference
import androidx.preference.Preference
import androidx.preference.PreferenceFragmentCompat
import androidx.preference.SwitchPreferenceCompat
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import dev.ledon.browser.BuildConfig
import dev.ledon.browser.Prefs
import dev.ledon.browser.R
import dev.ledon.browser.agent.ConnectionText
import dev.ledon.browser.agent.RelayUrl
import dev.ledon.browser.agent.RelayUrlResult
import dev.ledon.browser.ledon
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class SettingsFragment : PreferenceFragmentCompat() {
    private var testJob: Job? = null
    private val notificationLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (!granted) BackgroundReliability.openNotificationSettings(requireActivity())
        refreshStatus()
    }
    private val agentToggle = AgentToggleFlow(this, { requireActivity() }, { text -> toast(text) }, openSettingsWhenUnconfigured = false)

    override fun onCreatePreferences(savedInstanceState: Bundle?, rootKey: String?) {
        setPreferencesFromResource(R.xml.preferences, rootKey)
        setUpAgentSwitch()
        setUpAgent()
        setUpBackground()
        setUpBrowser()
        find<Preference>(KEY_VERSION).summary = BuildConfig.VERSION_NAME
    }

    override fun onResume() {
        super.onResume()
        refreshStatus()
    }

    /** Agent mode on/off, mirroring the shared state; the summary shows the relay connection. */
    private fun setUpAgentSwitch() {
        val switch = find<SwitchPreferenceCompat>(KEY_AGENT_MODE)
        val agentState = requireContext().ledon.agentState
        switch.setOnPreferenceChangeListener { _, value ->
            if (value == true) agentToggle.turnOn() else agentToggle.turnOff()
            false // the collector below moves the switch once agent mode really changed
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                combine(agentState.agentMode, agentState.connection, ::Pair).collect { (on, connection) ->
                    switch.isChecked = on
                    switch.summary = ConnectionText.describe(requireContext(), connection)
                }
            }
        }
    }

    private fun setUpAgent() {
        val relay = find<EditTextPreference>(Prefs.KEY_RELAY_URL)
        relay.setOnBindEditTextListener { field ->
            field.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            field.hint = getString(R.string.pref_relay_url_hint)
            field.setSelection(field.text.length)
        }
        relay.summaryProvider = Preference.SummaryProvider<EditTextPreference> { pref ->
            pref.text?.trim()?.takeIf { it.isNotEmpty() } ?: getString(R.string.not_set)
        }
        relay.setOnPreferenceChangeListener { _, value ->
            val text = (value as? String)?.trim().orEmpty()
            val result = if (text.isEmpty()) null else RelayUrl.deviceSocketUrl(text, BuildConfig.DEBUG)
            if (result is RelayUrlResult.Invalid) toast(getString(R.string.invalid_relay_url, result.reason))
            result !is RelayUrlResult.Invalid
        }
        val token = find<EditTextPreference>(Prefs.KEY_DEVICE_TOKEN)
        token.setOnBindEditTextListener { field ->
            field.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            field.setSelection(field.text.length)
        }
        // The token itself is never shown.
        token.summaryProvider = Preference.SummaryProvider<EditTextPreference> { pref ->
            getString(if (pref.text.isNullOrBlank()) R.string.not_set else R.string.pref_token_set)
        }
        find<Preference>(KEY_TEST).setOnPreferenceClickListener { pref ->
            if (testJob?.isActive != true) {
                pref.summary = getString(R.string.pref_testing)
                testJob = lifecycleScope.launch {
                    pref.summary = ConnectionTester(requireContext().applicationContext).run()
                }
            }
            true
        }
    }

    private fun setUpBackground() {
        find<Preference>(KEY_NOTIFICATIONS).setOnPreferenceClickListener {
            val needsRequest = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(requireContext(), Manifest.permission.POST_NOTIFICATIONS) !=
                PackageManager.PERMISSION_GRANTED
            if (needsRequest) {
                notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            } else {
                BackgroundReliability.openNotificationSettings(requireActivity())
            }
            true
        }
        find<Preference>(KEY_BATTERY).setOnPreferenceClickListener {
            if (BackgroundReliability.isIgnoringBatteryOptimizations(requireContext())) {
                BackgroundReliability.openBatterySettings(requireActivity())
            } else {
                BackgroundReliability.requestIgnoreBatteryOptimizations(requireActivity())
            }
            true
        }
        val xiaomi = BackgroundReliability.isXiaomiFamily()
        find<Preference>(KEY_AUTOSTART).apply {
            isVisible = xiaomi
            setOnPreferenceClickListener {
                BackgroundReliability.openAutostart(requireActivity())
                true
            }
        }
        find<Preference>(KEY_HYPEROS).isVisible = xiaomi
    }

    private fun setUpBrowser() {
        val app = requireContext().ledon
        onConfirmedClick(KEY_CLEAR_COOKIES, R.string.confirm_clear_cookies) { app.engine.clearCookiesAndSiteData() }
        onConfirmedClick(KEY_CLEAR_CACHE, R.string.confirm_clear_cache) { app.engine.clearCache() }
        onConfirmedClick(KEY_CLEAR_HISTORY, R.string.clear_history_confirm) {
            app.engine.clearTabHistories()
            lifecycleScope.launch {
                withContext(Dispatchers.IO) {
                    try {
                        app.history.clear()
                    } catch (e: SQLiteException) {
                        // Nothing else to do; the History screen shows what remains.
                    }
                }
            }
        }
    }

    private fun onConfirmedClick(key: String, @StringRes question: Int, action: () -> Unit) {
        find<Preference>(key).setOnPreferenceClickListener {
            MaterialAlertDialogBuilder(requireContext())
                .setMessage(question)
                .setPositiveButton(R.string.clear) { _, _ ->
                    action()
                    toast(getString(R.string.pref_cleared))
                }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
            true
        }
    }

    private fun refreshStatus() {
        val context = context ?: return
        find<Preference>(KEY_NOTIFICATIONS).summary = getString(
            if (BackgroundReliability.notificationsEnabled(context)) R.string.pref_notifications_on else R.string.pref_notifications_off,
        )
        find<Preference>(KEY_BATTERY).summary = getString(
            if (BackgroundReliability.isIgnoringBatteryOptimizations(context)) R.string.pref_battery_ignored else R.string.pref_battery_optimized,
        )
    }

    private fun toast(text: String) {
        Toast.makeText(requireContext(), text, Toast.LENGTH_LONG).show()
    }

    private fun <T : Preference> find(key: String): T =
        requireNotNull(findPreference(key)) { "Missing preference $key" }

    private companion object {
        const val KEY_AGENT_MODE = "agent_mode_switch"
        const val KEY_TEST = "test_connection"
        const val KEY_NOTIFICATIONS = "notifications"
        const val KEY_BATTERY = "battery"
        const val KEY_AUTOSTART = "autostart"
        const val KEY_HYPEROS = "hyperos_checklist"
        const val KEY_CLEAR_COOKIES = "clear_cookies"
        const val KEY_CLEAR_CACHE = "clear_cache"
        const val KEY_CLEAR_HISTORY = "clear_history"
        const val KEY_VERSION = "version"
    }
}
