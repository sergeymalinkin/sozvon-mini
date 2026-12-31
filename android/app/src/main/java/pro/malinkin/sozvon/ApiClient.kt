package pro.malinkin.sozvon

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

object ApiClient {
    const val BASE_URL = "https://sozvon.malinkin.pro"
    private val BASE_URLS = listOf(
        "https://sozvon-eu.malinkin.pro",
        "https://sozvon.malinkin.pro",
    )
    @Volatile
    private var activeBaseUrl: String = "https://sozvon-eu.malinkin.pro"
    val ROOM_ID_REGEX = Regex("^[a-z0-9]{4}-[a-z0-9]{4}$")

    data class TokenResponse(
        val url: String,
        val token: String,
        val identity: String,
        val name: String,
        val roomId: String,
        val maxPeers: Int,
    )

    fun extractRoomId(raw: String): String? {
        val cleaned = raw.trim().lowercase()
        val urlMatch = Regex("/r/([a-z0-9]{4}-[a-z0-9]{4})").find(cleaned)
        if (urlMatch != null) return urlMatch.groupValues[1]
        return if (ROOM_ID_REGEX.matches(cleaned)) cleaned else null
    }

    fun roomUrl(roomId: String): String = "$BASE_URL/r/$roomId"

    suspend fun createRoom(): String = withContext(Dispatchers.IO) {
        val json = requestJsonWithFallback("POST", "/api/rooms", null)
        json.getString("id")
    }

    fun currentEndpoint(): String = activeBaseUrl

    suspend fun sendBugReport(
        message: String,
        contact: String,
        appVersion: String,
        device: String,
        androidVersion: String,
        roomId: String,
    ) = withContext(Dispatchers.IO) {
        val payload = JSONObject()
            .put("message", message.trim())
            .put("contact", contact.trim())
            .put("appVersion", appVersion)
            .put("device", device)
            .put("androidVersion", androidVersion)
            .put("roomId", roomId)
            .put("endpoint", activeBaseUrl)
        requestJsonWithFallback("POST", "/api/bug-report", payload)
    }

    suspend fun fetchLivekitToken(roomId: String, name: String): TokenResponse = withContext(Dispatchers.IO) {
        val payload = JSONObject()
            .put("roomId", roomId)
            .put("name", name.ifBlank { "Гость" })
        val (baseUsed, json) = requestJsonWithFallbackPair("POST", "/api/livekit/token", payload)
        val rawUrl = json.getString("url")
        val resolvedUrl = if (baseUsed != BASE_URL && rawUrl.startsWith("wss://sozvon.malinkin.pro")) {
            rawUrl.replaceFirst("wss://sozvon.malinkin.pro", "wss://sozvon-eu.malinkin.pro")
        } else {
            rawUrl
        }
        TokenResponse(
            url = resolvedUrl,
            token = json.getString("token"),
            identity = json.optString("identity", ""),
            name = json.optString("name", name),
            roomId = json.optString("roomId", roomId),
            maxPeers = json.optInt("maxPeers", 20),
        )
    }

    private fun requestJsonWithFallback(method: String, path: String, payload: JSONObject?): JSONObject =
        requestJsonWithFallbackPair(method, path, payload).second

    private fun requestJsonWithFallbackPair(method: String, path: String, payload: JSONObject?): Pair<String, JSONObject> {
        val ordered = buildList {
            add(activeBaseUrl)
            BASE_URLS.forEach { if (it != activeBaseUrl) add(it) }
        }
        var lastError: Exception? = null
        for (base in ordered) {
            val conn = (URL("$base$path").openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 6000
                readTimeout = 8000
                setRequestProperty("Accept", "application/json")
                if (payload != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                }
            }
            try {
                if (payload != null) {
                    OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                        writer.write(payload.toString())
                    }
                }
                val code = conn.responseCode
                val body = readBody(conn)
                if (code !in 200..299) {
                    val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                    throw IllegalStateException(err.takeUnless { it.isNullOrBlank() } ?: "Ошибка сервера ($code)")
                }
                activeBaseUrl = base
                return base to JSONObject(body)
            } catch (e: IllegalStateException) {
                throw e
            } catch (e: Exception) {
                lastError = e
            } finally {
                conn.disconnect()
            }
        }
        throw lastError ?: IllegalStateException("Нет соединения с сервером")
    }

    private fun readBody(conn: HttpURLConnection): String {
        val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
        if (stream == null) return ""
        return BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
    }
}
