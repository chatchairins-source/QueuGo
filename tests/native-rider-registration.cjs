const fs=require('fs'),assert=require('assert');
const read=p=>fs.readFileSync(p,'utf8');
let checks=0;const ok=(v,m)=>{assert.ok(v,m);checks++};

const login=read('native-android/rider/src/main/java/com/queuego/rider/RiderLoginScreen.kt');
const app=read('native-android/rider/src/main/java/com/queuego/rider/QueueGoRiderApp.kt');
const screen=read('native-android/rider/src/main/java/com/queuego/rider/RiderRegistrationScreen.kt');
const form=read('native-android/rider/src/main/java/com/queuego/rider/RiderRegistrationForm.kt');
const api=read('native-android/rider/src/main/java/com/queuego/rider/QueueGoApi.kt');

ok(login.includes('onRegister: () -> Unit'),'Rider login must expose the Native registration action');
ok(login.includes('Text("สมัครเป็นไรเดอร์"')&&login.includes('onClick = onRegister'),'Rider login must open Native registration from the signup button');
for(const legacy of ['Intent','Uri','ACTION_VIEW','startActivity']){
  ok(!login.includes(legacy),'Rider signup must not regress to external-browser navigation: '+legacy);
}

ok(app.includes('registrationOpen -> RiderRegistrationScreen'),'QueueGoRiderApp must render the Native Rider registration screen');
ok(app.includes('onRegister = { registrationOpen = true'),'Rider login signup action must open Native registration');
ok(app.includes('api.registerRider(form, password, documents'),'Native Rider registration must submit through QueueGoApi');
ok(app.includes('store.saveRegistrationCheckpoint')&&app.includes('store.finishRegistration'),'Native Rider registration must preserve/recover its checkpoint safely');

ok(app.includes('registrationOpen = cached.user.status == "pending" &&'),
   'Only a cached pending Rider may recover a registration draft at launch');
ok((app.match(/if \(validated\.user\.status != "pending"\) registrationOpen = false/g) || []).length === 2,
   'Startup and periodic session validation must dismiss a draft once the Rider leaves pending');

for(const label of ['ส่วนตัว','รถและพื้นที่','เอกสาร','ยืนยัน']){
  ok(screen.includes('"'+label+'"'),'Native Rider registration must retain four-step Production flow label: '+label);
}
ok(screen.includes('ActivityResultContracts.OpenDocument'),'Native Rider registration must use the system document picker');

const boundedPreview = screen.slice(screen.indexOf('@Composable private fun RegistrationDocumentPreview'));
ok(boundedPreview.includes('.widthIn(max = 280.dp)') &&
   boundedPreview.includes('.fillMaxWidth()') && boundedPreview.includes('.height(200.dp)'),
  'Document preview must fit in responsive upload card at fixed height');
ok(boundedPreview.includes('Modifier.fillMaxSize()') &&
   boundedPreview.includes('ContentScale.Fit'),
  'Portrait ID and driving documents must fit without crop or overflow');
ok(!boundedPreview.includes('.aspectRatio(') && !boundedPreview.includes('ContentScale.Crop'),
  'Preview must not stretch tall photos into the next upload card');

ok(screen.includes('loadRegistrationDraft')&&screen.includes('saveRegistrationDraft'),'Native Rider registration must support local draft resume');
ok(screen.includes('agreement')&&screen.includes('betaAgreement'),'Native Rider registration must require final consent state');

ok(form.includes('isNativeStrongPassword(password)'),'Rider signup must use the shared Native strong-password policy');
for(const key of ['rr-photo','rr-id-front','rr-id-back','rr-license','rr-prb','rr-vehicle-photo']){
  ok(form.includes('"'+key+'"'),'Native Rider registration must retain required document key '+key);
}
ok(form.includes('RIDER_DOCUMENTS.keys.all'),'Native Rider registration must require all mandatory documents before submission');

ok(api.includes('internal suspend fun registerRider'),'QueueGoApi must retain Native Rider registration backend flow');
ok(api.includes('/auth/v1/signup'),'Native Rider registration must create Supabase Auth account when needed');
ok(api.includes('"status","pending"'),'Native Rider registration must create a pending QueueGo user');
ok(api.includes('/rest/v1/rider_profiles'),'Native Rider registration must persist rider profile data');
ok(api.includes('/rest/v1/rider_profiles?select=id,rider_name,phone,vehicle_type,vehicle_plate,vehicle_status,vehicle_verified_at,metadata&user_id=eq.'),
  'Rider snapshot must fetch every profile field rendered by the Native profile UI');
ok(api.includes('"applicationStatus","pending"'),'Native Rider registration metadata must remain pending for Admin review');
ok(api.includes('RIDER_DOCUMENTS.keys.forEachIndexed'),'Native Rider registration must persist all required document payloads');
ok(api.includes('before.getJSONObject(0).optString("status") == "pending"'),'Resume/update must fail closed after Admin leaves pending state');
ok(api.split('throw RiderHttpException(code, message)').length - 1 >= 2,
  'Native Rider HTTP transport must preserve response status for session recovery');

console.log(JSON.stringify({checks,failures:0,scope:'Native Rider four-step registration, documents, resume and pending-review wiring'}));
