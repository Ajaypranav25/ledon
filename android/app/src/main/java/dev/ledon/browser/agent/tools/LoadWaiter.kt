package dev.ledon.browser.agent.tools

import android.os.SystemClock
import dev.ledon.browser.browser.NavMark
import dev.ledon.browser.browser.Tab
import kotlinx.coroutines.delay

/** "Wait for load" (PROTOCOL.md section 2): waits for the main-frame navigation that started after a mark. */
object LoadWaiter {
    private const val POLL_MS = 100L
    const val NAV_GRACE_MS = 3_000L
    const val AFTER_ACTION_MS = 400L
    const val ACTION_LOAD_MAX_MS = 8_000L

    data class Result(
        val finished: Boolean,
        val navigated: Boolean,
        val error: String?,
        val httpStatus: Int?,
        val waitedMs: Long,
    )

    /**
     * Returns when the navigation started after [since] finished or failed, when nothing started
     * within [graceMs] and the tab is idle (or a same-document navigation happened), or after
     * [boundMs] with `finished = false` (not an error).
     */
    suspend fun await(tab: Tab, since: NavMark, boundMs: Long, graceMs: Long = NAV_GRACE_MS): Result {
        val start = SystemClock.elapsedRealtime()
        while (true) {
            val nav = tab.nav
            val waited = SystemClock.elapsedRealtime() - start
            val started = nav.startedSeq > since.started
            val sameDocument = nav.historySeq > since.history
            val http = if (nav.httpSeq > since.http) nav.lastHttpStatus else null
            when {
                nav.errorSeq > since.errors -> return Result(true, true, nav.lastError, http, waited)
                started && nav.finishedSeq >= nav.startedSeq -> return Result(true, true, null, http, waited)
                !started && !tab.isLoading && (sameDocument || waited >= graceMs) ->
                    return Result(true, sameDocument, null, http, waited)
                waited >= boundMs -> return Result(false, started, null, http, waited)
            }
            delay(POLL_MS)
        }
    }

    /** After a click or key press: wait ~400 ms and, if a navigation started, wait for it (≤ 8 s). */
    suspend fun settle(tab: Tab, since: NavMark, remainingMs: Long): Result? {
        delay(AFTER_ACTION_MS)
        val nav = tab.nav
        val changed = nav.startedSeq > since.started || nav.errorSeq > since.errors || nav.historySeq > since.history
        if (!changed && !tab.isLoading) return null
        val bound = minOf(ACTION_LOAD_MAX_MS, remainingMs).coerceAtLeast(0)
        return await(tab, since, bound, graceMs = 0)
    }
}
