package expo.modules.flypvideofilter

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.net.Uri
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES20
import android.opengl.GLUtils
import android.os.Build
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.view.Surface
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

// "Share as video" for a clip (a live highlight or a voice clip, which are
// audio + a still cover): an H.264/AAC MP4 of the cover, fitted to 9:16 on a
// blurred, darkened copy of itself, with the FLYP logo and "@handle" in the
// corner (a watermark like TikTok's), for the length of the audio.
//
// Plain framework APIs rather than Media3: the still is composed once with
// Canvas, uploaded as a GL texture and drawn into the encoder's input surface
// a few times a second (eglPresentationTimeANDROID sets each frame's time),
// and the AAC track is copied as-is from the source file into the muxer. No
// decoding of the audio, so a 2-minute clip takes a few seconds.

class RenderClipOptions : Record {
  @Field var audioUri: String = ""
  @Field var imageUri: String? = null
  @Field var logoUri: String? = null
  @Field var outUri: String = ""
  @Field var width: Int = 720
  @Field var height: Int = 1280
  @Field var title: String? = null
  @Field var handle: String? = null
}

internal class ClipVideoException(code: String, message: String, cause: Throwable? = null) :
  CodedException(code, message, cause)

internal object ClipVideoRenderer {
  private const val FPS = 5
  private const val BIT_RATE = 2_000_000
  private const val MAX_DURATION_US = 5L * 60 * 1_000_000 // 5 min; clips are at most 2
  private const val TIMEOUT_US = 10_000L

  fun render(o: RenderClipOptions): Map<String, Any> {
    val width = evenSize(o.width, 720)
    val height = evenSize(o.height, 1280)
    val audioPath = toPath(o.audioUri)
      ?: throw ClipVideoException("ERR_CLIP_AUDIO", "The audio is not a local file: ${o.audioUri}")
    if (!File(audioPath).exists()) throw ClipVideoException("ERR_CLIP_AUDIO", "The audio file is missing")
    val outPath = toPath(o.outUri) ?: throw ClipVideoException("ERR_CLIP_OUTPUT", "outUri must be a file uri")
    val outFile = File(outPath)
    outFile.parentFile?.mkdirs()
    if (outFile.exists()) outFile.delete()

    // ----- audio: find the AAC track and its length -----
    val extractor = MediaExtractor()
    try {
      extractor.setDataSource(audioPath)
    } catch (e: Exception) {
      extractor.release()
      throw ClipVideoException("ERR_CLIP_AUDIO", "Could not read the audio: ${e.message}", e)
    }
    var audioIndex = -1
    var audioFormat: MediaFormat? = null
    for (i in 0 until extractor.trackCount) {
      val f = extractor.getTrackFormat(i)
      if (f.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
        audioIndex = i
        audioFormat = f
        break
      }
    }
    if (audioIndex < 0 || audioFormat == null) {
      extractor.release()
      throw ClipVideoException("ERR_CLIP_AUDIO", "The file has no audio track")
    }
    val mime = audioFormat.getString(MediaFormat.KEY_MIME)
    if (mime != MediaFormat.MIMETYPE_AUDIO_AAC) {
      extractor.release()
      throw ClipVideoException("ERR_CLIP_AUDIO_FORMAT", "Only AAC audio can be shared as video (got $mime)")
    }
    extractor.selectTrack(audioIndex)
    var durationUs = if (audioFormat.containsKey(MediaFormat.KEY_DURATION)) audioFormat.getLong(MediaFormat.KEY_DURATION) else 0L
    if (durationUs <= 0) durationUs = durationFromRetriever(audioPath)
    if (durationUs <= 0) {
      extractor.release()
      throw ClipVideoException("ERR_CLIP_AUDIO", "Could not tell how long the audio is")
    }
    if (durationUs > MAX_DURATION_US) {
      extractor.release()
      throw ClipVideoException("ERR_CLIP_TOO_LONG", "The clip is longer than 5 minutes")
    }

    // ----- the still frame -----
    val frame = try {
      composeFrame(width, height, o)
    } catch (e: OutOfMemoryError) {
      extractor.release()
      throw ClipVideoException("ERR_CLIP_IMAGE", "Not enough memory for the cover", e)
    }

    var muxer: MediaMuxer? = null
    var encoder: MediaCodec? = null
    var egl: EglWindow? = null
    var ok = false
    try {
      muxer = MediaMuxer(outPath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
        setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
        setInteger(MediaFormat.KEY_BIT_RATE, BIT_RATE)
        setInteger(MediaFormat.KEY_FRAME_RATE, FPS)
        setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
        // Frame times are taken from the encoder output as-is; no B-frames
        // keeps decode order = display order on every encoder.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
      }
      encoder = try {
        MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC).also {
          it.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        }
      } catch (e: Exception) {
        throw ClipVideoException("ERR_CLIP_ENCODER", "This phone could not start the H.264 encoder: ${e.message}", e)
      }
      val inputSurface = encoder.createInputSurface()
      encoder.start()
      egl = EglWindow(inputSurface)
      val drawer = StillDrawer(frame, width, height)
      frame.recycle()

      val state = MuxState(muxer, audioFormat)
      val info = MediaCodec.BufferInfo()
      val stepUs = 1_000_000L / FPS
      val last = ceil(durationUs.toDouble() / stepUs).toInt()
      for (i in 0..last) {
        drain(encoder, state, info, false)
        val ptsUs = min(i * stepUs, durationUs)
        drawer.draw()
        egl.setPresentationTime(ptsUs * 1000)
        egl.swap()
      }
      encoder.signalEndOfInputStream()
      drain(encoder, state, info, true)
      if (!state.started) throw ClipVideoException("ERR_CLIP_ENCODER", "The encoder produced no video")
      drawer.release()

      // ----- copy the AAC samples -----
      val maxSize = if (audioFormat.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) audioFormat.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE) else 0
      val buffer = ByteBuffer.allocateDirect(max(maxSize, 256 * 1024))
      val audioInfo = MediaCodec.BufferInfo()
      while (true) {
        buffer.clear()
        val size = extractor.readSampleData(buffer, 0)
        if (size < 0) break
        val flags = if ((extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
        audioInfo.set(0, size, max(extractor.sampleTime, 0L), flags)
        muxer.writeSampleData(state.audioTrack, buffer, audioInfo)
        extractor.advance()
      }
      try {
        muxer.stop()
      } catch (e: Exception) {
        throw ClipVideoException("ERR_CLIP_EXPORT", "Could not finish the video file: ${e.message}", e)
      }
      ok = true
    } catch (e: ClipVideoException) {
      throw e
    } catch (e: Exception) {
      throw ClipVideoException("ERR_CLIP_EXPORT", "Could not make the video: ${e.message}", e)
    } finally {
      try { encoder?.stop() } catch (_: Exception) {}
      try { encoder?.release() } catch (_: Exception) {}
      try { egl?.release() } catch (_: Exception) {}
      try { muxer?.release() } catch (_: Exception) {}
      extractor.release()
      if (!ok) outFile.delete()
    }
    return mapOf("uri" to Uri.fromFile(outFile).toString(), "durationMs" to (durationUs / 1000).toDouble())
  }

