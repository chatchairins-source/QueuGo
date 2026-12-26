package android.media
class AudioAttributes { class Builder { fun setUsage(x:Int)=this; fun setContentType(x:Int)=this; fun build()=AudioAttributes() }; companion object { const val USAGE_NOTIFICATION_RINGTONE=1; const val CONTENT_TYPE_SONIFICATION=2 } }
class AudioManager { var ringerMode=RINGER_MODE_NORMAL; companion object { const val RINGER_MODE_NORMAL=2; const val STREAM_VOICE_CALL=0 } }
class Ringtone { var audioAttributes=AudioAttributes(); var isPlaying=false; fun play(){isPlaying=true; plays++}; fun stop(){isPlaying=false; stops++}; companion object { var plays=0; var stops=0 } }
object RingtoneManager { const val TYPE_RINGTONE=1; fun getDefaultUri(x:Int)=x; fun getRingtone(c:android.content.Context,u:Int)=Ringtone() }
class ToneGenerator(stream:Int,volume:Int) { fun startTone(t:Int,d:Int):Boolean { starts++; return true }; fun stopTone(){stops++}; fun release(){releases++}; companion object { const val TONE_SUP_RINGTONE=1; var starts=0; var stops=0; var releases=0 } }
