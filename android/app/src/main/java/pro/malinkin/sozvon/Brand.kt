package pro.malinkin.sozvon

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.drawable.GradientDrawable
import android.view.View

object Brand {
    val PAPER = Color.parseColor("#F7F6F2")
    val CARD = Color.parseColor("#FBFBF8")
    val SOFT = Color.parseColor("#EEF0E8")
    val INK = Color.parseColor("#1E211E")
    val MUTED = Color.parseColor("#5C615A")
    val LINE = Color.parseColor("#D8DCD1")
    val BORDER_CONTROL = Color.parseColor("#7B8278")
    val OLIVE = Color.parseColor("#5A6B47")
    val OLIVE_DEEP = Color.parseColor("#475637")
    val OLIVE_SOFT = Color.parseColor("#E6ECD9")
    val ACCENT = Color.parseColor("#B04025")
    val ACCENT_SOFT = Color.parseColor("#F5E5DF")
    val DARK = Color.parseColor("#181A1F")
    val DARK_AVATAR = Color.parseColor("#2B3038")
    val WHITE_WARM = Color.parseColor("#FDFDF9")

    fun dp(ctx: Context, value: Int): Int =
        (value * ctx.resources.displayMetrics.density).toInt()

    fun roundedBg(fillColor: Int, radiusDp: Int, strokeColor: Int = 0, strokeDp: Int = 0, ctx: Context): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = radiusDp * ctx.resources.displayMetrics.density
            setColor(fillColor)
            if (strokeDp > 0 && strokeColor != 0) {
                setStroke(dp(ctx, strokeDp), strokeColor)
            }
        }
    }
}

class BrandMarkView(context: Context) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val path = Path()

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val sx = width / 68f
        val sy = height / 72f

        fun drawPoly(color: Int, vararg pts: Float) {
            paint.color = color
            path.reset()
            path.moveTo((pts[0] - 18f) * sx, (pts[1] - 14f) * sy)
            var i = 2
            while (i < pts.size) {
                path.lineTo((pts[i] - 18f) * sx, (pts[i + 1] - 14f) * sy)
                i += 2
            }
            path.close()
            canvas.drawPath(path, paint)
        }

        drawPoly(Brand.INK, 24f, 74f, 36f, 74f, 60f, 20f, 48f, 20f)
        drawPoly(Brand.OLIVE, 44f, 80f, 54.5f, 80f, 74.1f, 36f, 63.6f, 36f)
        drawPoly(Brand.ACCENT, 66.3f, 30f, 76.8f, 30f, 81.3f, 20f, 70.8f, 20f)
    }
}
