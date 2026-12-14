package dev.ledon.browser.agent

import android.annotation.SuppressLint
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PowerManager
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import dev.ledon.browser.Prefs
import dev.ledon.browser.R
import dev.ledon.browser.ledon
import kotlinx.coroutines.launch

/**
 * Agent mode's foreground service: keeps the relay WebSocket open, the CPU and Wi-Fi awake,
 * and reconnects as soon as a network comes back. Runs while the person keeps agent mode on.
 */
class AgentService : LifecycleService() {
    private var relay: RelayClient? = null
    private var executor: ToolExecutor? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var lastNetwork: Network? = null
    private var seenNetwork = false
    private val prefsListener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key == Prefs.KEY_RELAY_URL || key == Prefs.KEY_DEVICE_TOKEN) relay?.reconnectNow()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        // startForeground must happen promptly on every start, even one that stops right away.
        if (!enterForeground()) {
            stopSelf()
            return START_NOT_STICKY
        }
        when {
            intent?.action == ACTION_STOP -> {
                AgentController.setEnabled(this, false)
                stopSelf()
                return START_NOT_STICKY
            }
            !ledon.prefs.agentEnabled -> {
                stopSelf()
                return START_NOT_STICKY
            }
            intent?.action == ACTION_RECONNECT -> relay?.reconnectNow()
        }
        if (relay == null) startAgent()
        return START_STICKY
    }

    private fun enterForeground(): Boolean = try {
        val notification = AgentNotification.build(this, ledon.agentState.connection.value)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceCompat.startForeground(this, AgentNotification.ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(AgentNotification.ID, notification)
        }
        true
    } catch (e: IllegalStateException) {
        // ForegroundServiceStartNotAllowedException: Android refused a background start.
        Log.w(TAG, "Could not start in the foreground: ${e.javaClass.simpleName}")
        ledon.agentState.setConnection(ConnectionState.Invalid(getString(R.string.agent_start_blocked)))
        false
    }

    private fun startAgent() {
        val app = ledon
        acquireLocks()
        app.engine.resumeAll()
        val tools = ToolExecutor(app, lifecycleScope).also { executor = it }
        val client = RelayClient(app.prefs, app.agentState, tools, lifecycleScope, DeviceInfos.current(this)).also { relay = it }
        app.prefs.registerListener(prefsListener)
        registerNetworkCallback()
        lifecycleScope.launch {
            app.agentState.connection.collect { state -> AgentNotification.update(this@AgentService, state) }
        }
        client.start()
    }

    // Held for exactly as long as the person keeps agent mode on; released in onDestroy.
    @SuppressLint("WakelockTimeout")
    private fun acquireLocks() {
        wakeLock = getSystemService(PowerManager::class.java)
            ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Ledon:agent")
            ?.apply {
                setReferenceCounted(false)
                acquire()
            }
        // HIGH_PERF keeps Wi-Fi responsive with the screen off, which is when agent mode matters.
        // LOW_LATENCY only works with the screen on and the app in front; from Android 14 the
        // system turns HIGH_PERF into LOW_LATENCY anyway, so ask for that there.
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            WifiManager.WIFI_MODE_FULL_LOW_LATENCY
        } else {
            @Suppress("DEPRECATION")
            WifiManager.WIFI_MODE_FULL_HIGH_PERF
        }
        wifiLock = applicationContext.getSystemService(WifiManager::class.java)
            ?.createWifiLock(mode, "Ledon:agent")
            ?.apply {
                setReferenceCounted(false)
                acquire()
            }
    }

    private fun registerNetworkCallback() {
        val connectivity = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                lifecycleScope.launch { onDefaultNetwork(network) }
            }

            override fun onLost(network: Network) {
                lifecycleScope.launch { if (network == lastNetwork) lastNetwork = null }
            }
        }
        connectivity.registerDefaultNetworkCallback(callback)
        networkCallback = callback
    }

    private fun onDefaultNetwork(network: Network) {
        val first = !seenNetwork
        val changed = network != lastNetwork
        seenNetwork = true
        lastNetwork = network
        // The first callback usually reports the network we are already connecting over, so it
        // does not count as a change; but if that first attempt failed (agent mode was turned on
        // offline), a waiting retry should still go now instead of sitting out its backoff.
        relay?.onNetworkAvailable(changed = changed && !first)
    }

    override fun onDestroy() {
        relay?.stop()
        relay = null
        executor?.shutdown()
        executor = null
        networkCallback?.let { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(it) }
        networkCallback = null
        ledon.prefs.unregisterListener(prefsListener)
        wakeLock?.takeIf { it.isHeld }?.release()
        wifiLock?.takeIf { it.isHeld }?.release()
        if (!ledon.prefs.agentEnabled) ledon.agentState.setConnection(ConnectionState.Off)
        super.onDestroy()
    }

    companion object {
        private const val TAG = "LedonAgent"
        const val ACTION_STOP = "dev.ledon.browser.action.AGENT_STOP"
        const val ACTION_RECONNECT = "dev.ledon.browser.action.AGENT_RECONNECT"
    }
}