  private class MuxState(val muxer: MediaMuxer, val audioFormat: MediaFormat) {
    var videoTrack = -1
    var audioTrack = -1
    var started = false
  }

  private fun drain(encoder: MediaCodec, s: MuxState, info: MediaCodec.BufferInfo, endOfStream: Boolean) {
    val deadline = System.nanoTime() + 10_000_000_000L
    while (true) {
      // While frames are still coming, take only what is ready (eglSwapBuffers
      // blocks when the encoder's input is full); at the end, wait for the rest.
      val index = encoder.dequeueOutputBuffer(info, if (endOfStream) TIMEOUT_US else 0L)
      when {
        index == MediaCodec.INFO_TRY_AGAIN_LATER -> {
          if (!endOfStream) return
          if (System.nanoTime() > deadline) throw ClipVideoException("ERR_CLIP_ENCODER", "The encoder stopped responding")
        }
        index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
          if (s.started) throw ClipVideoException("ERR_CLIP_ENCODER", "The encoder changed format twice")
          s.videoTrack = s.muxer.addTrack(encoder.outputFormat)
          s.audioTrack = s.muxer.addTrack(s.audioFormat)
          s.muxer.start()
          s.started = true
        }
        index >= 0 -> {
          val data = encoder.getOutputBuffer(index)
          if ((info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) info.size = 0
          if (info.size > 0 && data != null && s.started) {
            data.position(info.offset)
            data.limit(info.offset + info.size)
            s.muxer.writeSampleData(s.videoTrack, data, info)
          }
          encoder.releaseOutputBuffer(index, false)
          if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) return
        }
        // INFO_OUTPUT_BUFFERS_CHANGED (old API levels): nothing to do with getOutputBuffer(index).
      }
    }
  }

  // ---------- the still ----------

  private fun composeFrame(w: Int, h: Int, o: RenderClipOptions): Bitmap {
    val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val c = Canvas(out)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    val cover = o.imageUri?.let { decode(it, max(w, h)) }

    if (cover != null) {
      // Background: the cover filling the frame, blurred (drawn tiny, then
      // scaled up with filtering twice) and darkened.
      val tinyW = max(1, w / 24)
      val tinyH = max(1, h / 24)
      val tiny = Bitmap.createBitmap(tinyW, tinyH, Bitmap.Config.ARGB_8888)
      Canvas(tiny).drawBitmap(cover, null, coverRect(cover.width, cover.height, tinyW.toFloat(), tinyH.toFloat()), paint)
      val mid = Bitmap.createScaledBitmap(tiny, max(1, w / 6), max(1, h / 6), true)
      c.drawBitmap(mid, null, Rect(0, 0, w, h), paint)
      tiny.recycle()
      mid.recycle()
      c.drawColor(Color.argb(140, 0, 0, 0))
      // Foreground: the whole cover, as large as fits with side margins.
      val box = RectF(0f, h * 0.12f, w.toFloat(), h * 0.80f)
      c.drawBitmap(cover, null, containRect(cover.width, cover.height, box), paint)
      cover.recycle()
    } else {
      // No cover: the branded card the app shows (FLYP waveform on navy).
      val g = Paint().apply {
        shader = LinearGradient(0f, 0f, 0f, h.toFloat(), Color.parseColor("#13246e"), Color.parseColor("#081245"), Shader.TileMode.CLAMP)
      }
      c.drawRect(0f, 0f, w.toFloat(), h.toFloat(), g)
      val logo = o.logoUri?.let { decode(it, 1024) }
      if (logo != null) {
        val lw = w * 0.62f
        val lh = lw * logo.height / logo.width
        c.drawBitmap(logo, null, RectF((w - lw) / 2, h * 0.40f - lh / 2, (w + lw) / 2, h * 0.40f + lh / 2), paint)
        logo.recycle()
      } else {
        drawWordmark(c, w / 2f, h * 0.40f, w * 0.16f, Paint.Align.CENTER, 255)
      }
    }

    // Title, centred under the picture (2 lines at most).
    val title = o.title?.trim().orEmpty()
    if (title.isNotEmpty()) {
      val tp = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = w * 0.05f
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        setShadowLayer(6f, 0f, 2f, Color.argb(160, 0, 0, 0))
      }
      val margin = (w * 0.08f).toInt()
      val layout = StaticLayout.Builder.obtain(title, 0, title.length, tp, w - 2 * margin)
        .setAlignment(Layout.Alignment.ALIGN_CENTER)
        .setMaxLines(2)
        .setEllipsize(TextUtils.TruncateAt.END)
        .build()
      c.save()
      c.translate(margin.toFloat(), h * 0.84f)
      layout.draw(c)
      c.restore()
    }

    // Watermark: logo + @handle, top-left, semi-opaque (like TikTok).
    val margin = w * 0.045f
    val markW = w * 0.25f
    var markBottom = margin
    val mark = o.logoUri?.let { decode(it, 512) }
    if (mark != null) {
      val mh = markW * mark.height / mark.width
      val p = Paint(paint).apply { alpha = 220 }
      // A soft shadow so the white logo reads on a light cover.
      val shadow = Paint(paint).apply { alpha = 90; colorFilter = android.graphics.PorterDuffColorFilter(Color.BLACK, android.graphics.PorterDuff.Mode.SRC_IN) }
      c.drawBitmap(mark, null, RectF(margin + 2, margin + 3, margin + markW + 2, margin + mh + 3), shadow)
      c.drawBitmap(mark, null, RectF(margin, margin, margin + markW, margin + mh), p)
      markBottom = margin + mh
      mark.recycle()
    } else {
      val size = w * 0.07f
      drawWordmark(c, margin, margin + size, size, Paint.Align.LEFT, 220)
      markBottom = margin + size * 1.2f
    }
    val handle = o.handle?.trim()?.removePrefix("@").orEmpty()
    if (handle.isNotEmpty()) {
      val hp = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        alpha = 230
        textSize = w * 0.036f
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        setShadowLayer(5f, 0f, 1.5f, Color.argb(180, 0, 0, 0))
      }
      val text = TextUtils.ellipsize("@$handle", hp, w * 0.6f, TextUtils.TruncateAt.END).toString()
      // A little to the right so it lines up with the logo's letters.
      c.drawText(text, margin + markW * 0.06f, markBottom + hp.textSize * 1.05f, hp)
    }
    return out
  }

  private fun drawWordmark(c: Canvas, x: Float, baseline: Float, size: Float, align: Paint.Align, alpha: Int) {
    val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.WHITE
      this.alpha = alpha
      textSize = size
      textAlign = align
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      letterSpacing = 0.08f
      setShadowLayer(6f, 0f, 2f, Color.argb(160, 0, 0, 0))
    }
    c.drawText("FLYP", x, baseline, p)
  }

  private fun coverRect(sw: Int, sh: Int, w: Float, h: Float): RectF {
    val scale = max(w / sw, h / sh)
    val dw = sw * scale
    val dh = sh * scale
    return RectF((w - dw) / 2, (h - dh) / 2, (w + dw) / 2, (h + dh) / 2)
  }

  private fun containRect(sw: Int, sh: Int, box: RectF): RectF {
    val scale = min(box.width() / sw, box.height() / sh)
    val dw = sw * scale
    val dh = sh * scale
    val cx = box.centerX()
    val cy = box.centerY()
    return RectF(cx - dw / 2, cy - dh / 2, cx + dw / 2, cy + dh / 2)
  }

  // Decodes a local image no larger than needed (EXIF rotation applied on
  // Android 9+ by ImageDecoder). Null when it cannot be read: the video is
  // still made, with the branded card / the wordmark instead.
  private fun decode(uri: String, maxSide: Int): Bitmap? {
    val path = toPath(uri) ?: return null
    val file = File(path)
    if (!file.exists()) return null
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
          decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
          val s = info.size
          val big = max(s.width, s.height)
          if (big > maxSide) {
            val f = maxSide.toFloat() / big
            decoder.setTargetSize(max(1, (s.width * f).toInt()), max(1, (s.height * f).toInt()))
          }
        }
      } else {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(path, bounds)
        var sample = 1
        while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide) sample *= 2
        BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample })
      }
    } catch (_: Exception) {
      null
    }
  }

  private fun durationFromRetriever(path: String): Long {
    val r = MediaMetadataRetriever()
    return try {
      r.setDataSource(path)
      (r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L) * 1000
    } catch (_: Exception) {
      0L
    } finally {
      try { r.release() } catch (_: Exception) {}
    }
  }

  private fun toPath(uri: String): String? = when {
    uri.startsWith("file://") -> Uri.parse(uri).path
    uri.startsWith("/") -> uri
    else -> null
  }

  private fun evenSize(v: Int, fallback: Int): Int {
    val n = if (v in 64..2160) v else fallback
    return n - (n % 2)
  }
}

