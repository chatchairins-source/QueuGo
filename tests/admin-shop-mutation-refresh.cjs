const fs=require('fs'),assert=require('assert/strict'),{JSDOM}=require('jsdom');
const tick=async()=>{for(let i=0;i<6;i++)await new Promise(r=>setImmediate(r))};
const uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
(async()=>{
 const html=fs.readFileSync('admin/index.html','utf8');
 const start=html.indexOf('async function qgAdminDeleteUnopenedShop(userId)');
 const endMarker='window.qgAdminArchiveShop=qgAdminArchiveShop;';
 const end=html.indexOf(endMarker,start);
 assert(start>0&&end>start,'shop mutation functions missing');
 const code=html.slice(start,end+endMarker.length);
 const d=new JSDOM('<main></main>',{url:'https://isolated.invalid/admin/#admin-governance',runScripts:'outside-only'}),w=d.window;
 const unopened={id:uid(1),type:'shop',name:'ร้านสมัครใหม่',phone:'0800000001',shopProfileId:null};
 const live={id:uid(2),type:'shop',name:'ร้านเปิดแล้ว',shopName:'ร้านเปิดแล้ว',phone:'0800000002',shopProfileId:uid(202)};
 let users=[unopened,live],calls=[],directoryHydrates=0,fullHydrates=0,renders=0,tabs=[],toasts=[],failArchive=false;
 w.dbGet=(key,fallback)=>key==='qt_users'?users:fallback;
 w.qgAdminInput=async()=> 'เหตุผลทดสอบ';
 w.confirm=()=>true;
 w.qtGetAccessToken=async()=> 'fixture';
 w.qtSupabaseTable=async(path,options={})=>{calls.push({path,options});if(failArchive&&path.includes('archive_shop'))throw Error('fixture mutation failed');return true};
 w.qtHydrateAdminDirectory=async()=>{directoryHydrates++};
 w.qtHydrateDatabase=async()=>{fullHydrates++;throw Error('full hydrate must never run')};
 w.renderAdminGovernance=()=>{renders++};
 w.qtAdminTab=tab=>tabs.push(tab);
 w.toast=m=>toasts.push(String(m));
 w.setTimeout=fn=>{fn();return 1};
 w.eval(code);
 let checks=0;
 await w.qgAdminDeleteUnopenedShop(unopened.id);await tick();
 assert(calls.some(x=>x.path==='rpc/queuego_admin_delete_unopened_shop'&&x.options.body.p_shop_user_id===unopened.id));checks++;
 assert.equal(directoryHydrates,1);assert.equal(fullHydrates,0);assert.equal(renders,1);assert(tabs.includes('qt-sec-shops'));checks+=4;
 await w.qgAdminArchiveShop(live.id);await tick();
 assert(calls.some(x=>x.path==='rpc/queuego_admin_archive_shop'&&x.options.body.p_shop_id===live.shopProfileId));checks++;
 assert.equal(directoryHydrates,2);assert.equal(fullHydrates,0);assert.equal(renders,2);checks+=3;
 // Failed server mutation must not refresh or pretend success.
 failArchive=true;const before=directoryHydrates;await w.qgAdminArchiveShop(live.id);await tick();
 assert.equal(directoryHydrates,before);assert.equal(fullHydrates,0);assert(toasts.some(x=>x.includes('ดำเนินการไม่สำเร็จ')));checks+=3;
 assert(!code.includes('qtHydrateDatabase({light:false})'));assert.equal((code.match(/qtHydrateAdminDirectory\(\)/g)||[]).length,2);checks+=2;
 d.window.close();
 console.log(JSON.stringify({checks,failures:0,scope:'Admin unopened-shop delete and shop archive keep authoritative RPC mutations but refresh only scoped Admin directory; failed mutations do not refresh; full hydrate forbidden'}));
})().catch(e=>{console.error(e);process.exit(1)});

