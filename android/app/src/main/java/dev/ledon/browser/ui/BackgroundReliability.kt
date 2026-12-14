package dev.ledon.browser.ui

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import java.util.Locale

/** Battery, notification and OEM autostart settings that keep agent mode reachable. */
object BackgroundReliability {
    private val XIAOMI_BRANDS = setOf("xiaomi", "redmi", "poco")
    private val MIUI_AUTOSTART = ComponentName(
        "com.miui.securitycenter",
        "com.miui.permcenter.autostart.AutoStartManagementActivity",
    )

    /** Xiaomi, Redmi and POCO phones (MIUI / HyperOS) need Autostart and "No restrictions". */
    fun isXiaomiFamily(): Boolean =
        Build.MANUFACTURER.lowercase(Locale.ROOT) in XIAOMI_BRANDS || Build.BRAND.lowercase(Locale.ROOT) in XIAOMI_BRANDS

    fun isIgnoringBatteryOptimizations(context: Context): Boolean =
        context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) ?: true

    fun notificationsEnabled(context: Context): Boolean = NotificationManagerCompat.from(context).areNotificationsEnabled()

    // Agent mode is a remote-control connection the person explicitly turns on and must stay
    // reachable; the system dialog asks them to confirm the exemption.
    @SuppressLint("BatteryLife")
    fun requestIgnoreBatteryOptimizations(activity: Activity) {
        val request = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, packageUri(activity))
        if (!tryStart(activity, request)) openBatterySettings(activity)
    }

    fun openBatterySettings(activity: Activity) {
        if (!tryStart(activity, Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))) openAppDetails(activity)
    }

    fun openAutostart(activity: Activity) {
        if (!tryStart(activity, Intent().setComponent(MIUI_AUTOSTART))) openAppDetails(activity)
    }

    fun openNotificationSettings(activity: Activity) {
        val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
        if (!tryStart(activity, intent)) openAppDetails(activity)
    }

    fun openAppDetails(activity: Activity) {
        tryStart(activity, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri(activity)))
    }

    private fun packageUri(context: Context): Uri = Uri.fromParts("package", context.packageName, null)

    private fun tryStart(activity: Activity, intent: Intent): Boolean = try {
        activity.startActivity(intent)
        true
    } catch (e: ActivityNotFoundException) {
        false
    } catch (e: SecurityException) {
        // MIUI's autostart screen is not exported on some builds.
        false
    }
}
