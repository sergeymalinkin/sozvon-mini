package pro.malinkin.sozvon

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

class CallForegroundService : Service() {

    companion object {
        private const val CHANNEL_ID = "sozvon_active_call"
        private const val NOTIFICATION_ID = 4101
        private const val ACTION_START = "pro.malinkin.sozvon.action.CALL_START"
        private const val ACTION_ENABLE_PROJECTION = "pro.malinkin.sozvon.action.ENABLE_PROJECTION"
        private const val ACTION_STOP = "pro.malinkin.sozvon.action.CALL_STOP"
        private const val EXTRA_ROOM_ID = "room_id"
        private const val EXTRA_RECORDING = "recording"

        @Volatile
        var onProjectionReady: (() -> Unit)? = null

        fun start(context: Context, roomId: String) {
            val intent = Intent(context, CallForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_ROOM_ID, roomId)
            }
            runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun enableMediaProjection(context: Context, roomId: String, onReady: () -> Unit) {
            onProjectionReady = onReady
            val intent = Intent(context, CallForegroundService::class.java).apply {
                action = ACTION_ENABLE_PROJECTION
                putExtra(EXTRA_ROOM_ID, roomId)
                putExtra(EXTRA_RECORDING, true)
            }
            runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun setRecordingState(context: Context, roomId: String, recording: Boolean) {
            val intent = Intent(context, CallForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_ROOM_ID, roomId)
                putExtra(EXTRA_RECORDING, recording)
            }
            runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun stop(context: Context) {
            onProjectionReady = null
            val intent = Intent(context, CallForegroundService::class.java).apply {
                action = ACTION_STOP
            }
            runCatching { context.stopService(intent) }
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                releaseLocks()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_ENABLE_PROJECTION -> {
                acquireLocks()
                val roomId = intent.getStringExtra(EXTRA_ROOM_ID).orEmpty()
                val notification = buildNotification(roomId, recording = true)
                startCompat(notification, includeProjection = true)
                val cb = onProjectionReady
                onProjectionReady = null
                cb?.invoke()
            }
            else -> {
                acquireLocks()
                val roomId = intent?.getStringExtra(EXTRA_ROOM_ID).orEmpty()
                val recording = intent?.getBooleanExtra(EXTRA_RECORDING, false) == true
                val notification = buildNotification(roomId, recording)
                startCompat(notification, includeProjection = false)
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        releaseLocks()
        super.onDestroy()
    }

    private fun acquireLocks() {
        runCatching {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sozvon:call").apply {
                    setReferenceCounted(false)
                }
            }
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire(4 * 60 * 60 * 1000L)
            }
        }
        runCatching {
            if (wifiLock == null) {
                val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                } else {
                    @Suppress("DEPRECATION")
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF
                }
                wifiLock = wm.createWifiLock(mode, "sozvon:wifi").apply {
                    setReferenceCounted(false)
                }
            }
            if (wifiLock?.isHeld == false) {
                wifiLock?.acquire()
            }
        }
    }

    private fun releaseLocks() {
        runCatching {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        }
        wakeLock = null
        runCatching {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        }
        wifiLock = null
    }

    private fun startCompat(notification: Notification, includeProjection: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val hasMic = ContextCompat.checkSelfPermission(this, android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED
            val hasCam = ContextCompat.checkSelfPermission(this, android.Manifest.permission.CAMERA) == android.content.pm.PackageManager.PERMISSION_GRANTED
            var type = 0
            if (hasMic) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            if (hasCam && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
            }
            if (includeProjection) {
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            }
            if (type == 0) {
                stopSelf()
                return
            }
            val started = runCatching {
                ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type)
            }.isSuccess
            if (!started) {
                // Retry with the single most critical permitted type (never untyped on API 34+).
                val fallbackType = when {
                    includeProjection -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                    hasMic -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                    hasCam && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
                    else -> 0
                }
                if (fallbackType != 0) {
                    val ok = runCatching {
                        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fallbackType)
                    }.isSuccess
                    if (!ok) stopSelf()
                } else {
                    stopSelf()
                }
            }
        } else {
            runCatching { startForeground(NOTIFICATION_ID, notification) }.onFailure { stopSelf() }
        }
    }

    private fun buildNotification(roomId: String, recording: Boolean): Notification {
        ensureChannel()
        val openIntent = Intent(this, CallActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(CallActivity.EXTRA_ROOM_ID, roomId)
        }
        val pi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (recording) "Идёт запись созвона" else "Созвон активен"
        val body = if (roomId.isNotBlank()) "Комната $roomId · нажмите, чтобы вернуться" else "Нажмите, чтобы вернуться в звонок"

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setContentIntent(pi)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .build()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (mgr.getNotificationChannel(CHANNEL_ID) == null) {
                val ch = NotificationChannel(
                    CHANNEL_ID,
                    "Активный созвон",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "Удерживает соединение и запись во время звонка"
                    setShowBadge(false)
                }
                mgr.createNotificationChannel(ch)
            }
        }
    }
}
