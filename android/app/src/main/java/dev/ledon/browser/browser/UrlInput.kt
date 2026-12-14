package dev.ledon.browser.browser

sealed interface UrlInputResult {
    /** A URL ready for `WebView.loadUrl`; [isSearch] when the input became a web search. */
    data class Load(val url: String, val isSearch: Boolean) : UrlInputResult

    /** The input names a scheme Ledon never loads (javascript:, file:, intent:, data:, …). */
    data class Rejected(val scheme: String) : UrlInputResult

    data object Empty : UrlInputResult
}

/**
 * Normalises what a person types in the address bar and what Claude passes to `navigate`
 * (PROTOCOL.md section 2):
 * - a scheme: http/https/about:blank are used as is, every other scheme is rejected;
 * - no scheme and it looks like a host (example.com, localhost:8080, an IP): `https://` is
 *   prefixed, or `http://` for localhost, the emulator host and private IPv4 addresses;
 * - anything else becomes a search with the configured engine.
 */
object UrlInput {
    private val SCHEME = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*):")
    private val HOST_AND_PORT = Regex("^[^\\s/?#:@\\[\\]]+:\\d{1,5}(?:[/?#].*)?$")
    private val IPV4 = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")
    private val IPV6 = Regex("^\\[[0-9a-fA-F:.]+]$")
    private val LABEL = Regex("^[\\p{L}\\p{N}_]([\\p{L}\\p{N}_-]*[\\p{L}\\p{N}_])?$")
    private val TLD = Regex("^(?:\\p{L}{2,63}|xn--[a-zA-Z0-9-]{1,59})$")
    private val PORT = Regex("^\\d{1,5}$")

    fun normalize(raw: String, engine: SearchEngine): UrlInputResult {
        val input = raw.trim()
        if (input.isEmpty()) return UrlInputResult.Empty
        // "localhost:8080" parses like a scheme; a host with a port wins over that reading.
        val isHostWithPort = HOST_AND_PORT.matches(input) && hostOf(input)?.let(::looksLikeHost) == true
        if (!isHostWithPort) {
            val scheme = SCHEME.find(input)?.groupValues?.get(1)?.lowercase()
            if (scheme != null) return withScheme(input, scheme)
        }
        if (input.none { it.isWhitespace() }) {
            val host = hostOf(input)
            if (host != null && looksLikeHost(host)) {
                val prefix = if (isLocalHost(host)) "http://" else "https://"
                return UrlInputResult.Load(prefix + input, isSearch = false)
            }
        }
        return UrlInputResult.Load(engine.searchUrl(input), isSearch = true)
    }

    private fun withScheme(input: String, scheme: String): UrlInputResult = when {
        scheme == "http" || scheme == "https" -> UrlInputResult.Load(input, isSearch = false)
        input.equals("about:blank", ignoreCase = true) -> UrlInputResult.Load("about:blank", isSearch = false)
        else -> UrlInputResult.Rejected(scheme)
    }

    /** Lower-cased host of a scheme-less input, or null when it has no plausible host part. */
    internal fun hostOf(input: String): String? {
        val authority = input.substringBefore('/').substringBefore('?').substringBefore('#')
        val hostPort = authority.substringAfterLast('@')
        if (hostPort.isEmpty()) return null
        if (hostPort.startsWith("[")) {
            val end = hostPort.indexOf(']')
            if (end < 0) return null
            val rest = hostPort.substring(end + 1)
            val validRest = rest.isEmpty() || (rest.startsWith(":") && PORT.matches(rest.substring(1)))
            return if (validRest) hostPort.substring(0, end + 1).lowercase() else null
        }
        if (hostPort.contains(':') && !PORT.matches(hostPort.substringAfter(':'))) return null
        return hostPort.substringBefore(':').trimEnd('.').lowercase().takeIf { it.isNotEmpty() }
    }

    internal fun looksLikeHost(host: String): Boolean {
        if (host == "localhost" || IPV6.matches(host)) return true
        IPV4.matchEntire(host)?.let { match ->
            return match.groupValues.drop(1).all { it.toInt() <= 255 }
        }
        val labels = host.split('.')
        return labels.size >= 2 && labels.all { LABEL.matches(it) } && TLD.matches(labels.last())
    }

    /** Hosts that get http:// rather than https://: localhost, 10.0.2.2 and private IPv4. */
    internal fun isLocalHost(host: String): Boolean {
        if (host == "localhost" || host == "[::1]") return true
        val match = IPV4.matchEntire(host) ?: return false
        val a = match.groupValues[1].toInt()
        val b = match.groupValues[2].toInt()
        return a == 10 || a == 127 || (a == 172 && b in 16..31) || (a == 192 && b == 168) ||
            (a == 169 && b == 254)
    }
}
