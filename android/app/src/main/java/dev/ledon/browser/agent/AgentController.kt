package dev.ledon.browser.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.content.ContextCompat
import dev.ledon.browser.LedonApp
import dev.ledon.browser.ledon

/** Turns agent mode on and off: persists the choice and starts or stops [AgentService]. */
object AgentController {
    private const val TAG = "LedonAgent"

    /** Returns false when Android refused to start the service (agent mode stays off). */
    fun setEnabled(context: Context, on: Boolean): Boolean {
        val app = context.ledon
        val intent = Intent(context, AgentService::class.java)
        if (!on) {
            apply(app, false)
            context.stopService(intent)
            return true
        }
        apply(app, true)
        return try {
            ContextCompat.startForegroundService(context, intent)
            true
        } catch (e: IllegalStateException) {
            // Background start not allowed (ForegroundServiceStartNotAllowedException on Android 12+).
            Log.w(TAG, "Could not start agent mode: ${e.javaClass.simpleName}")
            apply(app, false)
            false
        }
    }

    private fun apply(app: LedonApp, on: Boolean) {
        app.prefs.agentEnabled = on
        app.agentState.setAgentMode(on)
        if (on) app.engine.onAgentModeChanged(true) else app.engineIfCreated?.onAgentModeChanged(false)
    }

    /** Asks the running service to reconnect now. */
    fun reconnect(context: Context) {
        if (!context.ledon.prefs.agentEnabled) return
        try {
            ContextCompat.startForegroundService(
                context,
                Intent(context, AgentService::class.java).setAction(AgentService.ACTION_RECONNECT),
            )
        } catch (e: IllegalStateException) {
            Log.w(TAG, "Could not reach the agent service: ${e.javaClass.simpleName}")
        }
    }
}

/** Restarts agent mode after a reboot (if "Resume after reboot" is on) or an app update. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val prefs = context.ledon.prefs
        if (!prefs.agentEnabled) return
        if (action == Intent.ACTION_BOOT_COMPLETED && !prefs.resumeAfterReboot) {
            AgentController.setEnabled(context, false)
            return
        }
        AgentController.setEnabled(context, true)
    }
}
