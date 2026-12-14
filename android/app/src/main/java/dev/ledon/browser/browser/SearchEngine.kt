package dev.ledon.browser.browser

import java.net.URLEncoder

/** Search engines offered in Settings; [id] is the stored preference value. */
enum class SearchEngine(val id: String, private val template: String) {
    DUCKDUCKGO("duckduckgo", "https://duckduckgo.com/?q=%s"),
    GOOGLE("google", "https://www.google.com/search?q=%s"),
    BING("bing", "https://www.bing.com/search?q=%s"),
    BRAVE("brave", "https://search.brave.com/search?q=%s");

    fun searchUrl(query: String): String =
        template.replace("%s", URLEncoder.encode(query.trim(), "UTF-8"))

    companion object {
        fun fromId(id: String?): SearchEngine = entries.firstOrNull { it.id == id } ?: DUCKDUCKGO
    }
}