// An EGL window surface over the encoder's input surface (the Grafika
// "CodecInputSurface" pattern). EGL_RECORDABLE_ANDROID so the encoder accepts it.
private class EglWindow(private val surface: Surface) {
  private val display: EGLDisplay
  private val context: EGLContext
  private val eglSurface: EGLSurface

  init {
    display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
    if (display == EGL14.EGL_NO_DISPLAY) throw ClipVideoException("ERR_CLIP_GL", "No EGL display")
    val version = IntArray(2)
    if (!EGL14.eglInitialize(display, version, 0, version, 1)) throw ClipVideoException("ERR_CLIP_GL", "eglInitialize failed")
    val attribs = intArrayOf(
      EGL14.EGL_RED_SIZE, 8,
      EGL14.EGL_GREEN_SIZE, 8,
      EGL14.EGL_BLUE_SIZE, 8,
      EGL14.EGL_ALPHA_SIZE, 8,
      EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
      EGL_RECORDABLE_ANDROID, 1,
      EGL14.EGL_NONE,
    )
    val configs = arrayOfNulls<EGLConfig>(1)
    val count = IntArray(1)
    if (!EGL14.eglChooseConfig(display, attribs, 0, configs, 0, 1, count, 0) || count[0] == 0 || configs[0] == null) {
      throw ClipVideoException("ERR_CLIP_GL", "No recordable EGL config")
    }
    context = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0)
    if (context == EGL14.EGL_NO_CONTEXT) throw ClipVideoException("ERR_CLIP_GL", "eglCreateContext failed")
    eglSurface = EGL14.eglCreateWindowSurface(display, configs[0], surface, intArrayOf(EGL14.EGL_NONE), 0)
    if (eglSurface == EGL14.EGL_NO_SURFACE) throw ClipVideoException("ERR_CLIP_GL", "eglCreateWindowSurface failed")
    if (!EGL14.eglMakeCurrent(display, eglSurface, eglSurface, context)) throw ClipVideoException("ERR_CLIP_GL", "eglMakeCurrent failed")
  }

  fun setPresentationTime(ns: Long) {
    EGLExt.eglPresentationTimeANDROID(display, eglSurface, ns)
  }

  fun swap() {
    if (!EGL14.eglSwapBuffers(display, eglSurface)) throw ClipVideoException("ERR_CLIP_GL", "eglSwapBuffers failed")
  }

  fun release() {
    EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
    EGL14.eglDestroySurface(display, eglSurface)
    EGL14.eglDestroyContext(display, context)
    EGL14.eglReleaseThread()
    EGL14.eglTerminate(display)
    surface.release()
  }

  companion object {
    private const val EGL_RECORDABLE_ANDROID = 0x3142
  }
}

