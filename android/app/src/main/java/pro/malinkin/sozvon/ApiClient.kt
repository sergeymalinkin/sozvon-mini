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
        val conn = (URL("$BASE_URL/api/rooms").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 10000
            readTimeout = 10000
            setRequestProperty("Accept", "application/json")
        }
        try {
            val code = conn.responseCode
            val body = readBody(conn)
            if (code !in 200..299) {
                throw IllegalStateException("Ошибка сервера ($code)")
            }
            JSONObject(body).getString("id")
        } finally {
            conn.disconnect()
        }
    }

    suspend fun fetchLivekitToken(roomId: String, name: String): TokenResponse = withContext(Dispatchers.IO) {
        val conn = (URL("$BASE_URL/api/livekit/token").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 10000
            readTimeout = 10000
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=UTF-8")
            setRequestProperty("Accept", "application/json")
        }
        try {
            val payload = JSONObject()
                .put("roomId", roomId)
                .put("name", name.ifBlank { "Гость" })
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(payload.toString())
            }
            val code = conn.responseCode
            val body = readBody(conn)
            if (code !in 200..299) {
                val err = runCatching { JSONObject(body).optString("error") }.getOrNull()
                throw IllegalStateException(err.takeUnless { it.isNullOrBlank() } ?: "Ошибка доступа ($code)")
            }
            val json = JSONObject(body)
            TokenResponse(
                url = json.getString("url"),
                token = json.getString("token"),
                identity = json.optString("identity", ""),
                name = json.optString("name", name),
                roomId = json.optString("roomId", roomId),
                maxPeers = json.optInt("maxPeers", 20),
            )
        } finally {
            conn.disconnect()
        }
    }

    private fun readBody(conn: HttpURLConnection): String {
        val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
        if (stream == null) return ""
        return BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
    }
}
