package dev.ledon.browser.agent

import android.content.Context
import android.os.Build
import android.provider.Settings
import dev.ledon.browser.BuildConfig
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLException

/** The `hello` device description (PROTOCOL.md section 1). */
object DeviceInfos {
    fun current(context: Context): DeviceInfo {
        val name = Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)
            ?.takeIf { it.isNotBlank() }
            ?: "${Build.MANUFACTURER} ${Build.MODEL}"
        return DeviceInfo(
            name = name,
            manufacturer = Build.MANUFACTURER,
            model = Build.MODEL,
            android = Build.VERSION.RELEASE,
            sdk = Build.VERSION.SDK_INT,
            app = BuildConfig.VERSION_NAME,
        )
    }
}

/** A short, secret-free reason for a failed relay WebSocket, shown in the banner and Settings. */
internal fun socketFailureReason(error: Throwable, status: Int?): String? = when {
    status != null -> "HTTP $status"
    error is UnknownHostException -> "relay not found"
    error is SocketTimeoutException -> "timed out"
    error is ConnectException -> "connection refused"
    error is SSLException -> "TLS error"
    error is IOException -> "connection lost"
    else -> null
}
