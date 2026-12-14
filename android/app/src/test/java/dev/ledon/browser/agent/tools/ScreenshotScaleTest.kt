package dev.ledon.browser.agent.tools

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.max

class ScreenshotScaleTest {
    /** round() may land a few hundred pixels over 1.1 MP; the protocol's formula is kept exactly. */
    private val pixelTolerance = 1.001

    private fun assertWithinLimits(width: Int, height: Int) {
        val size = ScreenshotScale.imageSize(width, height)
        assertTrue("long side ${max(size.width, size.height)}", max(size.width, size.height) <= 1568)
        assertTrue("pixels ${size.width * size.height}", size.width * size.height <= 1_100_000 * pixelTolerance)
    }

    @Test
    fun `1080 by 2200 phone`() {
        val s = ScreenshotScale.scale(1080, 2200)
        assertEquals(0.6804, s, 0.0001)
        assertEquals(ScreenshotScale.Size(735, 1497), ScreenshotScale.imageSize(1080, 2200))
        assertWithinLimits(1080, 2200)
    }

    @Test
    fun `1220 by 2450 phone`() {
        val size = ScreenshotScale.imageSize(1220, 2450)
        assertEquals(ScreenshotScale.Size(740, 1486), size)
        assertWithinLimits(1220, 2450)
    }

    @Test
    fun `small views are not scaled`() {
        assertEquals(1.0, ScreenshotScale.scale(400, 800), 0.0)
        assertEquals(ScreenshotScale.Size(400, 800), ScreenshotScale.imageSize(400, 800))
    }

    @Test
    fun `long side limit wins for very wide views`() {
        assertEquals(1568.0 / 3000, ScreenshotScale.scale(3000, 1000), 1e-9)
        assertEquals(ScreenshotScale.Size(1568, 523), ScreenshotScale.imageSize(3000, 1000))
    }

    @Test
    fun `common sizes stay within limits`() {
        val sizes = listOf(720 to 1600, 1080 to 2400, 1440 to 3200, 1600 to 2560, 2560 to 1600, 1080 to 1080, 1 to 5000)
        for ((w, h) in sizes) assertWithinLimits(w, h)
    }

    @Test
    fun `screenshot px map back to view px`() {
        val s = ScreenshotScale.scale(1080, 2200)
        assertEquals(1080.0, ScreenshotScale.toViewPx(1080 * s, s), 1e-9)
        assertEquals(500.0 / s, ScreenshotScale.toViewPx(500.0, s), 1e-9)
    }

    @Test
    fun `viewport in visual CSS px times px per CSS px gives the screenshot size`() {
        val dpr = 2.625
        val css = ScreenshotScale.cssSize(1080, 2200, dpr)
        assertEquals(ScreenshotScale.Size(411, 838), css)
        val ratio = ScreenshotScale.pxPerCssPx(1080, 2200, dpr)
        val image = ScreenshotScale.imageSize(1080, 2200)
        assertEquals(image.width.toDouble(), css.width * ratio, 1.5)
        assertEquals(image.height.toDouble(), css.height * ratio, 1.5)
    }

    @Test
    fun `a visual CSS point survives the round trip through screenshot px`() {
        // What a client does with the screenshot text, then what click does with the result.
        val dpr = 2.625
        val visualCss = 200.0
        val s = ScreenshotScale.scale(1080, 2200)
        val screenshotPx = visualCss * ScreenshotScale.pxPerCssPx(1080, 2200, dpr)
        assertEquals(visualCss, ScreenshotScale.toViewPx(screenshotPx, s) / dpr, 1e-9)
    }
}
