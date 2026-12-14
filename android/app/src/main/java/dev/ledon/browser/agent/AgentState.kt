package dev.ledon.browser.agent

import android.os.SystemClock
import dev.ledon.browser.agent.tools.ResultLimits
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Agent-mode state shared by the service, the tool executor and the UI: whether agent mode is
 * on, the relay connection state, the last agent action (for the banner), and per-call notes
 * (dialogs, new tabs, downloads, blocked links) collected while a call runs.
 *
 * The call bookkeeping is confined to the main thread, like the WebView callbacks that feed it.
 */
class AgentState(initialAgentMode: Boolean) {
    private val _agentMode = MutableStateFlow(initialAgentMode)
    val agentMode: StateFlow<Boolean> = _agentMode.asStateFlow()

    private val _connection = MutableStateFlow<ConnectionState>(ConnectionState.Off)
    val connection: StateFlow<ConnectionState> = _connection.asStateFlow()

    private val _lastAction = MutableStateFlow<String?>(null)
    val lastAction: StateFlow<String?> = _lastAction.asStateFlow()

    private var activeCall: CallNotes? = null
    private var lastCallEndedAt = 0L
    private val pendingNotes = ArrayList<String>()

    fun setAgentMode(on: Boolean) {
        _agentMode.value = on
        if (!on) {
            _connection.value = ConnectionState.Off
            _lastAction.value = null
            pendingNotes.clear()
        }
    }

    fun setConnection(state: ConnectionState) {
        _connection.value = state
    }

    fun setAction(text: String?) {
        _lastAction.value = text
    }

    /** True while a call runs and for 5 s after one (PROTOCOL.md: dialogs are auto-handled then). */
    val isAgentWindow: Boolean
        get() = activeCall != null ||
            (lastCallEndedAt > 0 && SystemClock.uptimeMillis() - lastCallEndedAt < AFTER_CALL_WINDOW_MS)

    fun beginCall(): CallNotes {
        val notes = CallNotes(pendingNotes.map { "Before this call: $it" })
        pendingNotes.clear()
        activeCall = notes
        return notes
    }

    fun endCall(notes: CallNotes) {
        if (activeCall === notes) {
            activeCall = null
            lastCallEndedAt = SystemClock.uptimeMillis()
        }
    }

    /** Records something the page did. Kept for the running call, or the next one if it happened just after. */
    fun addNote(text: String) {
        val call = activeCall
        if (call != null) {
            call.add(text)
        } else if (isAgentWindow && pendingNotes.size < MAX_PENDING_NOTES) {
            pendingNotes.add(ResultLimits.note(text))
        }
    }

    /**
     * Records something that happened outside any call but changes what the next call acts on
     * (another app opened a tab). Unlike [addNote] it is kept for the next call however long
     * that takes, as long as agent mode stays on.
     */
    fun noteForNextCall(text: String) {
        val call = activeCall
        if (call != null) {
            call.add(text)
        } else if (_agentMode.value && pendingNotes.size < MAX_PENDING_NOTES) {
            pendingNotes.add(ResultLimits.note(text))
        }
    }

    companion object {
        const val AFTER_CALL_WINDOW_MS = 5_000L
        private const val MAX_PENDING_NOTES = 20
    }
}

/** Notes for one call; they end the result text as `Notes:` lines. */
class CallNotes(initial: List<String>) {
    private val items = initial.toMutableList()

    fun add(text: String) {
        val note = ResultLimits.note(text)
        if (items.size < MAX_NOTES && note !in items) items.add(note)
    }

    fun all(): List<String> = items.toList()

    private companion object {
        const val MAX_NOTES = 50
    }
}
