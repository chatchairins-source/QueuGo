package com.queuego.shared
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.json.JSONObject
class Session(val sessionId:String="s",val accessToken:String="t")
class User(val id:String="callee")
class NativeAuth(val user:User=User(),val session:Session=Session())
data class NativeVoiceCall(val id:String="call",val orderId:String="order",val callerUserId:String="caller",val calleeUserId:String="callee",val status:String="ringing",val topic:String="topic")
class NativeVoiceCallApi {
 var pending:CompletableDeferred<NativeVoiceCall?>?=null
 var answerPending=CompletableDeferred<NativeVoiceCall>()
 var answers=0;var ends=0;var starts=0
 suspend fun incoming(a:NativeAuth):NativeVoiceCall?=pending?.await()?:NativeVoiceCall()
 suspend fun start(a:NativeAuth,o:String,t:String):NativeVoiceCall {starts++;return NativeVoiceCall()}
 suspend fun active(a:NativeAuth,o:String):NativeVoiceCall?=null
 suspend fun answer(a:NativeAuth,id:String):NativeVoiceCall{answers++;return answerPending.await()}
 suspend fun decline(a:NativeAuth,id:String){}
 suspend fun end(a:NativeAuth,id:String){ends++}
 suspend fun iceConfig(a:NativeAuth,id:String)=emptyList<String>()
}
enum class NativeVoiceRealtimeState { CONNECTED, FAILED, CLOSED }
class NativeVoiceRealtime { fun connect(a:String,t:String)=NativeVoiceRealtimeConnection() }
class NativeVoiceRealtimeConnection { val state=MutableStateFlow(NativeVoiceRealtimeState.CONNECTED);val signals=MutableSharedFlow<Signal>(); fun send(e:String,p:JSONObject)=true; fun updateAccessToken(t:String)=true; fun close(){} }
class Signal(val event:String,val payload:JSONObject)
enum class NativeVoicePeerState {CONNECTED,FAILED,CLOSED}
class NativeVoicePeer(c:android.content.Context,ice:List<String>,onLocalIce:(JSONObject)->Unit,onStateChanged:(NativeVoicePeerState)->Unit) { fun close(){};fun setMuted(v:Boolean){};fun setSpeakerEnabled(v:Boolean){}; suspend fun createOffer()=JSONObject();suspend fun acceptOfferAndCreateAnswer(p:JSONObject)=JSONObject(); suspend fun acceptAnswer(p:JSONObject){};fun addRemoteIce(p:JSONObject)=true }
object NativeVoiceForegroundService { fun prepare(c:android.content.Context,o:String,f:(Exception?)->Unit):Deferred<Unit> = CompletableDeferred(Unit);fun stop(c:android.content.Context,o:String){} }
class QueueGoHttpException(val statusCode:Int):Exception()