async function verifyShopReviewRefresh() {
 const html=fs.readFileSync('admin/index.html','utf8');
 const start=html.indexOf('  const busy=new Set();',html.indexOf('window.qgAdminOpenControl='));
 const end=html.indexOf('})();',start);
 assert(start>=0&&end>start,'Admin account action handlers missing');
 const vm=require('node:vm');
 const shop={id:uid(3),type:'shop',shopProfileId:uid(303),onboardingStatus:'pending_approval'};
 for(const [action,rpc,success] of [
  ['adminApproveUser','approve_shop','อนุมัติร้านค้าแล้ว'],
  ['adminRequestShopChanges','request_shop_changes','ส่งกลับให้ร้านแก้ไขแล้ว'],
  ['adminRejectUser','reject_shop','ปฏิเสธร้านค้าแล้ว']
 ]){
  for(const failure of ['refresh','render','write',null]){
   const toasts=[],writes=[];
   let refreshes=0;
   const context={
    window:{},dbGet:()=>[shop],qgAdminInput:async()=> 'ทดสอบ',
    qtGetAccessToken:async()=> 'fixture',
    qtSupabaseTable:async(path,options)=>{
     writes.push([path,options.body.p_shop_id]);
     if(failure==='write')throw Error('write failed');
    },
    qtHydrateAdminDirectory:async()=>{
     refreshes++;
     if(failure==='refresh')throw Error('refresh failed');
    },
    location:{hash:'#admin-governance'},
    renderAdminGovernance:()=>{if(failure==='render')throw Error('render failed')},
    setTimeout:()=>{},toast:message=>toasts.push(message),console:{warn:()=>{}}
   };
   vm.runInNewContext(html.slice(start,end),context);
   await context.window[action](shop.id);
   assert.deepEqual(writes,[['rpc/queuego_admin_'+rpc,shop.shopProfileId]]);
   assert.equal(refreshes,failure==='write'?0:1);
   if(failure==='write'){
    assert.equal(toasts.length,1);
    assert.match(toasts[0],/ไม่สำเร็จ.*write failed/);
   }else{
    assert.deepEqual(toasts,failure?[success,'บันทึกแล้ว แต่โหลดข้อมูลล่าสุดไม่ได้ กรุณารีเฟรช']: [success]);
   }
  }
 }
 console.log('Admin shop review: 12 mutation and refresh scenarios passed');
}
verifyShopReviewRefresh().catch(e=>{console.error(e);process.exitCode=1});

async function verifyRiderRejection() {
 const html=fs.readFileSync('admin/index.html','utf8'),vm=require('node:vm');
 const start=html.indexOf('  const busy=new Set();',html.indexOf('window.qgAdminOpenControl=')),end=html.indexOf('})();',start);
 for(const scenario of ['success','cancel','blank','switch','retry']){
  let admin={id:uid(90),type:'admin',status:'approved'},writes=[],reads=0,committed=false;
  const context={window:{},crypto:require('node:crypto').webcrypto,currentUser:()=>admin,dbGet:()=>[{id:uid(9),type:'rider'}],qgAdminInput:async()=>scenario==='cancel'?null:scenario==='blank'?' ':'เอกสารยังไม่ครบ',qtGetAccessToken:async()=> 'fixture',qtSupabaseTable:async(path,options={})=>{
   if(!options.method){reads++;if(scenario==='switch')admin={...admin,id:uid(91)};return [{id:uid(9),role:'rider',status:committed?'rejected':'pending',updated_at:'2026-12-28T00:00:00Z'}]}
   assert.equal(path,'rpc/qg_admin_account_action');writes.push(options.body);committed=true;if(scenario==='retry'&&writes.length===1)throw Error('lost reply');return {user_id:uid(9),status:'rejected',request_id:options.body.p_request_id};
  },qtHydrateAdminDirectory:async()=>{},location:{hash:'#admin-governance'},renderAdminGovernance:()=>{},setTimeout:()=>{},toast:()=>{},console:{warn:()=>{}}};
  vm.runInNewContext(html.slice(start,end),context);await context.window.adminRejectUser(uid(9));
  if(scenario==='retry'){await context.window.adminRejectUser(uid(9));assert.equal(writes.length,2);assert.equal(writes[0].p_request_id,writes[1].p_request_id);assert.equal(reads,1);}else assert.equal(writes.length,scenario==='success'?1:0);
  if(scenario==='success'){assert.equal(writes[0].p_reason,'เอกสารยังไม่ครบ');assert.equal(writes[0].p_action,'reject');assert.equal(writes[0].p_expected_status,'pending')}
 }
 console.log('Admin Rider rejection: reason persistence, cancellation and changed actor scenarios passed');
}
verifyRiderRejection().catch(e=>{console.error(e);process.exitCode=1});
