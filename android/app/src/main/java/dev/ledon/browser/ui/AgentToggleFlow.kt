package dev.ledon.browser.ui

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.result.ActivityResultCaller
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import dev.ledon.browser.R
import dev.ledon.browser.agent.AgentController
import dev.ledon.browser.ledon

/**
 * Turning agent mode on from the browser menu or Settings: settings check, notification permission
 * (Android 13+), then a one-time prompt for the battery-optimization exemption. Create it while
 * [caller] is being created (a field of the Activity or Fragment), as activity results require.
 */
class AgentToggleFlow(
    caller: ActivityResultCaller,
    private val activity: () -> Activity,
    private val showMessage: (String) -> Unit,
    /** Opens Settings when the relay is not set up yet; off when already in Settings. */
    private val openSettingsWhenUnconfigured: Boolean = true,
) {
    // The notification only makes agent mode visible; it starts either way.
    private val permissionLauncher = caller.registerForActivityResult(ActivityResultContracts.RequestPermission()) { start() }

    fun turnOn() {
        val activity = activity()
        if (!activity.ledon.prefs.isAgentConfigured) {
            showMessage(activity.getString(R.string.agent_needs_setup))
            if (openSettingsWhenUnconfigured) activity.startActivity(Intent(activity, SettingsActivity::class.java))
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            return
        }
        start()
    }

    fun turnOff() {
        AgentController.setEnabled(activity(), false)
    }

    private fun start() {
        val activity = activity()
        if (!AgentController.setEnabled(activity, true)) {
            showMessage(activity.getString(R.string.agent_start_blocked))
            return
        }
        promptBatteryOnce(activity)
    }

    private fun promptBatteryOnce(activity: Activity) {
        val prefs = activity.ledon.prefs
        if (prefs.batteryPromptShown || BackgroundReliability.isIgnoringBatteryOptimizations(activity)) return
        prefs.batteryPromptShown = true
        MaterialAlertDialogBuilder(activity)
            .setTitle(R.string.battery_prompt_title)
            .setMessage(R.string.battery_prompt_message)
            .setPositiveButton(R.string.allow) { _, _ -> BackgroundReliability.requestIgnoreBatteryOptimizations(activity) }
            .setNegativeButton(R.string.not_now, null)
            .show()
    }
}
