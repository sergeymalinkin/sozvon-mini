package pro.malinkin.sozvon

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.media.AudioManager
import android.media.ToneGenerator
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import io.livekit.android.LiveKit
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.renderer.TextureViewRenderer
import io.livekit.android.room.Room
import io.livekit.android.room.participant.Participant
import io.livekit.android.room.track.CameraPosition
import io.livekit.android.room.track.DataPublishReliability
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.launch
import org.json.JSONObject

class CallActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_ROOM_ID = "room_id"
        const val EXTRA_NAME = "display_name"
        private const val REQ_PERMS = 2001

        @Volatile
        var activeRoomId: String? = null
    }

    private data class ChatMsg(val author: String, val text: String, val isSelf: Boolean)

    private lateinit var roomId: String
    private lateinit var displayName: String
    private lateinit var room: Room

    private lateinit var stageContainer: LinearLayout
    private lateinit var countView: TextView
    private lateinit var timerView: TextView
    private lateinit var statusView: TextView
    private lateinit var recBar: LinearLayout
    private lateinit var recBarLabel: TextView

    private lateinit var micBtn: ImageButton
    private lateinit var camBtn: ImageButton
    private lateinit var flipBtn: ImageButton
    private lateinit var recBtn: ImageButton
    private lateinit var handBtn: ImageButton
    private lateinit var chatBtn: ImageButton
    private lateinit var chatBadge: TextView

    private var micEnabled = true
    private var camEnabled = true
    private var handRaised = false
    private var focusedIdentity: String? = null
    private var unreadCount = 0

    private val remoteHands = mutableMapOf<String, Boolean>()
    private val chatMessages = mutableListOf<ChatMsg>()
    private val attachedRenderers = mutableListOf<Pair<VideoTrack, TextureViewRenderer>>()
    private val handler = Handler(Looper.getMainLooper())
    private var startTimeMs = 0L
    private var cameraPosition = CameraPosition.FRONT
    private var connected = false
    private var reconnecting = false
    private var leaving = false
    private var listenersStarted = false
    private var reconnectAttempts = 0
    private lateinit var callRecorder: CallRecorder

    private val projectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            CallForegroundService.enableMediaProjection(this, roomId) {
                handler.postDelayed({
                    val proj = try {
                        mgr.getMediaProjection(result.resultCode, data)
                    } catch (t: Throwable) {
                        CallForegroundService.setRecordingState(this, roomId, false)
                        showErrorDialog("Не удалось начать запись", t.message ?: t.javaClass.simpleName)
                        return@postDelayed
                    }
                    if (proj == null) {
                        CallForegroundService.setRecordingState(this, roomId, false)
                        showErrorDialog("Не удалось начать запись", "Система не выдала разрешение на захват экрана.")
                        return@postDelayed
                    }
                    val err = callRecorder.start(proj, roomId) {
                        stopRecording()
                    }
                    if (err == null) {
                        playBeep(ToneGenerator.TONE_PROP_BEEP)
                        updateRecBar()
                        updateDockUi()
                    } else {
                        CallForegroundService.setRecordingState(this, roomId, false)
                        showErrorDialog("Ошибка запуска записи", err)
                    }
                }, 150L)
            }
        }
    }

    private val timerRunnable = object : Runnable {
        override fun run() {
            val sec = ((System.currentTimeMillis() - startTimeMs) / 1000L).coerceAtLeast(0L)
            timerView.text = String.format("%02d:%02d", sec / 60L, sec % 60L)
            if (callRecorder.isRecording) updateRecBar()
            handler.postDelayed(this, 1000L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        roomId = intent.getStringExtra(EXTRA_ROOM_ID).orEmpty()
        val savedName = getSharedPreferences("sozvon_prefs", MODE_PRIVATE).getString("display_name", null).orEmpty()
        displayName = intent.getStringExtra(EXTRA_NAME).orEmpty().ifBlank { savedName.ifBlank { "Гость" } }
        if (roomId.isBlank()) {
            finish()
            return
        }
        activeRoomId = roomId

        callRecorder = CallRecorder(this)
        configureAudioForCall()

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

        // Topbar
        val topbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(10), dp(14), dp(10))
        }
        topbar.addView(View(this).apply {
            background = Brand.roundedBg(Brand.OLIVE, 99, ctx = this@CallActivity)
        }, LinearLayout.LayoutParams(dp(8), dp(8)).apply { rightMargin = dp(8) })

        topbar.addView(TextView(this).apply {
            text = roomId
            textSize = 14f
            typeface = Typeface.MONOSPACE
            setTextColor(Brand.INK)
            setOnClickListener { shareInvite() }
        })

        topbar.addView(TextView(this).apply {
            text = "Поделиться"
            textSize = 12f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Brand.OLIVE_DEEP)
            background = Brand.roundedBg(Brand.CARD, 8, Brand.LINE, 1, this@CallActivity)
            setPadding(dp(10), dp(5), dp(10), dp(5))
            setOnClickListener { shareInvite() }
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            leftMargin = dp(10)
        })

        topbar.addView(View(this), LinearLayout.LayoutParams(0, 1, 1f))

        countView = TextView(this).apply {
            text = "1/20"
            textSize = 13f
            setTextColor(Brand.MUTED)
            setPadding(0, 0, dp(10), 0)
        }
        topbar.addView(countView)

        timerView = TextView(this).apply {
            text = "00:00"
            textSize = 13f
            typeface = Typeface.MONOSPACE
            setTextColor(Brand.MUTED)
        }
        topbar.addView(timerView)
        root.addView(topbar)
        root.addView(View(this).apply { setBackgroundColor(Brand.LINE) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)))

        statusView = TextView(this).apply {
            text = "Подключаемся…"
            textSize = 13f
            setTextColor(Brand.OLIVE_DEEP)
            setBackgroundColor(Brand.OLIVE_SOFT)
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(8), dp(12), dp(8))
        }
        root.addView(statusView)

        // Full-width recording indicator bar (hidden until recording starts)
        recBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Brand.ACCENT)
            setPadding(dp(14), dp(8), dp(12), dp(8))
            visibility = View.GONE
        }
        recBar.addView(View(this).apply {
            background = Brand.roundedBg(Brand.WHITE_WARM, 99, ctx = this@CallActivity)
        }, LinearLayout.LayoutParams(dp(8), dp(8)).apply { rightMargin = dp(8) })
        recBarLabel = TextView(this).apply {
            text = "Идёт запись 00:00"
            textSize = 13f
            typeface = Typeface.MONOSPACE
            setTextColor(Brand.WHITE_WARM)
        }
        recBar.addView(recBarLabel, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        recBar.addView(TextView(this).apply {
            text = "Стоп"
            textSize = 12.5f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Brand.ACCENT)
            background = Brand.roundedBg(Brand.WHITE_WARM, 8, ctx = this@CallActivity)
            setPadding(dp(12), dp(5), dp(12), dp(5))
            setOnClickListener { stopRecording() }
        })
        root.addView(recBar)

        // Stage
        stageContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(12), dp(12), dp(8))
        }
        root.addView(stageContainer, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        // Bottom dock
        val dockWrap = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(8), dp(12), dp(14))
        }
        val dock = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            background = Brand.roundedBg(Brand.CARD, 16, Brand.LINE, 1, this@CallActivity)
            setPadding(dp(8), dp(8), dp(8), dp(8))
        }

        micBtn = makeDockIconBtn(R.drawable.ic_mic_on, "Микрофон") { toggleMic() }
        camBtn = makeDockIconBtn(R.drawable.ic_cam_on, "Камера") { toggleCam() }
        flipBtn = makeDockIconBtn(R.drawable.ic_cam_flip, "Переключить камеру") { switchCamera() }
        recBtn = makeDockIconBtn(R.drawable.ic_rec, "Запись созвона") { toggleRecording() }
        handBtn = makeDockIconBtn(R.drawable.ic_hand, "Поднять руку") { toggleHand() }

        chatBtn = makeDockIconBtn(R.drawable.ic_chat, "Чат") { openChatDialog() }
        chatBadge = TextView(this).apply {
            textSize = 10f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Brand.WHITE_WARM)
            gravity = Gravity.CENTER
            background = Brand.roundedBg(Brand.OLIVE, 99, ctx = this@CallActivity)
            setPadding(dp(4), 0, dp(4), 0)
            visibility = View.GONE
        }
        val chatSlot = FrameLayout(this)
        chatSlot.addView(chatBtn, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        chatSlot.addView(chatBadge, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(16), Gravity.TOP or Gravity.END).apply {
            topMargin = dp(4)
            rightMargin = dp(4)
        })

        val leaveBtn = makeDockIconBtn(R.drawable.ic_hangup, "Выйти из звонка") { leaveCall() }.apply {
            background = Brand.roundedBg(Brand.ACCENT, 11, ctx = this@CallActivity)
        }

        listOf<View>(micBtn, camBtn, flipBtn, recBtn, handBtn, chatSlot, leaveBtn).forEachIndexed { idx, v ->
            val lp = LinearLayout.LayoutParams(0, dp(46), 1f)
            if (idx > 0) lp.leftMargin = dp(5)
            dock.addView(v, lp)
        }
        dockWrap.addView(dock, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        root.addView(dockWrap)

        startTimeMs = System.currentTimeMillis()
        handler.post(timerRunnable)

        room = LiveKit.create(applicationContext)
        updateDockUi()

        if (hasMediaPermissions()) {
            CallForegroundService.start(this, roomId)
            connectRoom()
        } else {
            val perms = mutableListOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                perms.add(Manifest.permission.POST_NOTIFICATIONS)
            }
            ActivityCompat.requestPermissions(this, perms.toTypedArray(), REQ_PERMS)
        }
    }

    override fun onResume() {
        super.onResume()
        if (!leaving && !connected && !reconnecting && hasMediaPermissions()) {
            scheduleReconnect(delayMs = 300L)
        }
    }

    private fun configureAudioForCall() {
        runCatching {
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            am.mode = AudioManager.MODE_IN_COMMUNICATION
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = true
        }
    }

    private fun hasMediaPermissions(): Boolean {
        val cam = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        val mic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        return cam && mic
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_PERMS) {
            micEnabled = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            camEnabled = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
            updateDockUi()
            CallForegroundService.start(this, roomId)
            connectRoom()
        }
    }

    private fun connectRoom() {
        if (leaving) return
        reconnecting = true
        lifecycleScope.launch {
            if (!listenersStarted) {
                listenersStarted = true
                launch {
                    room.events.collect { event ->
                        when (event) {
                            is RoomEvent.ParticipantConnected,
                            is RoomEvent.ParticipantDisconnected,
                            is RoomEvent.TrackSubscribed,
                            is RoomEvent.TrackUnsubscribed,
                            is RoomEvent.TrackMuted,
                            is RoomEvent.TrackUnmuted,
                            is RoomEvent.TrackPublished,
                            is RoomEvent.TrackUnpublished -> {
                                rebuildStage()
                            }
                            is RoomEvent.DataReceived -> {
                                handleDataReceived(event.participant, event.data)
                            }
                            is RoomEvent.Reconnecting -> {
                                reconnecting = true
                                showStatus("Переподключение…", Brand.OLIVE_SOFT, Brand.OLIVE_DEEP)
                            }
                            is RoomEvent.Reconnected -> {
                                connected = true
                                reconnecting = false
                                reconnectAttempts = 0
                                statusView.visibility = View.GONE
                                rebuildStage()
                            }
                            is RoomEvent.Disconnected -> {
                                connected = false
                                reconnecting = false
                                if (!leaving) {
                                    scheduleReconnect(delayMs = 1500L)
                                }
                            }
                            else -> Unit
                        }
                    }
                }
            }

            try {
                val tokenResp = ApiClient.fetchLivekitToken(roomId, displayName)
                room.connect(url = tokenResp.url, token = tokenResp.token)
                connected = true
                reconnecting = false
                reconnectAttempts = 0
                statusView.visibility = View.GONE
                if (micEnabled) runCatching { room.localParticipant.setMicrophoneEnabled(true) }
                if (camEnabled) runCatching { room.localParticipant.setCameraEnabled(true) }
                rebuildStage()
            } catch (e: Exception) {
                connected = false
                reconnecting = false
                if (!leaving) {
                    showStatus(e.message ?: "Не удалось подключиться — повторяем…", Brand.ACCENT_SOFT, Brand.ACCENT)
                    if (reconnectAttempts < 3) {
                        scheduleReconnect(delayMs = 2500L * (reconnectAttempts + 1))
                    }
                }
            }
        }
    }

    private fun scheduleReconnect(delayMs: Long) {
        if (leaving || reconnecting || connected) return
        if (reconnectAttempts >= 4) {
            showStatus("Связь потеряна. Нажмите, чтобы переподключиться", Brand.ACCENT_SOFT, Brand.ACCENT)
            statusView.setOnClickListener {
                reconnectAttempts = 0
                showStatus("Переподключение…", Brand.OLIVE_SOFT, Brand.OLIVE_DEEP)
                connectRoom()
            }
            return
        }
        reconnectAttempts += 1
        showStatus("Переподключение… ($reconnectAttempts)", Brand.OLIVE_SOFT, Brand.OLIVE_DEEP)
        handler.postDelayed({
            if (!leaving && !connected && !reconnecting) {
                connectRoom()
            }
        }, delayMs)
    }

    private fun showStatus(text: String, bg: Int, fg: Int) {
        statusView.visibility = View.VISIBLE
        statusView.setBackgroundColor(bg)
        statusView.setTextColor(fg)
        statusView.text = text
    }

    private fun leaveCall() {
        leaving = true
        // Clear synchronously BEFORE finish() so MainActivity.onResume() never re-opens this call!
        if (activeRoomId == roomId) activeRoomId = null
        if (callRecorder.isRecording) {
            callRecorder.stop()
            CallForegroundService.setRecordingState(this, roomId, false)
        }
        CallForegroundService.stop(this)
        releaseRenderers()
        runCatching { room.disconnect() }
        finish()
    }

    private fun releaseRenderers() {
        attachedRenderers.forEach { (track, renderer) ->
            runCatching { track.removeRenderer(renderer) }
            runCatching { renderer.release() }
        }
        attachedRenderers.clear()
    }

    private fun rebuildStage() {
        releaseRenderers()
        stageContainer.removeAllViews()

        val allParticipants = mutableListOf<Pair<Participant, Boolean>>()
        allParticipants.add(room.localParticipant to true)
        room.remoteParticipants.values.forEach { allParticipants.add(it to false) }

        countView.text = "${allParticipants.size}/20"

        val focusedId = focusedIdentity
        val toShow = if (focusedId != null && allParticipants.any { it.first.identity?.value == focusedId }) {
            allParticipants.filter { it.first.identity?.value == focusedId }
        } else {
            focusedIdentity = null
            allParticipants
        }

        if (toShow.size <= 2) {
            toShow.forEachIndexed { idx, (p, isLocal) ->
                val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
                if (idx > 0) lp.topMargin = dp(10)
                stageContainer.addView(buildTile(p, isLocal), lp)
            }
        } else {
            val rows = (toShow.size + 1) / 2
            for (r in 0 until rows) {
                val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
                for (c in 0 until 2) {
                    val idx = r * 2 + c
                    val lp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
                    if (c > 0) lp.leftMargin = dp(8)
                    if (idx < toShow.size) {
                        val (p, isLocal) = toShow[idx]
                        row.addView(buildTile(p, isLocal), lp)
                    } else {
                        row.addView(View(this), lp)
                    }
                }
                val rlp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
                if (r > 0) rlp.topMargin = dp(8)
                stageContainer.addView(row, rlp)
            }
        }
    }

    private fun buildTile(participant: Participant, isLocal: Boolean): View {
        val id = participant.identity?.value.orEmpty()
        val label = (participant.name ?: if (isLocal) displayName else "Гость") + if (isLocal) " (вы)" else ""
        val hasHand = if (isLocal) handRaised else (remoteHands[id] == true)

        val tile = FrameLayout(this).apply {
            background = Brand.roundedBg(
                Brand.DARK,
                14,
                if (hasHand) Brand.OLIVE else Brand.LINE,
                if (hasHand) 2 else 1,
                this@CallActivity
            )
            clipToOutline = true
            setOnClickListener {
                focusedIdentity = if (focusedIdentity == id) null else id
                rebuildStage()
            }
        }

        val screenPub = participant.getTrackPublication(Track.Source.SCREEN_SHARE)
        val camPub = participant.getTrackPublication(Track.Source.CAMERA)
        val activeTrack = (screenPub?.track as? VideoTrack) ?: (camPub?.track as? VideoTrack)
        val showVideo = activeTrack != null && (screenPub != null || participant.isCameraEnabled)

        // Always place avatar underneath so there is never an empty black box before the first frame.
        val avatar = TextView(this).apply {
            text = (participant.name?.firstOrNull() ?: if (isLocal) displayName.firstOrNull() else 'Г')?.uppercaseChar()?.toString() ?: "Г"
            textSize = 28f
            typeface = Typeface.SERIF
            gravity = Gravity.CENTER
            setTextColor(Brand.WHITE_WARM)
            background = Brand.roundedBg(Brand.DARK_AVATAR, 99, Brand.BORDER_CONTROL, 1, this@CallActivity)
        }
        tile.addView(avatar, FrameLayout.LayoutParams(dp(72), dp(72), Gravity.CENTER))

        if (showVideo) {
            val renderer = TextureViewRenderer(this)
            room.initVideoRenderer(renderer)
            renderer.setEnableHardwareScaler(true)
            if (isLocal && screenPub == null && cameraPosition == CameraPosition.FRONT) {
                renderer.setMirror(true)
            }
            activeTrack!!.addRenderer(renderer)
            attachedRenderers.add(activeTrack to renderer)
            tile.addView(renderer, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }

        if (hasHand) {
            val badge = TextView(this).apply {
                text = "Рука поднята"
                textSize = 11.5f
                setTypeface(null, Typeface.BOLD)
                setTextColor(Brand.WHITE_WARM)
                background = Brand.roundedBg(Brand.OLIVE, 99, ctx = this@CallActivity)
                setPadding(dp(10), dp(4), dp(10), dp(4))
            }
            tile.addView(badge, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.START).apply {
                leftMargin = dp(10)
                topMargin = dp(10)
            })
        }

        val namePill = TextView(this).apply {
            val micSuffix = if (!participant.isMicrophoneEnabled) " · без звука" else ""
            text = "$label$micSuffix"
            textSize = 12f
            setTextColor(Brand.WHITE_WARM)
            background = Brand.roundedBg(Color.argb(205, 24, 26, 31), 99, ctx = this@CallActivity)
            setPadding(dp(10), dp(4), dp(10), dp(4))
        }
        tile.addView(namePill, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.START).apply {
            leftMargin = dp(10)
            bottomMargin = dp(10)
        })

        return tile
    }

    private fun toggleMic() {
        micEnabled = !micEnabled
        lifecycleScope.launch {
            runCatching { room.localParticipant.setMicrophoneEnabled(micEnabled) }
            updateDockUi()
            rebuildStage()
        }
    }

    private fun toggleCam() {
        camEnabled = !camEnabled
        lifecycleScope.launch {
            runCatching { room.localParticipant.setCameraEnabled(camEnabled) }
            updateDockUi()
            rebuildStage()
        }
    }

    private fun switchCamera() {
        val pub = room.localParticipant.getTrackPublication(Track.Source.CAMERA)
        val localTrack = pub?.track as? LocalVideoTrack ?: return
        cameraPosition = if (cameraPosition == CameraPosition.FRONT) CameraPosition.BACK else CameraPosition.FRONT
        localTrack.switchCamera()
        rebuildStage()
    }

    private fun toggleHand() {
        handRaised = !handRaised
        if (handRaised) playBeep(ToneGenerator.TONE_PROP_BEEP)
        updateDockUi()
        sendJsonData(
            JSONObject()
                .put("type", "state")
                .put(
                    "state",
                    JSONObject()
                        .put("mic", micEnabled)
                        .put("cam", camEnabled)
                        .put("screen", false)
                        .put("recording", false)
                        .put("hand", handRaised)
                )
        )
        rebuildStage()
    }

    private fun handleDataReceived(participant: Participant?, data: ByteArray) {
        val p = participant ?: return
        val json = runCatching { JSONObject(data.decodeToString()) }.getOrNull() ?: return
        when (json.optString("type")) {
            "chat" -> {
                val txt = json.optString("text").trim()
                if (txt.isNotEmpty()) {
                    chatMessages.add(ChatMsg(p.name ?: "Гость", txt, false))
                    unreadCount += 1
                    updateDockUi()
                    playBeep(ToneGenerator.TONE_PROP_ACK)
                    Toast.makeText(this, "${p.name ?: "Гость"}: $txt", Toast.LENGTH_SHORT).show()
                }
            }
            "state" -> {
                val st = json.optJSONObject("state") ?: return
                val id = p.identity?.value ?: return
                val prev = remoteHands[id] == true
                val next = st.optBoolean("hand", false)
                remoteHands[id] = next
                if (!prev && next) {
                    playBeep(ToneGenerator.TONE_PROP_BEEP)
                    Toast.makeText(this, "${p.name ?: "Участник"} поднял руку", Toast.LENGTH_SHORT).show()
                }
                rebuildStage()
            }
        }
    }

    private fun openChatDialog() {
        unreadCount = 0
        updateDockUi()

        val wrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(8))
            setBackgroundColor(Brand.PAPER)
        }
        val scroll = ScrollView(this)
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        if (chatMessages.isEmpty()) {
            list.addView(TextView(this).apply {
                text = "Сообщений пока нет."
                setTextColor(Brand.MUTED)
                textSize = 14f
            })
        } else {
            chatMessages.forEach { m ->
                list.addView(TextView(this).apply {
                    text = "${if (m.isSelf) "Вы" else m.author}: ${m.text}"
                    setTextColor(Brand.INK)
                    textSize = 14f
                    setPadding(0, dp(4), 0, dp(4))
                })
            }
        }
        scroll.addView(list)
        wrap.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(220)))

        val input = EditText(this).apply {
            hint = "Написать сообщение…"
            setTextColor(Brand.INK)
            setHintTextColor(Brand.MUTED)
            background = Brand.roundedBg(Brand.CARD, 10, Brand.BORDER_CONTROL, 1, this@CallActivity)
            setPadding(dp(12), dp(10), dp(12), dp(10))
        }
        wrap.addView(input, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(10)
        })

        AlertDialog.Builder(this)
            .setTitle("Чат комнаты")
            .setView(wrap)
            .setPositiveButton("Отправить") { _, _ ->
                val txt = input.text.toString().trim()
                if (txt.isNotEmpty()) {
                    chatMessages.add(ChatMsg(displayName, txt, true))
                    playBeep(ToneGenerator.TONE_PROP_BEEP)
                    sendJsonData(
                        JSONObject()
                            .put("type", "chat")
                            .put("name", displayName)
                            .put("text", txt)
                            .put("ts", System.currentTimeMillis())
                    )
                }
            }
            .setNegativeButton("Закрыть", null)
            .show()
    }

    private fun sendJsonData(json: JSONObject) {
        if (!connected) return
        lifecycleScope.launch {
            runCatching {
                room.localParticipant.publishData(
                    data = json.toString().encodeToByteArray(),
                    reliability = DataPublishReliability.RELIABLE
                )
            }
        }
    }

    private fun updateDockUi() {
        micBtn.setImageResource(if (micEnabled) R.drawable.ic_mic_on else R.drawable.ic_mic_off)
        micBtn.background = Brand.roundedBg(if (micEnabled) Brand.PAPER else Brand.ACCENT_SOFT, 11, if (micEnabled) Brand.LINE else Brand.ACCENT, 1, this)
        micBtn.imageTintList = ColorStateList.valueOf(if (micEnabled) Brand.INK else Brand.ACCENT)

        camBtn.setImageResource(if (camEnabled) R.drawable.ic_cam_on else R.drawable.ic_cam_off)
        camBtn.background = Brand.roundedBg(if (camEnabled) Brand.PAPER else Brand.ACCENT_SOFT, 11, if (camEnabled) Brand.LINE else Brand.ACCENT, 1, this)
        camBtn.imageTintList = ColorStateList.valueOf(if (camEnabled) Brand.INK else Brand.ACCENT)

        handBtn.background = Brand.roundedBg(if (handRaised) Brand.OLIVE_SOFT else Brand.PAPER, 11, if (handRaised) Brand.OLIVE else Brand.LINE, 1, this)
        handBtn.imageTintList = ColorStateList.valueOf(if (handRaised) Brand.OLIVE_DEEP else Brand.INK)

        val isRec = callRecorder.isRecording
        recBtn.background = Brand.roundedBg(if (isRec) Brand.ACCENT_SOFT else Brand.PAPER, 11, if (isRec) Brand.ACCENT else Brand.LINE, 1, this)

        if (unreadCount > 0) {
            chatBadge.text = if (unreadCount > 9) "9+" else unreadCount.toString()
            chatBadge.visibility = View.VISIBLE
        } else {
            chatBadge.visibility = View.GONE
        }
    }

    private fun toggleRecording() {
        if (callRecorder.isRecording) {
            stopRecording()
        } else {
            AlertDialog.Builder(this)
                .setTitle("Запись созвона")
                .setMessage("На следующем системном экране выберите «Показать весь экран» → «Далее» → «Начать». Файл сохранится в «Загрузки / Sozvon».")
                .setPositiveButton("Начать") { _, _ ->
                    val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                    projectionLauncher.launch(mgr.createScreenCaptureIntent())
                }
                .setNegativeButton("Отмена", null)
                .show()
        }
    }

    private fun showErrorDialog(title: String, message: String) {
        if (isFinishing || isDestroyed) return
        AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(message)
            .setPositiveButton("Понятно", null)
            .show()
    }

    private fun stopRecording() {
        val result = callRecorder.stop()
        CallForegroundService.setRecordingState(this, roomId, false)
        recBar.visibility = View.GONE
        updateDockUi()
        if (result == null) {
            Toast.makeText(this, "Запись слишком короткая или пустая", Toast.LENGTH_SHORT).show()
            return
        }
        val mb = String.format("%.1f МБ", result.sizeBytes / (1024f * 1024f))
        AlertDialog.Builder(this)
            .setTitle("Запись готова")
            .setMessage("Файл сохранён в ${result.locationLabel}:\n${result.fileName}\nРазмер: $mb")
            .setPositiveButton("Воспроизвести") { _, _ -> openRecordedVideo(result.uri) }
            .setNeutralButton("Поделиться") { _, _ -> shareRecordedVideo(result.uri) }
            .setNegativeButton("Закрыть", null)
            .show()
    }

    private fun updateRecBar() {
        if (!callRecorder.isRecording) {
            recBar.visibility = View.GONE
            return
        }
        recBar.visibility = View.VISIBLE
        val sec = callRecorder.elapsedSeconds
        val mb = callRecorder.currentSizeBytes() / (1024f * 1024f)
        recBarLabel.text = String.format("Идёт запись %02d:%02d · %.1f МБ", sec / 60L, sec % 60L, mb)
    }

    private fun openRecordedVideo(uri: Uri) {
        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "video/mp4")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        runCatching { startActivity(viewIntent) }.onFailure {
            Toast.makeText(this, "Не найден видеоплеер для открытия", Toast.LENGTH_SHORT).show()
        }
    }

    private fun shareRecordedVideo(uri: Uri) {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "video/mp4"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(Intent.createChooser(send, "Поделиться записью"))
    }

    private fun shareInvite() {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, ApiClient.roomUrl(roomId))
        }
        startActivity(Intent.createChooser(send, "Пригласить в комнату"))
    }

    private fun playBeep(toneType: Int) {
        runCatching {
            val tg = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 55)
            tg.startTone(toneType, 120)
            handler.postDelayed({ runCatching { tg.release() } }, 250)
        }
    }

    private fun makeDockIconBtn(iconRes: Int, label: String, onClick: () -> Unit): ImageButton = ImageButton(this).apply {
        setImageResource(iconRes)
        scaleType = ImageView.ScaleType.CENTER_INSIDE
        val pad = dp(12)
        setPadding(pad, pad, pad, pad)
        contentDescription = label
        background = Brand.roundedBg(Brand.PAPER, 11, Brand.LINE, 1, this@CallActivity)
        setOnClickListener { onClick() }
    }

    override fun onDestroy() {
        leaving = true
        if (activeRoomId == roomId) activeRoomId = null
        handler.removeCallbacksAndMessages(null)
        if (callRecorder.isRecording) callRecorder.stop()
        CallForegroundService.stop(this)
        releaseRenderers()
        runCatching { room.disconnect() }
        super.onDestroy()
    }

    private fun dp(value: Int): Int = Brand.dp(this, value)
}
