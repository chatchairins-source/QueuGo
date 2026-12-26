package android.content
open class Context { val applicationContext get()=this; val audio=android.media.AudioManager(); fun getSystemService(name:String):Any=audio; companion object { const val AUDIO_SERVICE="audio" } }
