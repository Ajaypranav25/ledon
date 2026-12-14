package dev.ledon.browser.ui

import android.content.res.ColorStateList
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.isVisible
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import dev.ledon.browser.R
import dev.ledon.browser.agent.AgentController
import dev.ledon.browser.agent.AgentState
import dev.ledon.browser.agent.ConnectionState
import dev.ledon.browser.agent.ConnectionText
import dev.ledon.browser.agent.StatusLevel
import dev.ledon.browser.databinding.ActivityBrowserBinding
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/**
 * The agent-mode banner: connection status dot and text, Claude's last action, a Reconnect
 * button when the connection will not come back on its own, and an off switch.
 */
class AgentBanner(
    private val activity: AppCompatActivity,
    private val binding: ActivityBrowserBinding,
    private val agentState: AgentState,
    private val onTurnOff: () -> Unit,
) {
    private data class Snapshot(val on: Boolean, val connection: ConnectionState, val action: String?)

    private var updatingSwitch = false

    fun bind() {
        binding.agentSwitch.setOnCheckedChangeListener { _, checked ->
            if (!checked && !updatingSwitch) onTurnOff()
        }
        binding.agentReconnect.setOnClickListener { AgentController.reconnect(activity) }
        activity.lifecycleScope.launch {
            activity.repeatOnLifecycle(Lifecycle.State.STARTED) {
                combine(agentState.agentMode, agentState.connection, agentState.lastAction, ::Snapshot)
                    .collectLatest { snapshot ->
                        render(snapshot)
                        // Count down "Reconnecting in N s" once a second until the state changes.
                        val connection = snapshot.connection
                        if (snapshot.on && connection is ConnectionState.Waiting) {
                            while (true) {
                                delay(TICK_MS)
                                showStatus(connection)
                            }
                        }
                    }
            }
        }
    }

    private fun render(snapshot: Snapshot) {
        binding.agentBanner.isVisible = snapshot.on
        if (!snapshot.on) return
        if (!binding.agentSwitch.isChecked) {
            updatingSwitch = true
            binding.agentSwitch.isChecked = true
            updatingSwitch = false
        }
        showStatus(snapshot.connection)
        binding.agentReconnect.isVisible = ConnectionText.offersReconnect(snapshot.connection)
        binding.agentAction.text = snapshot.action.orEmpty()
        binding.agentAction.isVisible = !snapshot.action.isNullOrBlank()
    }

    private fun showStatus(connection: ConnectionState) {
        binding.agentStatus.text = ConnectionText.describe(activity, connection)
        val color = when (ConnectionText.level(connection)) {
            StatusLevel.OK -> R.color.status_ok
            StatusLevel.PENDING -> R.color.status_pending
            StatusLevel.ERROR -> R.color.status_error
            StatusLevel.IDLE -> R.color.status_idle
        }
        binding.agentDot.backgroundTintList = ColorStateList.valueOf(ContextCompat.getColor(activity, color))
    }

    private companion object {
        const val TICK_MS = 1_000L
    }
}
