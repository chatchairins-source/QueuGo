const fs=require('node:fs'),assert=require('node:assert/strict');
const app=fs.readFileSync('native-android/rider/src/main/java/com/queuego/rider/QueueGoRiderApp.kt','utf8');
const card=fs.readFileSync('native-android/rider/src/main/java/com/queuego/rider/RiderExpressCard.kt','utf8');
const api=fs.readFileSync('native-android/rider/src/main/java/com/queuego/rider/QueueGoApi.kt','utf8');
const proof=fs.readFileSync('native-android/rider/src/main/java/com/queuego/rider/RiderPendingProofStore.kt','utf8');
const customer=fs.readFileSync('native-android/customer/src/main/java/com/queuego/customer/CustomerExpressScreen.kt','utf8');
const migration=fs.readFileSync('supabase/migrations/20261018031500_express_phase1_shared_dispatch.sql','utf8');
let checks=0;const ok=(v,m)=>{assert(v,m);checks++;};
ok((app.match(/takeUnless \{ it\.isPassenger \|\| it\.isExpress \}/g)||[]).length>=2,'Express must not query food shop/item metadata');
ok(app.includes('RiderExpressCard(')&&
   app.includes('onArrivePickup = { requestArrival(activeJob, "shop") }')&&
   app.includes('onStartTransit = { commitExpressAction(activeJob, "start_transit", "เริ่มนำส่งพัสดุแล้ว") }')&&
   app.includes('onArriveDropoff = { requestArrival(activeJob, "customer") }'),
  'Express active job must wire pickup, transit and dropoff to Express-specific guarded actions');
ok(app.includes('"expressPickup" -> api.expressPickupWithPhoto')&&app.includes('"expressDelivery" -> api.expressCompleteWithPhoto'),'Express proof must use Express-specific photo RPCs');
ok(app.includes('job.isExpress && mode == "pickup" -> "expressPickup"')&&app.includes('job.isExpress && mode == "delivery" -> "expressDelivery"'),'Express proof must have durable workflow identities');
ok(proof.includes('"expressPickup" -> status == "rider_assigned"')&&proof.includes('"expressDelivery" -> status == "in_progress" && customerArrived'),'Express process recovery must follow authoritative stages');
for(const token of ['ถึงจุดรับแล้ว','ถ่ายรูปและรับพัสดุ','เริ่มนำส่ง','ถึงจุดส่งแล้ว','ถ่ายรูปส่งและจบงาน']) ok(card.includes(token),'Express Rider step missing '+token);
ok(card.includes('expressSenderName')&&card.includes('expressReceiverName')&&card.includes('expressWeightKg'),'Express Rider card must show parcel/sender/receiver facts');
ok(app.includes('job.isExpress -> "Express ส่งด่วน"')&&app.includes('job.isExpress -> "รับพัสดุ"')&&app.includes('job.isExpress -> "ส่งพัสดุ"'),'Express offer must not render food-shop wording');
ok(api.includes('qg_express_pickup_with_photo')&&api.includes('qg_express_complete_with_photo'),'Express UI must reuse the existing proof RPC client');
ok(customer.includes('queuego_request_express')&&customer.includes('queuego_express_state'),'Unified Express checkout must contain the Customer request/state surface');
const migrationLower=migration.toLowerCase();
ok(migrationLower.includes('create or replace function public.queuego_request_express')&&migrationLower.includes('qg_express_pickup_with_photo')&&migrationLower.includes('qg_express_complete_with_photo'),'Unified Express checkout must contain the shared backend request and proof RPCs');
console.log(JSON.stringify({checks,failures:0,scope:'Native Rider Express offer/active/proof presentation and state-machine wiring; no Production mutation'}));
