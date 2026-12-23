'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(process.env.QG_VOICE_SOURCE||path.join(__dirname,'../queuego-voice-web.js'),'utf8');
const session={sessionId:'11111111-1111-4111-8111-111111111111',accessToken:'test-token',userId:'user'};
const call={id:'22222222-2222-4222-8222-222222222222',order_id:'33333333-3333-4333-8333-333333333333',topic:'qg-call:22222222-2222-4222-8222-222222222222',status:'ringing'};
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
async function settle(){for(let i=0;i<10;i++)await Promise.resolve()}
function harness(){
  const intervals=new Map(),messages=[];let timer=0;
  const window={addEventListener(){},removeEventListener(){}};
  const document={hidden:false,getElementById(){return true},addEventListener(){},removeEventListener(){}};
  const context=vm.createContext({window,document,navigator:{},console:{warn(){}},AbortSignal,
    setInterval(fn){const id=++timer;intervals.set(id,fn);return id},clearInterval(id){intervals.delete(id)},
    setTimeout(){return ++timer},clearTimeout(){},fetch:async()=>({ok:false,status:503,json:async()=>({error:'TURN relay not configured',turnReady:false})})});
  vm.runInContext(source,context);
  const controller=window.QueueGoVoiceWeb.create({url:'https://example.invalid',key:'test-key',getToken:async()=>session.accessToken,getSession:()=>session,setSession(){},getUserId:()=>session.userId,toast:message=>messages.push(message)});
  controller.ensureSession=async()=>session;controller.showOverlay=()=>{};controller.renderOverlay=()=>{};
  return {controller,intervals,messages,context};
}

function installAudio(context,running=true){
  const nodes=[];let closed=0;
  class AudioContext{
    constructor(){this.state=running?'running':'suspended';this.currentTime=0;this.destination={}}
    resume(){this.state='running';return Promise.resolve()}
    close(){this.state='closed';closed++;return Promise.resolve()}
    createOscillator(){const node={frequency:{},connect(){},disconnect(){},start(){},stop(){this.stopped=true}};nodes.push(node);return node}
    createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){}},connect(){},disconnect(){}}}
  }
  context.window.AudioContext=AudioContext;return {nodes,get closed(){return closed}};
}

