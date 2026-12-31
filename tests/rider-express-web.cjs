const fs=require('node:fs'),assert=require('node:assert/strict');
const html=fs.readFileSync('rider/index.html','utf8'),express=fs.readFileSync('rider/rider-express.js','utf8');
let checks=0;const ok=(v,m)=>{assert(v,m);checks++;};
ok(html.includes("or=(order_type.eq.shopping")&&html.includes("fulfillment_vertical.eq.express")&&html.includes("status=in.(rider_assigned,preparing,ready,assigned,picked_up,in_progress)"),'Rider Web snapshot must see service/Express orders without dropping shopping');
ok(html.includes('rider-express.js?v=20261231-arrival3')&&html.includes('window.qgDeferredBoot=boot')&&html.includes('window.qgDeferredBoot?.()'),'Express parity must load before initial Rider boot');
ok(express.includes("fulfillment_vertical==='express'")&&express.includes("rider_delivery_payout"),'Express Rider income must use server-owned payout');
ok(express.includes("qgRiderActionOnce('express'")&&express.includes("'arrive_pickup'")&&express.includes("'start_transit'")&&express.includes("'arrive_dropoff'"),'Express Web must use shared action-once state transitions');
ok(express.includes("'qg_express_pickup_with_photo'")&&express.includes("'qg_express_complete_with_photo'"),'Express Web must use existing proof RPCs');
ok(express.includes('qg-rider-express-proof-v1:')&&express.includes('qg_pickup_proofs')&&express.includes('qg_delivery_proofs'),'Express proof must persist uploaded path and reconcile ambiguous commits');
ok(express.includes('Express ส่งด่วน')&&express.includes('รับพัสดุ')&&express.includes('ส่งพัสดุ'),'Express cards must use parcel semantics');
ok(express.includes("kind:'expressPickup'")&&express.includes("kind:'expressDropoff'"),'QueueGo navigation must keep Express pickup/dropoff stages distinct');
ok(express.includes('qgOpenCashConfirmPage({amount:cash')&&express.includes('ค่าส่งเงินสดที่ต้องเก็บ'),'Express completion must confirm cash collection');
const {JSDOM}=require('jsdom');
const dom=new JSDOM('<main></main>',{runScripts:'outside-only'});
const start=express.indexOf('  function qgOpenCashConfirmPage(');
const end=express.indexOf('  window.qgExpressProofPage=',start);
let slide,confirmed=0,returned=0;
dom.window.qgBindSlideConfirm=(_,complete)=>{slide=complete};
dom.window.toast=()=>{};
const open=dom.window.eval(express.slice(start,end)+';qgOpenCashConfirmPage');
const args={amount:130,onBack:()=>{returned++},onConfirm:async()=>{confirmed++}};
(async()=>{
  ok(!open({...args,amount:NaN}),'Unknown cash amount cannot open confirmation');
  ok(open(args),'Valid cash amount opens confirmation');
  ok(!open(args),'Only one confirmation may be open');
  ok(dom.window.document.body.textContent.includes('฿130'),'Show the exact cash amount');
  dom.window.document.querySelector('header button').click();
  ok(confirmed===0&&returned===1,'Back returns to the photo without completing');
  ok(open(args),'Confirmation can be opened after returning');
  await slide();
  ok(confirmed===1&&!dom.window.document.querySelector('#qg-express-cash-confirm'),'Slide invokes existing completion and closes the screen');
  dom.window.close();
console.log(JSON.stringify({checks,failures:0,scope:'Rider Web Express targeted offer, active state machine, QueueGo navigation, cash and proof reuse; no Production mutation'}));
})().catch(error=>{console.error(error);process.exitCode=1});

ok(express.includes('id="primary-action-') && html.includes("primary=by('primary-action-'+o.id)"), 'Express action button must use the shared click binding');

ok(express.includes('qg-cash-confirm-dock') && express.includes('สไลด์เพื่อยืนยันรับเงินและจบงาน'), 'Express cash confirmation shows the completion slider');
ok(express.includes("overlay.id='qg-arrival-guard'") && express.includes('qg-arrival-distance') && express.includes('qg-arrival-proceed'), 'Express distant or missing GPS offers an advisory arrival confirmation');
