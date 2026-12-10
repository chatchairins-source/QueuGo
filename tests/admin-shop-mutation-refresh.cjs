const fs=require('fs'),assert=require('assert/strict'),{JSDOM}=require('jsdom');
const tick=async()=>{for(let i=0;i<6;i++)await new Promise(r=>setImmediate(r))};
const uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
async function verifyShopReviewRefresh(html){
 const refreshStart=html.indexOf('  async function refreshAfterShopReview(){');
 const start=refreshStart>=0?refreshStart:html.indexOf('  window.adminApproveUser=async id=>');
 const end=html.indexOf('  window.adminSecurityAction=',start);
 assert(start>=0&&end>start,'shop review handlers missing');
 const review=html.slice(start,end);
 const {runInNewContext}=require('node:vm');
 for(const action of ['adminApproveUser','adminRequestShopChanges','adminRejectUser']){
  for(const failure of ['directory','render','rpc',null]){
   const shop={id:uid(3),type:'shop',onboardingStatus:'pending_approval',shopProfileId:uid(303)};
   const window={},toasts=[],warnings=[];
   let requests=0;
   runInNewContext(review,{
    window, busy:new Set(), dbGet:()=>[shop], location:{hash:'#admin-governance'},
    qgAdminInput:async()=> 'เหตุผลทดสอบ', qtGetAccessToken:async()=> 'fixture',
    qtSupabaseTable:async()=>{requests++;if(failure==='rpc')throw Error('fixture rejection')},
    qtHydrateAdminDirectory:async()=>{if(failure==='directory')throw Error('fixture read failure')},
    renderAdminGovernance:()=>{if(failure==='render')throw Error('fixture render failure')},
    toast:message=>toasts.push(message), console:{warn:message=>warnings.push(message)},
    setTimeout:()=>{}
   });
   await window[action](shop.id);
   const context=action+' '+failure;
   assert.equal(requests,1,context);
   assert.equal(toasts.length,1,context);
   assert.equal(toasts[0].includes('ไม่สำเร็จ'),failure==='rpc',context);
   assert.equal(warnings.length,Number(failure==='directory'||failure==='render'),context);
  }
 }
}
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
 await verifyShopReviewRefresh(html);checks+=48;
 d.window.close();
 console.log(JSON.stringify({checks,failures:0,scope:'Admin unopened-shop delete and shop archive keep authoritative RPC mutations but refresh only scoped Admin directory; failed mutations do not refresh; full hydrate forbidden; successful shop review survives refresh errors'}));
})().catch(e=>{console.error(e);process.exit(1)});
