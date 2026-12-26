package com.queuego.shared

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.os.Handler
import android.os.Looper
import java.io.Closeable

/** Owns call-progress audio independently of recomposition and incoming polls. */
internal class NativeVoiceCallFeedback(context: Context) : Closeable {
    private val appContext = context.applicationContext
    private val handler = Handler(Looper.getMainLooper())
    private var phase = NativeVoicePhase.IDLE
    private var ringtone: Ringtone? = null
    private var ringback: ToneGenerator? = null
    private var closed = false

    private val repeat = object : Runnable {
        override fun run() {
            if (closed) return
            when (phase) {
                NativeVoicePhase.INCOMING -> {
                    val audio = appContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                    if (audio.ringerMode == AudioManager.RINGER_MODE_NORMAL) {
                        runCatching {
                            val sound = ringtone ?: RingtoneManager.getRingtone(
                                appContext, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                            )?.also {
                                it.audioAttributes = AudioAttributes.Builder()
                                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
                                ringtone = it
                            }
                            if (sound != null && !sound.isPlaying) sound.play()
                        }
                    } else {
                        runCatching { ringtone?.stop() }
                    }
                }
                NativeVoicePhase.RINGING_OUT -> runCatching {
                    val tone = ringback ?: ToneGenerator(AudioManager.STREAM_VOICE_CALL, 65)
                        .also { ringback = it }
                    tone.startTone(ToneGenerator.TONE_SUP_RINGTONE, 1000)
                }
                else -> return
            }
            handler.postDelayed(this, 3000L)
        }
    }

    fun update(next: NativeVoicePhase) {
        handler.post {
            if (!closed && phase != next) {
                stopAudio()
                phase = next
                repeat.run()
            }
        }
    }

    private fun stopAudio() {
        handler.removeCallbacks(repeat)
        runCatching { ringtone?.stop() }
        ringtone = null
        runCatching { ringback?.stopTone() }
        runCatching { ringback?.release() }
        ringback = null
    }

    override fun close() {
        handler.post {
            closed = true
            stopAudio()
        }
    }
}
