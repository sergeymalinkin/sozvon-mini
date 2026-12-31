package pro.malinkin.sozvon

import android.app.AlertDialog
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Intent
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.provider.CalendarContract
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import org.json.JSONArray
import java.util.Calendar

class MainActivity : AppCompatActivity() {

    private val prefs by lazy { getSharedPreferences("sozvon_prefs", MODE_PRIVATE) }
    private lateinit var nameInput: EditText
    private lateinit var codeInput: EditText
    private lateinit var createBtn: Button
    private lateinit var personalBtn: TextView
    private lateinit var recentsContainer: LinearLayout
    private lateinit var recentsTitle: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // If a call is already active and user tapped the launcher icon, jump straight back to it.
        if (redirectToActiveCallIfNeeded()) return

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Brand.PAPER)
        }
        setContentView(root)

        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val sys: Insets = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(sys.left, sys.top, sys.right, sys.bottom)
            insets
        }

        // Top brand bar
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), dp(14), dp(20), dp(14))
        }
        header.addView(BrandMarkView(this), LinearLayout.LayoutParams(dp(28), dp(30)))
        val brandText = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), 0, 0, 0)
        }
        brandText.addView(TextView(this).apply {
            text = "Созвон по ссылке"
            textSize = 16f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Brand.INK)
        })
        brandText.addView(TextView(this).apply {
            text = "Бесплатно · До 20 человек"
            textSize = 12f
            setTextColor(Brand.MUTED)
        })
        header.addView(brandText, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        root.addView(header)

        // Hairline divider
        root.addView(View(this).apply { setBackgroundColor(Brand.LINE) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)))

        val scroll = ScrollView(this).apply { isFillViewport = true }
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(22), dp(20), dp(24))
        }

        body.addView(TextView(this).apply {
            text = "Видеозвонок\nв один клик по ссылке."
            textSize = 31f
            typeface = Typeface.SERIF
            setTextColor(Brand.INK)
            setLineSpacing(dp(2).toFloat(), 1.05f)
        })

        body.addView(TextView(this).apply {
            text = "Создайте комнату и отправьте ссылку участникам. Работает через сервер в Москве — до 20 человек, без регистрации и рекламы."
            textSize = 14.5f
            setTextColor(Brand.MUTED)
            setPadding(0, dp(10), 0, dp(18))
            setLineSpacing(dp(3).toFloat(), 1.0f)
        })

        // Display name
        body.addView(TextView(this).apply {
            text = "Ваше имя"
            textSize = 13f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Brand.INK)
            setPadding(0, 0, 0, dp(6))
        })
        nameInput = EditText(this).apply {
            hint = "Например, Сергей"
            setText(prefs.getString("display_name", ""))
            setTextColor(Brand.INK)
            setHintTextColor(Brand.MUTED)
            textSize = 15f
            isSingleLine = true
            background = Brand.roundedBg(Brand.CARD, 10, Brand.BORDER_CONTROL, 1, this@MainActivity)
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        body.addView(nameInput, matchWrap(bottom = 14))

        // Primary CTA
        createBtn = Button(this).apply {
            text = "+  Создать комнату"
            isAllCaps = false
            textSize = 16f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Brand.WHITE_WARM)
            background = Brand.roundedBg(Brand.OLIVE, 10, ctx = this@MainActivity)
            minimumHeight = dp(50)
            setOnClickListener { onCreateRoom() }
        }
        body.addView(createBtn, matchWrap(bottom = 10))

        // Join by code row
        val joinRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        codeInput = EditText(this).apply {
            hint = "Код: abcd-efgh"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setTextColor(Brand.INK)
            setHintTextColor(Brand.MUTED)
            textSize = 15f
            isSingleLine = true
            background = Brand.roundedBg(Brand.CARD, 10, Brand.BORDER_CONTROL, 1, this@MainActivity)
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        val joinBtn = Button(this).apply {
            text = "Войти"
            isAllCaps = false
            textSize = 15f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Brand.INK)
            background = Brand.roundedBg(Brand.CARD, 10, Brand.LINE, 1, this@MainActivity)
            minimumHeight = dp(48)
            setPadding(dp(18), 0, dp(18), 0)
            setOnClickListener { onJoinByCode() }
        }
        joinRow.addView(codeInput, LinearLayout.LayoutParams(0, dp(48), 1f).apply { rightMargin = dp(8) })
        joinRow.addView(joinBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)))
        body.addView(joinRow, matchWrap(bottom = 14))

        // Secondary native actions
        val scheduleBtn = makeTextAction("Запланировать встречу в календаре") { onScheduleMeeting() }
        body.addView(scheduleBtn, matchWrap(bottom = 4))

        personalBtn = makeTextAction(personalLinkLabel()) { onPersonalLink() }
        body.addView(personalBtn, matchWrap(bottom = 14))

        // Recent rooms history (native SharedPreferences)
        recentsTitle = TextView(this).apply {
            text = "Недавние комнаты"
            textSize = 13f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Brand.MUTED)
            setPadding(0, dp(10), 0, dp(6))
        }
        body.addView(recentsTitle)
        recentsContainer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        body.addView(recentsContainer, matchWrap(bottom = 14))
        renderRecents()

        // Divider + footer info
        body.addView(View(this).apply { setBackgroundColor(Brand.LINE) }, matchWrap(height = dp(1), bottom = 12))
        body.addView(TextView(this).apply {
            text = "• До 20 участников в одной комнате\n• Видео, звук, чат, поднятая рука и запись MP4\n• Без рекламы, трекеров и регистрации"
            textSize = 13f
            setTextColor(Brand.MUTED)
            setLineSpacing(dp(4).toFloat(), 1.0f)
        }, matchWrap(bottom = 10))

        val footerLinks = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        footerLinks.addView(TextView(this).apply {
            text = "Поддержать проект ↗"
            textSize = 13f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Brand.OLIVE_DEEP)
            setPadding(0, dp(4), dp(18), dp(4))
            setOnClickListener {
                runCatching {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://yoomoney.ru/fundraise/1MEENF7AU7T.261227")))
                }
            }
        })
        footerLinks.addView(TextView(this).apply {
            text = "Сообщить о баге"
            textSize = 13f
            setTextColor(Brand.MUTED)
            setPadding(0, dp(4), 0, dp(4))
            setOnClickListener { showBugReportDialog() }
        })
        body.addView(footerLinks)

        scroll.addView(body)
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        handleDeepLink(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleDeepLink(intent)
    }

    private fun handleDeepLink(intent: Intent?) {
        val data = intent?.data ?: return
        val roomId = ApiClient.extractRoomId(data.toString()) ?: return
        openCall(roomId)
    }

    private fun saveDisplayName(): String {
        val name = nameInput.text.toString().trim().ifBlank { "Гость" }
        prefs.edit().putString("display_name", name).apply()
        return name
    }

    private fun onCreateRoom() {
        createBtn.isEnabled = false
        createBtn.text = "Создаём…"
        lifecycleScope.launch {
            try {
                val roomId = ApiClient.createRoom()
                openCall(roomId)
            } catch (e: Exception) {
                Toast.makeText(this@MainActivity, e.message ?: "Не удалось создать комнату", Toast.LENGTH_LONG).show()
            } finally {
                createBtn.isEnabled = true
                createBtn.text = "+  Создать комнату"
            }
        }
    }

    override fun onResume() {
        super.onResume()
        redirectToActiveCallIfNeeded()
    }

    private fun redirectToActiveCallIfNeeded(): Boolean {
        val active = CallActivity.activeRoomId ?: return false
        if (intent?.data != null) return false
        val savedName = prefs.getString("display_name", "Гость").orEmpty().ifBlank { "Гость" }
        val back = Intent(this, CallActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(CallActivity.EXTRA_ROOM_ID, active)
            putExtra(CallActivity.EXTRA_NAME, savedName)
        }
        startActivity(back)
        return true
    }

    private fun onJoinByCode() {
        val roomId = ApiClient.extractRoomId(codeInput.text.toString())
        if (roomId == null) {
            Toast.makeText(this, "Введите код вида abcd-efgh или ссылку", Toast.LENGTH_SHORT).show()
            return
        }
        openCall(roomId)
    }

    private fun personalLinkLabel(): String {
        val id = prefs.getString("personal_room", null)
        return if (id != null && ApiClient.ROOM_ID_REGEX.matches(id)) "Моя ссылка: $id (поделиться)" else "Моя постоянная ссылка"
    }

    private fun onPersonalLink() {
        val existing = prefs.getString("personal_room", null)
        if (existing != null && ApiClient.ROOM_ID_REGEX.matches(existing)) {
            shareText(ApiClient.roomUrl(existing), "Приглашение на созвон")
            return
        }
        lifecycleScope.launch {
            try {
                val id = ApiClient.createRoom()
                prefs.edit().putString("personal_room", id).apply()
                personalBtn.text = personalLinkLabel()
                shareText(ApiClient.roomUrl(id), "Приглашение на созвон")
            } catch (e: Exception) {
                Toast.makeText(this@MainActivity, "Не удалось создать постоянную ссылку", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun onScheduleMeeting() {
        val cal = Calendar.getInstance().apply {
            add(Calendar.HOUR_OF_DAY, 1)
            set(Calendar.MINUTE, 0)
        }
        DatePickerDialog(this, { _, year, month, day ->
            TimePickerDialog(this, { _, hour, minute ->
                cal.set(year, month, day, hour, minute, 0)
                val startMs = cal.timeInMillis
                val endMs = startMs + 60 * 60 * 1000L
                lifecycleScope.launch {
                    try {
                        val roomId = ApiClient.createRoom()
                        saveRecent(roomId)
                        renderRecents()
                        val url = ApiClient.roomUrl(roomId)
                        val calIntent = Intent(Intent.ACTION_INSERT).apply {
                            data = CalendarContract.Events.CONTENT_URI
                            putExtra(CalendarContract.Events.TITLE, "Созвон")
                            putExtra(CalendarContract.Events.DESCRIPTION, "Подключиться к встрече: $url")
                            putExtra(CalendarContract.Events.EVENT_LOCATION, url)
                            putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, startMs)
                            putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endMs)
                        }
                        runCatching { startActivity(calIntent) }.onFailure {
                            shareText(url, "Приглашение на созвон")
                        }
                    } catch (_: Exception) {
                        Toast.makeText(this@MainActivity, "Не удалось создать встречу", Toast.LENGTH_SHORT).show()
                    }
                }
            }, cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE), true).show()
        }, cal.get(Calendar.YEAR), cal.get(Calendar.MONTH), cal.get(Calendar.DAY_OF_MONTH)).show()
    }

    private fun showBugReportDialog() {
        val wrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(12), dp(18), dp(6))
        }
        val msgInput = EditText(this).apply {
            hint = "Опишите, что произошло…"
            minLines = 3
            gravity = Gravity.TOP or Gravity.START
            setTextColor(Brand.INK)
            setHintTextColor(Brand.MUTED)
            background = Brand.roundedBg(Brand.CARD, 10, Brand.BORDER_CONTROL, 1, this@MainActivity)
            setPadding(dp(12), dp(10), dp(12), dp(10))
        }
        val contactInput = EditText(this).apply {
            hint = "Telegram или email (необязательно)"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
            setTextColor(Brand.INK)
            setHintTextColor(Brand.MUTED)
            background = Brand.roundedBg(Brand.CARD, 10, Brand.BORDER_CONTROL, 1, this@MainActivity)
            setPadding(dp(12), dp(10), dp(12), dp(10))
        }
        val infoView = TextView(this).apply {
            val ver = runCatching { packageManager.getPackageInfo(packageName, 0).versionName }.getOrDefault("?")
            text = "Автоматически приложим: v$ver · ${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL} · Android ${android.os.Build.VERSION.RELEASE}"
            textSize = 11.5f
            setTextColor(Brand.MUTED)
            setPadding(0, dp(8), 0, 0)
        }
        wrap.addView(msgInput, matchWrap(bottom = 8))
        wrap.addView(contactInput, matchWrap())
        wrap.addView(infoView, matchWrap())

        AlertDialog.Builder(this)
            .setTitle("Сообщить о баге")
            .setView(wrap)
            .setPositiveButton("Отправить") { _, _ ->
                val txt = msgInput.text.toString().trim()
                if (txt.isEmpty()) {
                    Toast.makeText(this, "Опишите проблему", Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                val contact = contactInput.text.toString().trim()
                val ver = runCatching { packageManager.getPackageInfo(packageName, 0).versionName.orEmpty() }.getOrDefault("")
                val device = "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}"
                val androidVer = android.os.Build.VERSION.RELEASE.orEmpty()
                val room = CallActivity.activeRoomId.orEmpty()
                lifecycleScope.launch {
                    try {
                        ApiClient.sendBugReport(txt, contact, ver, device, androidVer, room)
                        Toast.makeText(this@MainActivity, "Спасибо! Сообщение отправлено.", Toast.LENGTH_LONG).show()
                    } catch (_: Exception) {
                        Toast.makeText(this@MainActivity, "Не удалось отправить. Попробуйте позже.", Toast.LENGTH_LONG).show()
                    }
                }
            }
            .setNegativeButton("Отмена", null)
            .show()
    }

    private fun openCall(roomId: String) {
        val name = saveDisplayName()
        saveRecent(roomId)
        renderRecents()
        startActivity(Intent(this, CallActivity::class.java).apply {
            putExtra(CallActivity.EXTRA_ROOM_ID, roomId)
            putExtra(CallActivity.EXTRA_NAME, name)
        })
    }

    private fun saveRecent(roomId: String) {
        val arr = JSONArray(prefs.getString("recent_rooms", "[]"))
        val next = JSONArray().put(roomId)
        for (i in 0 until arr.length()) {
            val item = arr.optString(i)
            if (item != roomId && item.isNotBlank() && next.length() < 5) {
                next.put(item)
            }
        }
        prefs.edit().putString("recent_rooms", next.toString()).apply()
    }

    private fun renderRecents() {
        recentsContainer.removeAllViews()
        val arr = JSONArray(prefs.getString("recent_rooms", "[]"))
        recentsTitle.visibility = if (arr.length() == 0) View.GONE else View.VISIBLE
        for (i in 0 until arr.length()) {
            val id = arr.optString(i)
            if (id.isBlank()) continue
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = Brand.roundedBg(Brand.CARD, 10, Brand.LINE, 1, this@MainActivity)
                setPadding(dp(14), dp(10), dp(12), dp(10))
                setOnClickListener { openCall(id) }
            }
            row.addView(TextView(this).apply {
                text = id
                textSize = 14f
                typeface = Typeface.MONOSPACE
                setTextColor(Brand.INK)
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            row.addView(TextView(this).apply {
                text = "Войти →"
                textSize = 13f
                setTypeface(null, Typeface.BOLD)
                setTextColor(Brand.OLIVE_DEEP)
            })
            recentsContainer.addView(row, matchWrap(bottom = 6))
        }
    }

    private fun shareText(text: String, title: String) {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, text)
        }
        startActivity(Intent.createChooser(send, title))
    }

    private fun makeTextAction(label: String, onClick: () -> Unit): TextView = TextView(this).apply {
        text = label
        textSize = 14f
        setTypeface(null, Typeface.BOLD)
        setTextColor(Brand.OLIVE_DEEP)
        setPadding(0, dp(6), 0, dp(6))
        setOnClickListener { onClick() }
    }

    private fun matchWrap(height: Int = ViewGroup.LayoutParams.WRAP_CONTENT, bottom: Int = 0): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height).apply {
            bottomMargin = dp(bottom)
        }

    private fun dp(value: Int): Int = Brand.dp(this, value)
}