// Draws one bitmap over the whole viewport.
private class StillDrawer(bitmap: Bitmap, private val width: Int, private val height: Int) {
  private val program: Int
  private val texture: Int
  private val aPos: Int
  private val aTex: Int
  private val quad: FloatBuffer

  init {
    program = link(
      "attribute vec4 aPos; attribute vec2 aTex; varying vec2 vTex; void main() { gl_Position = aPos; vTex = aTex; }",
      "precision mediump float; varying vec2 vTex; uniform sampler2D uTex; void main() { gl_FragColor = texture2D(uTex, vTex); }",
    )
    aPos = GLES20.glGetAttribLocation(program, "aPos")
    aTex = GLES20.glGetAttribLocation(program, "aTex")
    // x, y, u, v. The bitmap's first row is v = 0 and belongs at the top (y = 1).
    val v = floatArrayOf(
      -1f, -1f, 0f, 1f,
      1f, -1f, 1f, 1f,
      -1f, 1f, 0f, 0f,
      1f, 1f, 1f, 0f,
    )
    quad = ByteBuffer.allocateDirect(v.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply { put(v); position(0) }
    val ids = IntArray(1)
    GLES20.glGenTextures(1, ids, 0)
    texture = ids[0]
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
    GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, bitmap, 0)
  }

