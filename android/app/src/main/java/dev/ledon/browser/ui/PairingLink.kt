package dev.ledon.browser.ui

import dev.ledon.browser.agent.RelayUrl
import dev.ledon.browser.agent.RelayUrlResult
import java.io.ByteArrayOutputStream
import java.net.URI
import java.net.URISyntaxException

/**
 * Parses `ledon://pair?relay=<url>&token=<token>` links (values percent-encoded). A `+` stays a
 * `+`: tokens are often base64. Non-https relays are refused except loopback/emulator hosts.
 */
object PairingLink {
    sealed interface Result {
        data class Ok(val relayUrl: String, val token: String, val host: String) : Result

        data class Invalid(val reason: String) : Result
    }

    fun isPairingLink(link: String): Boolean = link.trim().lowercase().let { it.startsWith("ledon://pair?") || it == "ledon://pair" }

    /** [allowLoopback] is false in release builds: a pairing link must not point at an app on this phone. */
    fun parse(link: String, allowLoopback: Boolean = true): Result {
        if (!isPairingLink(link)) return Result.Invalid("it is not a ledon://pair link")
        val params = query(link.trim())
        val relay = params["relay"]?.trim().orEmpty()
        if (relay.isEmpty()) return Result.Invalid("it has no relay URL")
        val token = params["token"]?.trim().orEmpty()
        if (token.isEmpty()) return Result.Invalid("it has no device token")
        if (token.any { it.isWhitespace() || it.isISOControl() }) return Result.Invalid("the device token has spaces in it")
        return when (val target = RelayUrl.deviceSocketUrl(relay, allowInsecure = false, allowLoopback = allowLoopback)) {
            is RelayUrlResult.Ok -> Result.Ok(relay, token, target.host)
            is RelayUrlResult.Invalid -> Result.Invalid("relay URL: ${target.reason}")
        }
    }

    /** `scheme://host[:port]` of a relay URL, for the pairing confirmation (scheme and port matter). */
    fun displayOrigin(relayUrl: String): String {
        val text = relayUrl.trim().let { if (it.contains("://")) it else "https://$it" }
        return try {
            val uri = URI(text)
            val host = uri.host?.lowercase() ?: return text
            val port = if (uri.port == -1) "" else ":${uri.port}"
            "${uri.scheme.lowercase()}://$host$port"
        } catch (e: URISyntaxException) {
            text
        }
    }

    private fun query(link: String): Map<String, String> {
        val query = link.substringAfter('?', "").substringBefore('#')
        if (query.isEmpty()) return emptyMap()
        return query.split('&')
            .filter { it.isNotEmpty() }
            .associate { part -> percentDecode(part.substringBefore('=')) to percentDecode(part.substringAfter('=', "")) }
    }

    /** RFC 3986 percent-decoding as UTF-8; `+` is left alone and malformed escapes are kept. */
    internal fun percentDecode(text: String): String {
        val out = StringBuilder(text.length)
        val bytes = ByteArrayOutputStream()
        var i = 0
        while (i < text.length) {
            val hi = if (text[i] == '%') text.getOrNull(i + 1)?.digitToIntOrNull(16) else null
            val lo = if (hi != null) text.getOrNull(i + 2)?.digitToIntOrNull(16) else null
            if (hi != null && lo != null) {
                bytes.write(hi * 16 + lo)
                i += 3
            } else {
                flush(bytes, out)
                out.append(text[i])
                i++
            }
        }
        flush(bytes, out)
        return out.toString()
    }

    private fun flush(bytes: ByteArrayOutputStream, out: StringBuilder) {
        if (bytes.size() == 0) return
        out.append(bytes.toString(Charsets.UTF_8.name()))
        bytes.reset()
    }
}
