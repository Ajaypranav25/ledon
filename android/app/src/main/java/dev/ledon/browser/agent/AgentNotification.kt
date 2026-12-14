package dev.ledon.browser.agent

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import dev.ledon.browser.R
import dev.ledon.browser.ui.BrowserActivity

/** The ongoing "Claude can control Ledon" notification of the agent foreground service. */
object AgentNotification {
    const val ID = 1
    private const val CHANNEL_ID = "agent"

    fun ensureChannel(context: Context) {
        val channel = NotificationChannelCompat.Builder(CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_LOW)
            .setName(context.getString(R.string.notif_channel_name))
            .setDescription(context.getString(R.string.notif_channel_description))
            .setShowBadge(false)
            .build()
        NotificationManagerCompat.from(context).createNotificationChannel(channel)
    }

    fun build(context: Context, state: ConnectionState): Notification {
        ensureChannel(context)
        val open = PendingIntent.getActivity(
            context,
            0,
            Intent(context, BrowserActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(context.getString(R.string.notif_title))
            .setContentText(ConnectionText.describe(context, state))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(open)
        if (ConnectionText.offersReconnect(state)) {
            builder.addAction(0, context.getString(R.string.reconnect), serviceAction(context, 2, AgentService.ACTION_RECONNECT))
        }
        return builder
            .addAction(0, context.getString(R.string.notif_turn_off), serviceAction(context, 1, AgentService.ACTION_STOP))
            .build()
    }

    private fun serviceAction(context: Context, requestCode: Int, action: String): PendingIntent = PendingIntent.getService(
        context,
        requestCode,
        Intent(context, AgentService::class.java).setAction(action),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    // POST_NOTIFICATIONS is checked just below; without it the update is skipped.
    @SuppressLint("MissingPermission")
    fun update(context: Context, state: ConnectionState) {
        val granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (granted) NotificationManagerCompat.from(context).notify(ID, build(context, state))
    }
}
