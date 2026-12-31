package pro.malinkin.sozvon

import android.content.ContentValues
import android.content.Context
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.util.DisplayMetrics
import android.view.WindowManager
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class CallRecorder(private val context: Context) {

    data class Result(
        val uri: Uri,
        val fileName: String,
        val sizeBytes: Long,
        val locationLabel: String,
    )

    private var recorder: MediaRecorder? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var projection: MediaProjection? = null
    private var projectionCallback: MediaProjection.Callback? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var pfd: ParcelFileDescriptor? = null
    private var outputUri: Uri? = null
    private var legacyFile: File? = null
    private var fileName: String = ""
    private var locationLabel: String = "Загрузки / Sozvon"
    private var startedAtMs: Long = 0L

    val isRecording: Boolean
        get() = recorder != null

    val elapsedSeconds: Long
        get() = if (startedAtMs <= 0L) 0L else ((System.currentTimeMillis() - startedAtMs) / 1000L).coerceAtLeast(0L)

    fun currentSizeBytes(): Long {
        pfd?.let { return runCatching { it.statSize.coerceAtLeast(0L) }.getOrDefault(0L) }
        legacyFile?.let { return runCatching { it.length().coerceAtLeast(0L) }.getOrDefault(0L) }
        return 0L
    }

    /**
     * Returns null on success, or a human-readable error message on failure.
     */
    fun start(mediaProjection: MediaProjection, roomId: String, onStoppedBySystem: (() -> Unit)? = null): String? {
        if (isRecording) return null
        return try {
            projection = mediaProjection
            // Mandatory on Android 14+ (API 34/35) BEFORE createVirtualDisplay()!
            val cb = object : MediaProjection.Callback() {
                override fun onStop() {
                    mainHandler.post {
                        if (isRecording) {
                            onStoppedBySystem?.invoke()
                        }
                    }
                }
            }
            projectionCallback = cb
            mediaProjection.registerCallback(cb, mainHandler)

            val stamp = SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.US).format(Date())
            val safeRoom = roomId.ifBlank { "room" }
            fileName = "sozvon-${safeRoom}-${stamp}.mp4"

            val (w, h, dpi) = computeVideoSize()
            val mr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(context)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }

            mr.setAudioSource(MediaRecorder.AudioSource.MIC)
            mr.setVideoSource(MediaRecorder.VideoSource.SURFACE)
            mr.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            mr.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
            mr.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            mr.setVideoSize(w, h)
            mr.setVideoFrameRate(24)
            mr.setVideoEncodingBitRate(2_500_000)
            mr.setAudioEncodingBitRate(96_000)
            mr.setAudioSamplingRate(44_100)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                    put(MediaStore.Downloads.MIME_TYPE, "video/mp4")
                    put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Sozvon")
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: throw IllegalStateException("Не удалось создать файл записи")
                outputUri = uri
                pfd = context.contentResolver.openFileDescriptor(uri, "rw")
                    ?: throw IllegalStateException("Не удалось открыть файл записи")
                mr.setOutputFile(pfd!!.fileDescriptor)
                locationLabel = "Загрузки / Sozvon"
            } else {
                val dir = File(
                    context.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: context.filesDir,
                    "Sozvon"
                )
                if (!dir.exists()) dir.mkdirs()
                val f = File(dir, fileName)
                legacyFile = f
                outputUri = Uri.fromFile(f)
                mr.setOutputFile(f.absolutePath)
                locationLabel = "Movies / Sozvon"
            }

            mr.prepare()
            virtualDisplay = mediaProjection.createVirtualDisplay(
                "SozvonRecording",
                w,
                h,
                dpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                mr.surface,
                null,
                mainHandler
            )
            mr.start()
            recorder = mr
            startedAtMs = System.currentTimeMillis()
            null
        } catch (t: Throwable) {
            cleanupOnError()
            t.message?.takeIf { it.isNotBlank() } ?: t.javaClass.simpleName
        }
    }

    fun stop(): Result? {
        val mr = recorder ?: return null
        recorder = null

        var stopOk = true
        runCatching { mr.stop() }.onFailure { stopOk = false }
        runCatching { mr.reset() }
        runCatching { mr.release() }

        runCatching { virtualDisplay?.release() }
        virtualDisplay = null

        projectionCallback?.let { cb ->
            runCatching { projection?.unregisterCallback(cb) }
        }
        projectionCallback = null

        runCatching { projection?.stop() }
        projection = null

        val sizeBytes = currentSizeBytes()
        runCatching { pfd?.close() }
        pfd = null

        val uri = outputUri
        outputUri = null
        val savedName = fileName
        val savedLocation = locationLabel
        startedAtMs = 0L

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && uri != null) {
            if (stopOk && sizeBytes > 1024L) {
                val cv = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
                runCatching { context.contentResolver.update(uri, cv, null, null) }
            } else {
                runCatching { context.contentResolver.delete(uri, null, null) }
                return null
            }
        } else if (!stopOk || sizeBytes <= 1024L) {
            runCatching { legacyFile?.delete() }
            legacyFile = null
            return null
        }

        return if (uri != null) Result(uri, savedName, sizeBytes, savedLocation) else null
    }

    private fun cleanupOnError() {
        runCatching { recorder?.reset() }
        runCatching { recorder?.release() }
        recorder = null
        runCatching { virtualDisplay?.release() }
        virtualDisplay = null
        projectionCallback?.let { cb ->
            runCatching { projection?.unregisterCallback(cb) }
        }
        projectionCallback = null
        runCatching { projection?.stop() }
        projection = null
        runCatching { pfd?.close() }
        pfd = null
        val uri = outputUri
        outputUri = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && uri != null) {
            runCatching { context.contentResolver.delete(uri, null, null) }
        }
        startedAtMs = 0L
    }

    private fun computeVideoSize(): Triple<Int, Int, Int> {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dm = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(dm)
        var w = dm.widthPixels
        var h = dm.heightPixels
        val maxSide = 1280
        val largest = maxOf(w, h)
        if (largest > maxSide) {
            val scale = maxSide.toFloat() / largest.toFloat()
            w = (w * scale).toInt()
            h = (h * scale).toInt()
        }
        // H.264 requires even dimensions.
        w = (w / 2) * 2
        h = (h / 2) * 2
        if (w < 320) w = 320
        if (h < 320) h = 320
        return Triple(w, h, dm.densityDpi.coerceAtLeast(160))
    }
}
