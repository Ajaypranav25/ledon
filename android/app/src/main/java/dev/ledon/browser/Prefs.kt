package dev.ledon.browser

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import androidx.preference.PreferenceManager
import dev.ledon.browser.browser.SearchEngine
import org.json.JSONArray
import org.json.JSONException

/**
 * Typed access to Ledon's settings. Uses the default shared preferences so the Settings screen
 * (PreferenceFragmentCompat) and the app read the same values. Stored in app-private storage
 * only; backups are disabled in the manifest because the device token lives here.
 */
class Prefs(context: Context) {
    private val sp: SharedPreferences = PreferenceManager.getDefaultSharedPreferences(context)

    var relayUrl: String
        get() = sp.getString(KEY_RELAY_URL, null)?.trim().orEmpty()
        set(value) = sp.edit { putString(KEY_RELAY_URL, value.trim()) }

    var deviceToken: String
        get() = sp.getString(KEY_DEVICE_TOKEN, null)?.trim().orEmpty()
        set(value) = sp.edit { putString(KEY_DEVICE_TOKEN, value.trim()) }

    /** Saves relay and token in one write, so listeners never see the new relay with the old token. */
    fun savePairing(relayUrl: String, token: String) = sp.edit {
        putString(KEY_RELAY_URL, relayUrl.trim())
        putString(KEY_DEVICE_TOKEN, token.trim())
    }

    val isAgentConfigured: Boolean
        get() = relayUrl.isNotEmpty() && deviceToken.isNotEmpty()

    /**
     * Off by default: run_javascript can read anything a logged-in page can (cookies, storage) in
     * one call, so a prompt-injected agent should not get it unless the person opts in.
     */
    val allowRunJavascript: Boolean get() = sp.getBoolean(KEY_ALLOW_JS, false)
    val keepScreenOn: Boolean get() = sp.getBoolean(KEY_KEEP_SCREEN_ON, true)
    val resumeAfterReboot: Boolean get() = sp.getBoolean(KEY_RESUME_AFTER_REBOOT, true)
    val searchEngine: SearchEngine get() = SearchEngine.fromId(sp.getString(KEY_SEARCH_ENGINE, null))

    var agentEnabled: Boolean
        get() = sp.getBoolean(KEY_AGENT_ENABLED, false)
        set(value) = sp.edit { putBoolean(KEY_AGENT_ENABLED, value) }

    var batteryPromptShown: Boolean
        get() = sp.getBoolean(KEY_BATTERY_PROMPT, false)
        set(value) = sp.edit { putBoolean(KEY_BATTERY_PROMPT, value) }

    /** Last size of the browser's WebView container, used to lay out WebViews with no Activity. */
    var containerSize: Pair<Int, Int>?
        get() {
            val w = sp.getInt(KEY_CONTAINER_W, 0)
            val h = sp.getInt(KEY_CONTAINER_H, 0)
            return if (w > 0 && h > 0) w to h else null
        }
        set(value) = sp.edit {
            putInt(KEY_CONTAINER_W, value?.first ?: 0)
            putInt(KEY_CONTAINER_H, value?.second ?: 0)
        }

    data class SavedTabs(val urls: List<String>, val activeIndex: Int)

    fun savedTabs(): SavedTabs {
        val raw = sp.getString(KEY_TABS, null) ?: return SavedTabs(emptyList(), 0)
        val urls = try {
            val array = JSONArray(raw)
            List(array.length()) { index -> array.optString(index) }
        } catch (e: JSONException) {
            emptyList()
        }
        return SavedTabs(urls, sp.getInt(KEY_ACTIVE_TAB, 0))
    }

    fun saveTabs(tabs: SavedTabs) = sp.edit {
        putString(KEY_TABS, JSONArray(tabs.urls).toString())
        putInt(KEY_ACTIVE_TAB, tabs.activeIndex)
    }

    fun registerListener(listener: SharedPreferences.OnSharedPreferenceChangeListener) =
        sp.registerOnSharedPreferenceChangeListener(listener)

    fun unregisterListener(listener: SharedPreferences.OnSharedPreferenceChangeListener) =
        sp.unregisterOnSharedPreferenceChangeListener(listener)

    companion object {
        const val KEY_RELAY_URL = "relay_url"
        const val KEY_DEVICE_TOKEN = "device_token"
        const val KEY_ALLOW_JS = "allow_js"
        const val KEY_KEEP_SCREEN_ON = "keep_screen_on"
        const val KEY_RESUME_AFTER_REBOOT = "resume_after_reboot"
        const val KEY_SEARCH_ENGINE = "search_engine"
        const val KEY_AGENT_ENABLED = "agent_enabled"
        private const val KEY_BATTERY_PROMPT = "battery_prompt_shown"
        private const val KEY_TABS = "tabs_urls"
        private const val KEY_ACTIVE_TAB = "tabs_active"
        private const val KEY_CONTAINER_W = "container_w"
        private const val KEY_CONTAINER_H = "container_h"
    }
}