  fun draw() {
    GLES20.glViewport(0, 0, width, height)
    GLES20.glClearColor(0f, 0f, 0f, 1f)
    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
    GLES20.glUseProgram(program)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture)
    GLES20.glUniform1i(GLES20.glGetUniformLocation(program, "uTex"), 0)
    quad.position(0)
    GLES20.glVertexAttribPointer(aPos, 2, GLES20.GL_FLOAT, false, 16, quad)
    GLES20.glEnableVertexAttribArray(aPos)
    quad.position(2)
    GLES20.glVertexAttribPointer(aTex, 2, GLES20.GL_FLOAT, false, 16, quad)
    GLES20.glEnableVertexAttribArray(aTex)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    GLES20.glDisableVertexAttribArray(aPos)
    GLES20.glDisableVertexAttribArray(aTex)
  }

  fun release() {
    GLES20.glDeleteTextures(1, intArrayOf(texture), 0)
    GLES20.glDeleteProgram(program)
  }

  private fun link(vs: String, fs: String): Int {
    val p = GLES20.glCreateProgram()
    GLES20.glAttachShader(p, compile(GLES20.GL_VERTEX_SHADER, vs))
    GLES20.glAttachShader(p, compile(GLES20.GL_FRAGMENT_SHADER, fs))
    GLES20.glLinkProgram(p)
    val status = IntArray(1)
    GLES20.glGetProgramiv(p, GLES20.GL_LINK_STATUS, status, 0)
    if (status[0] == 0) throw ClipVideoException("ERR_CLIP_GL", "Shader link failed: ${GLES20.glGetProgramInfoLog(p)}")
    return p
  }

  private fun compile(type: Int, src: String): Int {
    val s = GLES20.glCreateShader(type)
    GLES20.glShaderSource(s, src)
    GLES20.glCompileShader(s)
    val status = IntArray(1)
    GLES20.glGetShaderiv(s, GLES20.GL_COMPILE_STATUS, status, 0)
    if (status[0] == 0) throw ClipVideoException("ERR_CLIP_GL", "Shader compile failed: ${GLES20.glGetShaderInfoLog(s)}")
    return s
  }
}
