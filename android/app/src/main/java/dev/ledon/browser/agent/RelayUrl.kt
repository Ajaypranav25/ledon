package dev.ledon.browser.agent

import java.net.URI
import java.net.URISyntaxException

sealed interface RelayUrlResult {
    /** [socketUrl] is the phone WebSocket URL; [host] is shown in the agent banner. */
    data class Ok(val socketUrl: String, val host: String) : RelayUrlResult

    data class Invalid(val reason: String) : RelayUrlResult
}

/**
 * Derives the phone WebSocket URL from the relay URL the user enters (PROTOCOL.md section 1):
 * `https://relay.example.com`, with or without a trailing `/` or `/mcp`, becomes
 * `wss://relay.example.com/device`. Plain `ws://` is allowed only for this phone's own loopback
 * address (with `adb reverse`), unless [allowInsecure] (debug builds) allows any host. The
 * emulator's 10.0.2.2 is an ordinary LAN address on a real phone, so it gets no exception: the
 * device token must never cross a network in clear text. [allowLoopback] = false refuses
 * loopback relays too (pairing links in release builds: any app on the phone can listen there).
 * A path prefix in front of `/mcp` is kept, so a relay behind a reverse proxy at
 * `https://host/ledon/mcp` maps to `wss://host/ledon/device`.
 */
object RelayUrl {
    private val LOOPBACK_HOSTS = setOf("localhost", "127.0.0.1", "[::1]")
    private val STRIPPED_SUFFIXES = listOf("/mcp", "/device")

    fun isLoopbackHost(host: String): Boolean = host.lowercase() in LOOPBACK_HOSTS

    fun deviceSocketUrl(relayUrl: String, allowInsecure: Boolean, allowLoopback: Boolean = true): RelayUrlResult {
        var text = relayUrl.trim()
        if (text.isEmpty()) return RelayUrlResult.Invalid("no relay URL is set")
        if (!text.contains("://")) text = "https://$text"
        val uri = try {
            URI(text)
        } catch (e: URISyntaxException) {
            return RelayUrlResult.Invalid("it is not a valid URL")
        }
        val secure = when (uri.scheme?.lowercase()) {
            "https", "wss" -> true
            "http", "ws" -> false
            else -> return RelayUrlResult.Invalid("it must start with https://")
        }
        val host = uri.host?.lowercase()
        if (host.isNullOrEmpty()) return RelayUrlResult.Invalid("it has no host name")
        if (!allowLoopback && isLoopbackHost(host)) {
            return RelayUrlResult.Invalid("a relay on this phone itself (${host}) cannot be paired by link; enter it in Settings")
        }
        if (!secure && !isLoopbackHost(host) && !allowInsecure) {
            return RelayUrlResult.Invalid("use https:// (plain http is only allowed for localhost)")
        }
        val port = if (uri.port == -1) "" else ":${uri.port}"
        val scheme = if (secure) "wss" else "ws"
        return RelayUrlResult.Ok("$scheme://$host$port${basePath(uri.rawPath.orEmpty())}/device", host)
    }

    private fun basePath(rawPath: String): String {
        var path = rawPath.trimEnd('/')
        for (suffix in STRIPPED_SUFFIXES) {
            if (path.endsWith(suffix)) path = path.removeSuffix(suffix).trimEnd('/')
        }
        return path
    }
}
