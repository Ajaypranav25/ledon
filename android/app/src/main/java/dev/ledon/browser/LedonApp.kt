package dev.ledon.browser

import android.app.Application
import android.content.Context
import com.google.android.material.color.DynamicColors
import dev.ledon.browser.agent.AgentState
import dev.ledon.browser.browser.BrowserEngine
import dev.ledon.browser.history.HistoryStore

/** Holds the app-scoped singletons. WebViews live in [engine] so they outlive Activities. */
class LedonApp : Application() {
    lateinit var prefs: Prefs
        private set
    lateinit var history: HistoryStore
        private set
    lateinit var agentState: AgentState
        private set

    private val engineHolder = lazy { BrowserEngine(this, prefs, history, agentState) }

    /** Created on first use, on the main thread: it owns the tabs' WebViews. */
    val engine: BrowserEngine by engineHolder

    /** The engine if something already created it; null avoids loading WebView just to find no tabs. */
    val engineIfCreated: BrowserEngine? get() = if (engineHolder.isInitialized()) engine else null

    override fun onCreate() {
        super.onCreate()
        DynamicColors.applyToActivitiesIfAvailable(this)
        prefs = Prefs(this)
        history = HistoryStore(this)
        agentState = AgentState(prefs.agentEnabled)
    }
}

val Context.ledon: LedonApp
    get() = applicationContext as LedonApp
