package dev.ledon.browser.agent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class BackoffTest {
    @Test
    fun `base schedule is 1 2 4 8 16 30 then 30 seconds`() {
        val schedule = (0..8).map { Backoff.baseDelayMs(it) }
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 30_000L, 30_000L, 30_000L, 30_000L), schedule)
    }

    @Test
    fun `jitter is plus or minus 20 percent`() {
        assertEquals(800L, Backoff.delayMs(0, 0.0))
        assertEquals(1_000L, Backoff.delayMs(0, 0.5))
        assertEquals(1_200L, Backoff.delayMs(0, 1.0))
        assertEquals(24_000L, Backoff.delayMs(5, 0.0))
        assertEquals(36_000L, Backoff.delayMs(5, 1.0))
    }

    @Test
    fun `random delays stay within bounds`() {
        val random = Random(42)
        for (attempt in 0..10) {
            val base = Backoff.baseDelayMs(attempt)
            repeat(200) {
                val delay = Backoff.delayMs(attempt, random.nextDouble())
                assertTrue("$delay for attempt $attempt", delay >= base * 0.8 - 1 && delay <= base * 1.2 + 1)
            }
        }
    }

    @Test
    fun `out of range inputs are clamped`() {
        assertEquals(1_000L, Backoff.baseDelayMs(-3))
        assertEquals(800L, Backoff.delayMs(0, -5.0))
        assertEquals(1_200L, Backoff.delayMs(0, 7.0))
    }

    @Test
    fun `slow retries`() {
        assertEquals(5 * 60_000L, Backoff.AUTH_FAILED_RETRY_MS)
        assertTrue(Backoff.UNSUPPORTED_RETRY_MS > Backoff.baseDelayMs(99))
    }
}
