package dev.ledon.browser.agent

import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener

/** Messages the relay sends to the phone (PROTOCOL.md section 1). */
sealed interface RelayMessage {
    data class Welcome(val protocol: Int, val server: String) : RelayMessage

    data class Call(
        val id: String,
        val tool: String,
        val args: JSONObject,
        val timeoutMs: Long,
    ) : RelayMessage

    data class Cancel(val id: String) : RelayMessage
}

data class DeviceInfo(
    val name: String,
    val manufacturer: String,
    val model: String,
    val android: String,
    val sdk: Int,
    val app: String,
)

data class ToolImage(val base64: String, val mimeType: String)

/** What a tool call produced; becomes one `result` frame. */
sealed interface ToolOutcome {
    data class Success(val text: String, val image: ToolImage? = null) : ToolOutcome

    data class Failure(val code: String, val message: String) : ToolOutcome
}

object Protocol {
    const val VERSION = 1
    const val DEFAULT_TIMEOUT_MS = 20_000L

    /**
     * Parses one relay frame. Returns null for malformed JSON, unknown `type`s and frames that
     * cannot be answered (a call or cancel without an id); unknown fields are ignored.
     */
    fun parse(text: String): RelayMessage? {
        val obj = try {
            JSONTokener(text).nextValue() as? JSONObject
        } catch (e: JSONException) {
            null
        } ?: return null
        return when (obj.opt("type")) {
            "welcome" -> RelayMessage.Welcome(
                protocol = (obj.opt("protocol") as? Number)?.toInt() ?: 0,
                server = obj.opt("server") as? String ?: "",
            )
            "call" -> parseCall(obj)
            "cancel" -> (obj.opt("id") as? String)?.takeIf { it.isNotEmpty() }?.let { RelayMessage.Cancel(it) }
            else -> null
        }
    }

    private fun parseCall(obj: JSONObject): RelayMessage.Call? {
        val id = (obj.opt("id") as? String)?.takeIf { it.isNotEmpty() } ?: return null
        val timeout = (obj.opt("timeoutMs") as? Number)?.toLong()?.takeIf { it > 0 } ?: DEFAULT_TIMEOUT_MS
        return RelayMessage.Call(
            id = id,
            tool = obj.opt("tool") as? String ?: "",
            args = obj.opt("args") as? JSONObject ?: JSONObject(),
            timeoutMs = timeout,
        )
    }

    fun hello(device: DeviceInfo): String {
        val info = JSONObject()
            .put("name", device.name)
            .put("manufacturer", device.manufacturer)
            .put("model", device.model)
            .put("android", device.android)
            .put("sdk", device.sdk)
            .put("app", device.app)
        return JSONObject()
            .put("type", "hello")
            .put("protocol", VERSION)
            .put("device", info)
            .toString()
    }

    fun result(id: String, outcome: ToolOutcome): String {
        val obj = JSONObject().put("type", "result").put("id", id)
        when (outcome) {
            is ToolOutcome.Success -> {
                obj.put("ok", true).put("text", outcome.text)
                outcome.image?.let { image ->
                    obj.put("image", JSONObject().put("data", image.base64).put("mimeType", image.mimeType))
                }
            }
            is ToolOutcome.Failure -> obj.put("ok", false).put(
                "error",
                JSONObject().put("code", outcome.code).put("message", outcome.message),
            )
        }
        return obj.toString()
    }
}