(async()=>{
  let checks=0;
  // A poll started before Answer may return none after the server accepts.
  {
    const {controller:c}=harness(),poll=deferred(),mic=deferred();
    c.phase='incoming';c.call={...call};c.rpc=async name=>name==='qg_call_incoming'?poll.promise:{...call,status:'accepted'};
    c.requestMic=()=>mic.promise;c.connect=async accepted=>{c.call=accepted;c.phase='connecting'};
    const refresh=c.refreshIncoming();await settle();const answer=c.answer();
    poll.resolve({none:true});await refresh;
    assert.equal(c.phase,'answering','late empty incoming poll must not clear the answering call');
    assert.equal(c.call.id,call.id);mic.resolve({});await answer;assert.equal(c.phase,'connecting');checks++;
  }
  // A late ringing result must not restore incoming UI over a connected call.
  {
    const {controller:c}=harness(),poll=deferred();c.phase='incoming';c.call={...call};c.rpc=()=>poll.promise;
    const refresh=c.refreshIncoming();await settle();++c.operation;c.phase='connected';c.call={...call,status:'accepted'};
    poll.resolve({...call});await refresh;assert.equal(c.phase,'connected');assert.equal(c.call.status,'accepted');checks++;
  }
  // Repeated taps while the microphone prompt is pending send one Answer.
  {
    const {controller:c}=harness(),mic=deferred();let microphoneRequests=0,answers=0;
    c.phase='incoming';c.call={...call};c.requestMic=()=>{microphoneRequests++;return mic.promise};
    c.rpc=async()=>{answers++;return {...call,status:'accepted'}};c.connect=async()=>{c.phase='connecting'};
    const first=c.answer(),second=c.answer();assert.equal(microphoneRequests,1);mic.resolve({});await Promise.all([first,second]);assert.equal(answers,1);checks++;
  }
  // Repeated outgoing taps cannot consume multiple server call attempts.
  {
    const {controller:c}=harness(),mic=deferred();let microphoneRequests=0,starts=0;
    c.requestMic=()=>{microphoneRequests++;return mic.promise};c.startRpcWithRecovery=async()=>{starts++;throw new Error('call rate limited')};
    const first=c.start(call.order_id,'rider'),second=c.start(call.order_id,'rider');
    assert.equal(microphoneRequests,1);mic.resolve({});await Promise.all([first,second]);assert.equal(starts,1);checks++;
  }
  // An old active check must not hang up a later call.
  {
    const {controller:c}=harness(),poll=deferred();c.call={...call,status:'accepted'};c.phase='connected';c.rpc=()=>poll.promise;
    const verify=c.verifyActive();await settle();c.finish('ended');
    const next={...call,id:'44444444-4444-4444-8444-444444444444',status:'accepted'};c.call=next;c.phase='connected';
    poll.resolve({none:true});await verify;assert.equal(c.phase,'connected');assert.equal(c.call.id,next.id);checks++;
  }
  // Missing relay configuration fails explicitly; no STUN-only success claim.
  {
    const {controller:c,messages}=harness();await assert.rejects(c.iceConfig(call.id,session),/ตั้งค่าบริการเสียงไม่ครบ/);
    c.fail(new Error('call rate limited'));assert.match(messages[0],/3 ครั้งใน 5 นาที/);checks++;
  }
  // A lost initial ready signal is retried, and cleanup stops all retries.
  {
    const {controller:c,intervals}=harness(),signals=[];c.operation=7;
    c.iceConfig=async()=>[];c.openRealtime=async()=>{};c.openPeer=async()=>{};c.sendSignal=(event,payload)=>signals.push({event,payload});
    await c.connect({...call,status:'accepted'},false,7);assert.equal(signals.length,1);
    for(const fn of [...intervals.values()])fn();assert.equal(signals.filter(x=>x.event==='ready').length,2);
    c.remoteDescriptionReady=true;for(const fn of [...intervals.values()])fn();assert.equal(signals.filter(x=>x.event==='ready').length,2);
    c.finish('ended');assert.equal(intervals.size,0);checks++;
  }
  // A microphone prompt resolved after hangup must not leave recording active.
  {
    const {controller:c,context}=harness(),mic=deferred();let stopped=0;
    context.navigator.mediaDevices={getUserMedia:()=>mic.promise};
    const requested=c.requestMic();c.finish('ended');mic.resolve({getTracks:()=>[{stop(){stopped++}}]});
    await assert.rejects(requested);assert.equal(stopped,1);assert.equal(c.media,null);checks++;
  }
  // Incoming double ring repeats once per cadence, never once per poll.
  {
    const {controller:c,context,intervals}=harness(),audio=installAudio(context);
    c.unlockCallAudio();await settle();c.startCallTone('incoming');assert.equal(audio.nodes.length,4);
    c.startCallTone('incoming');assert.equal(audio.nodes.length,4);assert.equal(intervals.size,1);
    c.callToneLastAt=Date.now()-2500;for(const fn of [...intervals.values()])fn();assert.equal(audio.nodes.length,8);
    c.finish('ended');assert(audio.nodes.every(n=>n.stopped));assert.equal(intervals.size,0);assert.equal(c.callToneMode,null);checks++;
  }
  // Ringback uses a distinct two-frequency cadence and ends on acceptance.
  {
    const {controller:c,context}=harness(),audio=installAudio(context);c.unlockCallAudio();await settle();
    c.startCallTone('ringback');assert.equal(audio.nodes.length,2);assert.equal(audio.nodes[0].frequency.value,440);
    c.iceConfig=async()=>[];c.openRealtime=async()=>{};c.openPeer=async()=>{};c.sendSignal=()=>{};
    await c.connect({...call,status:'accepted'},true,c.operation);assert.equal(c.callToneMode,null);assert(audio.nodes.every(n=>n.stopped));c.finish('ended');checks++;
  }
  // Autoplay stays silent until a gesture resumes audio, then rings immediately.
  {
    const {controller:c,context}=harness(),audio=installAudio(context,false);
    c.startCallTone('incoming');assert.equal(audio.nodes.length,0);c._onAudioGesture();await settle();assert.equal(audio.nodes.length,4);
    c.destroy();assert.equal(audio.closed,1);assert.equal(c.callToneMode,null);checks++;
  }
  // Answer/Decline stop the tone immediately, before pending microphone/RPC work.
  {
    for(const action of ['answer','decline']){
      const {controller:c,context}=harness(),audio=installAudio(context),pending=deferred();
      c.phase='incoming';c.call={...call};c.unlockCallAudio();await settle();c.startCallTone('incoming');
      c.requestMic=()=>pending.promise;c.rpc=async()=>pending.promise;c.connect=async()=>{};
      const task=c[action]();assert.equal(c.callToneMode,null);assert(audio.nodes.every(n=>n.stopped));
      pending.resolve({...call,status:'accepted'});await task;c.finish('ended');
    }checks++;
  }
  // A gesture's audio-resume microtask must not replace the button before click.
  {
    const {controller:c,context}=harness();installAudio(context);let renders=0;
    c.phase='incoming';c.call={...call};c.renderOverlay=()=>{renders++};
    c._onAudioGesture();await settle();assert.equal(renders,0,'audio unlock must preserve the pressed call button');
    c.phase='connected';c._onAudioGesture();await settle();assert.equal(renders,0,'audio unlock must preserve hangup/mute buttons too');c.destroy();checks++;
  }
  // Repeated incoming polls must leave the same call's existing controls intact.
  {
    const {controller:c}=harness();let renders=0;c.renderOverlay=()=>{renders++};c.rpc=async()=>({...call});
    await c.refreshIncoming();assert.equal(renders,1);await c.refreshIncoming();await c.refreshIncoming();assert.equal(renders,1);
    c.rpc=async()=>({...call,id:'44444444-4444-4444-8444-444444444444'});await c.refreshIncoming();assert.equal(renders,2);c.destroy();checks++;
  }
  console.log(JSON.stringify({checks,failures:0,scope:'web voice asynchronous lifecycle and tone scheduling; mocked transport/audio, not physical audio acceptance'}));
})().catch(error=>{console.error(error);process.exitCode=1});
