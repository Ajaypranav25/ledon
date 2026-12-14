package dev.ledon.browser.agent

import android.os.SystemClock
import android.util.Log
import dev.ledon.browser.BuildConfig
import dev.ledon.browser.LedonApp
import dev.ledon.browser.agent.tools.ErrorCode
import dev.ledon.browser.agent.tools.InputTools
import dev.ledon.browser.agent.tools.JsRunner
import dev.ledon.browser.agent.tools.NavigationTools
import dev.ledon.browser.agent.tools.PageScript
import dev.ledon.browser.agent.tools.PageTools
import dev.ledon.browser.agent.tools.ResultLimits
import dev.ledon.browser.agent.tools.ResultText
import dev.ledon.browser.agent.tools.Screenshotter
import dev.ledon.browser.agent.tools.TextTools
import dev.ledon.browser.agent.tools.ToolContext
import dev.ledon.browser.agent.tools.ToolException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Runs relay calls strictly one at a time, in arrival order, each answered within
 * `timeoutMs - 1500` of its arrival (PROTOCOL.md section 1, rules 2 and 3). Main thread only.
 */
class ToolExecutor(private val app: LedonApp, private val scope: CoroutineScope) {
    private val pageScript = PageScript(app.assets)
    private val screenshotter = Screenshotter()
    private val queue = Channel<Pending>(Channel.UNLIMITED)
    private val pending = HashMap<String, Pending>()
    private val consumer = scope.launch { for (call in queue) process(call) }

    private class Pending(
        val call: RelayMessage.Call,
        val generation: Int,
        val arrivedAt: Long,
        val reply: (String) -> Unit,
    ) {
        var cancelled = false
        var started = false
        var job: Job? = null
        var expiry: Job? = null
    }

    /** Queues [call] from socket [generation]; [reply] receives the serialized result frame. */
    fun submit(call: RelayMessage.Call, generation: Int, reply: (String) -> Unit) {
        if (pending.containsKey(call.id)) return
        val entry = Pending(call, generation, SystemClock.elapsedRealtime(), reply)
        pending[call.id] = entry
        // A call still queued behind a slow one is answered `timeout` at its own deadline.
        entry.expiry = scope.launch {
            delay(call.timeoutMs - ANSWER_MARGIN_MS)
            if (entry.started || entry.cancelled) return@launch
            entry.cancelled = true
            entry.reply(Protocol.result(call.id, notStarted(call)))
        }
        queue.trySend(entry)
    }

    /** The relay cancelled the call: stop it and send nothing (rule 4). */
    fun cancel(id: String) {
        pending[id]?.let(::cancel)
    }

    /** The socket that delivered these calls is gone; the relay has already failed them. */
    fun cancelGeneration(generation: Int) {
        pending.values.filter { it.generation == generation }.forEach(::cancel)
    }

    fun cancelAll() {
        pending.values.toList().forEach(::cancel)
    }

    fun shutdown() {
        cancelAll()
        queue.close()
        consumer.cancel()
    }

    private fun cancel(entry: Pending) {
        entry.cancelled = true
        entry.expiry?.cancel()
        entry.job?.cancel()
    }

    private suspend fun process(entry: Pending) {
        try {
            if (entry.cancelled) return
            if (!app.agentState.agentMode.value) {
                // Agent mode was turned off while this call waited: run and send nothing. The socket
                // is closing, so the relay fails the call with phone_disconnected.
                cancel(entry)
                return
            }
            entry.started = true
            entry.expiry?.cancel()
            val job = scope.launch {
                val outcome = run(entry)
                val frame = withContext(Dispatchers.Default) { Protocol.result(entry.call.id, outcome) }
                if (!entry.cancelled) entry.reply(frame)
            }
            entry.job = job
            job.join()
        } finally {
            pending.remove(entry.call.id)
        }
    }

    private suspend fun run(entry: Pending): ToolOutcome {
        val deadline = entry.arrivedAt + entry.call.timeoutMs - ANSWER_MARGIN_MS
        val notes = app.agentState.beginCall()
        try {
            val remaining = deadline - SystemClock.elapsedRealtime()
            val outcome = if (remaining > 0) withTimeoutOrNull(remaining) { execute(entry.call, notes, deadline) } else null
            return withNotes(outcome ?: timedOut(entry.call), notes.all())
        } finally {
            app.agentState.endCall(notes)
        }
    }

    private suspend fun execute(call: RelayMessage.Call, notes: CallNotes, deadline: Long): ToolOutcome = try {
        dispatch(ToolContext(app, call, notes, pageScript, screenshotter, deadline))
    } catch (e: ToolException) {
        ToolOutcome.Failure(e.code, e.message ?: e.code)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.w(TAG, "Tool ${call.tool} failed: ${e.javaClass.simpleName}")
        ToolOutcome.Failure(ErrorCode.INTERNAL, listOfNotNull(e.javaClass.simpleName, e.message).joinToString(": "))
    }

    private suspend fun dispatch(c: ToolContext): ToolOutcome = when (c.call.tool) {
        "status" -> PageTools.status(c)
        "navigate" -> NavigationTools.navigate(c)
        "go_back" -> NavigationTools.goBack(c)
        "go_forward" -> NavigationTools.goForward(c)
        "reload" -> NavigationTools.reload(c)
        "read_page" -> PageTools.readPage(c)
        "screenshot" -> PageTools.screenshot(c)
        "click" -> InputTools.click(c)
        "type_text" -> TextTools.typeText(c)
        "press_key" -> InputTools.pressKey(c)
        "select_option" -> InputTools.selectOption(c)
        "scroll" -> TextTools.scroll(c)
        "wait_for" -> PageTools.waitFor(c)
        "list_tabs" -> NavigationTools.listTabs(c)
        "new_tab" -> NavigationTools.newTab(c)
        "switch_tab" -> NavigationTools.switchTab(c)
        "close_tab" -> NavigationTools.closeTab(c)
        "run_javascript" -> JsRunner.run(c)
        else -> ToolOutcome.Failure(
            ErrorCode.UNSUPPORTED,
            "Ledon ${BuildConfig.VERSION_NAME} does not support the tool \"${c.call.tool}\".",
        )
    }

    private fun timedOut(call: RelayMessage.Call) = ToolOutcome.Failure(
        ErrorCode.TIMEOUT,
        "Could not finish ${call.tool} within ${ResultText.seconds(call.timeoutMs - ANSWER_MARGIN_MS)} s; the work was abandoned.",
    )

    private fun notStarted(call: RelayMessage.Call) = ToolOutcome.Failure(
        ErrorCode.TIMEOUT,
        "Could not start ${call.tool} within ${ResultText.seconds(call.timeoutMs - ANSWER_MARGIN_MS)} s: " +
            "Ledon was still busy with an earlier call. Nothing was done.",
    )

    /** Appends the call's notes and caps the sizes, so a result frame never nears the 16 MiB limit. */
    private fun withNotes(outcome: ToolOutcome, notes: List<String>): ToolOutcome = when (outcome) {
        is ToolOutcome.Success -> outcome.copy(text = ResultLimits.text(ResultText.withNotes(outcome.text, notes)))
        is ToolOutcome.Failure -> outcome.copy(message = ResultLimits.error(outcome.message, notes))
    }

    companion object {
        private const val TAG = "LedonTools"

        /** Calls are answered within timeoutMs - 1500 ms (PROTOCOL.md section 1, rule 2). */
        const val ANSWER_MARGIN_MS = 1_500L
    }
}
