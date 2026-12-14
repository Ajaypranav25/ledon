package dev.ledon.browser.agent

import org.junit.Assert.assertEquals
import org.junit.Test

class ClosePolicyTest {
    @Test
    fun `replaced by another device stays off instead of fighting back`() {
        assertEquals(ClosePolicy.Action.StayReplaced, ClosePolicy.after(4001))
    }

    @Test
    fun `an unsupported protocol retries slowly`() {
        assertEquals(ClosePolicy.Action.RetryLater(Backoff.UNSUPPORTED_RETRY_MS), ClosePolicy.after(4002))
    }

    @Test
    fun `normal closes and shutdowns reconnect with backoff`() {
        assertEquals(ClosePolicy.Action.Reconnect(null), ClosePolicy.after(1000))
        assertEquals(ClosePolicy.Action.Reconnect("the relay is restarting"), ClosePolicy.after(1001))
        // 1002 (no hello in time), 1006 (abnormal) and 1009 (frame too big) are not the phone's fault forever.
        assertEquals(ClosePolicy.Action.Reconnect(null), ClosePolicy.after(1002))
        assertEquals(ClosePolicy.Action.Reconnect(null), ClosePolicy.after(1006))
        assertEquals(ClosePolicy.Action.Reconnect(null), ClosePolicy.after(1009))
    }
}
