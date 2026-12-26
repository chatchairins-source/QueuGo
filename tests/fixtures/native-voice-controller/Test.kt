package com.queuego.shared
import android.os.Handler
import android.media.*
import kotlinx.coroutines.*
fun main()=runBlocking {
 val context=android.content.Context()
 val sound=NativeVoiceCallFeedback(context)
 sound.update(NativeVoicePhase.INCOMING);Handler.drain();check(Ringtone.plays==1)
 sound.update(NativeVoicePhase.INCOMING);Handler.drain();check(Ringtone.plays==1)
 sound.update(NativeVoicePhase.CONNECTING);Handler.drain();check(Ringtone.stops==1);check(Handler.delayed.isEmpty())
 sound.update(NativeVoicePhase.RINGING_OUT);Handler.drain();check(ToneGenerator.starts==1)
 Handler.tick();check(ToneGenerator.starts==2)
 sound.update(NativeVoicePhase.ENDED);Handler.drain();check(ToneGenerator.releases==1);check(Handler.delayed.isEmpty())
 context.audio.ringerMode=0;sound.update(NativeVoicePhase.INCOMING);Handler.drain();check(Ringtone.plays==1)
 sound.close();Handler.drain();sound.update(NativeVoicePhase.RINGING_OUT);Handler.drain();check(ToneGenerator.starts==2)
 val api=NativeVoiceCallApi();val controller=NativeVoiceCallController(context,api);val auth=NativeAuth()
 controller.refreshIncoming(auth);Handler.drain();check(controller.state.value.phase==NativeVoicePhase.INCOMING)
 val pending=CompletableDeferred<NativeVoiceCall?>();api.pending=pending
 val poll=async(start=CoroutineStart.UNDISPATCHED){controller.refreshIncoming(auth)}
 controller.answerIncoming(auth);check(controller.state.value.phase==NativeVoicePhase.CONNECTING)
 controller.answerIncoming(auth)
 pending.complete(NativeVoiceCall());poll.await();check(controller.state.value.phase==NativeVoicePhase.CONNECTING)
 withTimeout(3000){while(api.answers==0)delay(10)};check(api.answers==1)
 controller.hangUp();check(controller.state.value.phase==NativeVoicePhase.ENDED)
 api.answerPending.complete(NativeVoiceCall(status="accepted"));delay(50);check(controller.state.value.phase==NativeVoicePhase.ENDED)
 controller.close();Handler.drain()
 val api2=NativeVoiceCallApi();val c2=NativeVoiceCallController(context,api2)
 c2.refreshIncoming(auth);val late=CompletableDeferred<NativeVoiceCall?>();api2.pending=late
 val poll2=async(start=CoroutineStart.UNDISPATCHED){c2.refreshIncoming(auth)}
 c2.hangUp();late.complete(NativeVoiceCall());poll2.await();check(c2.state.value.phase==NativeVoicePhase.ENDED)
 c2.close();Handler.drain()
 println("PASS: actual Kotlin feedback lifecycle, silent mode, repeat cleanup, late incoming after Answer/HangUp, duplicate Answer; stub Android/audio/API, no device or backend acceptance")
}
