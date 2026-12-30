'use strict';
// Whole shipped Admin document in real mobile WebKit. Localhost-only transport fixtures.
const fs=require('fs'),http=require('http'),path=require('path'),assert=require('assert/strict'),cp=require('child_process');
const {webkit}=require('playwright-core');
const root=path.resolve(__dirname,'..'),owner='00000000-0000-4000-8000-000000000001';
(async()=>{
 let baseline=false;const server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const file=path.resolve(root,'.'+pathname+(pathname.endsWith('/')?'index.html':''));if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
  const baselinePath=pathname.split('/').filter(Boolean).join('/');const baselineFile=baselinePath?baselinePath+(pathname.endsWith('/')?'/index.html':''):'index.html';try{const body=baseline?cp.execFileSync('git',['show',`b8b9f9883b50d7da3efbd0d37d1e0080bc4b158e:${baselineFile}`]):fs.readFileSync(file);res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(body)}catch(e){res.writeHead(404).end()}
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 const browser=await webkit.launch();let checks=0;const results=[];
 try{for(const mode of (process.env.ADMIN_BROWSER_MODES||'before,after,limited,limited-accounts,limited-documents,limited-finance,limited-pricing,limited-audit-system,limited-support').split(',')){
 baseline=mode==='before';const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});const page=await context.newPage(),calls=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await context.route('https://**/*',async route=>{
  const req=route.request(),u=new URL(req.url());if(!u.hostname.endsWith('.supabase.co'))return route.abort();
  const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'content-type,apikey,authorization,prefer','Access-Control-Allow-Methods':'GET,HEAD,POST,PATCH,OPTIONS','Access-Control-Expose-Headers':'Content-Range','Content-Range':'0-0/1'};
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});calls.push({method:req.method(),path:u.pathname+u.search});
  let data=[];
  if(u.pathname.endsWith('/users'))data=[{id:owner,auth_user_id:owner,role:'admin',name:'Local QA Admin',status:'active',metadata:{},created_at:'2026-10-01T00:00:00Z'}];
  if(u.pathname.endsWith('/rpc/qg_admin_access_self_user'))data={id:owner,auth_user_id:owner,role:'admin',name:'Local QA Admin',status:'active',metadata:{},created_at:'2026-10-01T00:00:00Z'};
  if(u.pathname.endsWith('/rpc/qg_admin_access_context'))data={user_id:owner,status:'active',permissions:mode==='limited'?['orders.view']:mode==='limited-accounts'?['accounts.view']:mode==='limited-documents'?['documents.view']:mode==='limited-finance'?['credit.view','dispatch.view','reports.view']:mode==='limited-pricing'?['pricing.view']:mode==='limited-support'?['support.view']:mode==='limited-audit-system'?['audit.view','settings.view']:[],role:mode.startsWith('limited')?'limited':'legacy',can_manage:false,owner_configured:false,scoped_enforcement_ready:false,catalog:{accounts:['view']}};
  if(u.pathname.endsWith('/rpc/qg_admin_access_list'))data={items:[{id:owner,name:'Local QA Admin',admin_role:'legacy',status:'active',permissions:[],version:0}],more:false};
  if(u.pathname.endsWith('/rpc/qg_admin_orders_page'))data={items:mode==='limited'?[{id:owner,order_number:'QT-SCOPED',status:'pending',created_at:'2026-12-28T00:00:00Z',shop_name:'ร้านในออร์เดอร์',customer_name:'ลูกค้าในออร์เดอร์'}]:[],more:false,can_delete:false};
  if(u.pathname.endsWith('/rpc/qg_admin_accounts_page'))data={items:[{id:'00000000-0000-4000-8000-000000000777',name:'Rider ในรายชื่อ',role:'rider',status:'pending',rider_status:'pending',updated_at:'2026-12-28T00:00:00Z'}],more:false};
  if(u.pathname.endsWith('/rpc/qg_admin_rider_review_page'))data={items:[{rider_id:'00000000-0000-4000-8000-000000000777',request_id:'00000000-0000-4000-8000-000000000778',rider_name:'Rider เอกสาร fixture',status:'pending'}],more:false,offset:0};
  if(u.pathname.endsWith('/rpc/qg_admin_rider_application_documents'))data={rider_id:'00000000-0000-4000-8000-000000000777',metadata:{}};
  if(u.pathname.endsWith('/system_settings'))data=[{value:{}}];
  if(u.pathname.endsWith('/rpc/queuego_feature_enabled'))data=true;
  if(u.pathname.endsWith('/rpc/qg_admin_live_counts'))data={shops_open:1,riders_online:1,orders:{pending:1}};
  if(u.pathname.endsWith('/rpc/qg_admin_support_page'))data={items:[{id:owner,user_id:owner,category:'other',details:'Support fixture detail',status:'OPEN',created_at:'2026-12-30T00:00:00Z',updated_at:'2026-12-30T00:00:00Z',evidence_available:true}],more:false};
  if(u.pathname.endsWith('/rpc/qg_admin_audit_page'))data={items:[{id:'00000000-0000-4000-8000-000000000777',action:'admin_access_change',entity_type:'users',entity_id:owner,user_id:owner,created_at:'2026-12-29T00:00:00Z',reason:'Fixture permission change',changes:{before:{status:'active'},after:{status:'suspended'},reference:owner}}],more:false,summary_only:true};
  if(u.pathname.endsWith('/rpc/qg_admin_system_state'))data={counts:{shops_open:1,riders_online:1,orders:{pending:1}},health:{channels:[]}};
  if(u.pathname.endsWith('/rpc/qg_admin_pricing_state'))data={ride:{enabled:false,configured:true,base_fare:40,included_km:2,per_km:7,minimum_fare:40,long_distance_threshold_km:10,long_distance_per_km:10,platform_fee_percent:10},express:{enabled:true,configured:true,base_fare:25,included_km:2,per_km:5,minimum_fare:25,long_distance_threshold_km:10,long_distance_per_km:10,platform_fee_percent:10}};
  if(u.pathname.endsWith('/rpc/queuego_admin_public_licenses'))data=[{rider_id:'00000000-0000-4000-8000-000000000777',name:'Public license fixture',approved:false,expires_on:null,submission_status:'pending'}];
  if(u.pathname.endsWith('/rpc/qg_admin_dispatch_state'))data={enabled:true};
  if(u.pathname.endsWith('/rpc/qg_admin_dispatch_overview'))data={as_of:new Date().toISOString(),offers:[],history:[],bundles:[],limit:100};
  if(u.pathname.endsWith('/rpc/qg_admin_notification_health'))data={as_of:new Date().toISOString(),channels:[{channel:'unified',status:'pending',n:2,due:1,oldest:new Date().toISOString()}]};
  await new Promise(r=>setTimeout(r,50));
  return route.fulfill({status:200,headers,contentType:'application/json',body:req.method()==='HEAD'?'':JSON.stringify(data)});
 });
 await context.addInitScript(({owner})=>{localStorage.setItem('qg_admin_session_v1',JSON.stringify({userId:owner,authUserId:owner,role:'admin',accessToken:'qa-token',expiresAt:Math.floor(Date.now()/1000)+3600}));},{owner});
 const start=Date.now();await page.goto(origin+'/admin/#admin',{waitUntil:'domcontentloaded'});
 if(mode==='limited-support'){
  await page.waitForFunction(()=>document.querySelector('.qg-page-title h1')?.textContent==='พื้นที่ทำงานผู้ดูแล');await page.waitForLoadState('networkidle');await page.evaluate(()=>location.hash='#admin-support');
  await page.waitForFunction(()=>document.querySelector('#qg-scoped-support-rows article'));assert.equal(await page.locator('#qg-scoped-support-rows button').count(),0);assert((await page.locator('#qg-scoped-support-rows').innerText()).includes('Support fixture detail'));checks+=2;
  await page.evaluate(()=>qgAdminUGCReports());await page.waitForFunction(()=>document.querySelector('#qg-scoped-support-filter select[name=kind]')?.value==='ugc');checks++;
  assert(!calls.some(x=>/\/(users|orders|shop_profiles|rider_profiles|audit_logs|qg_support_tickets|qg_ugc_reports)\?/.test(x.path)));assert(!calls.some(x=>x.path.includes('/rpc/qg_admin_ugc_reports_page')));assert.deepEqual(errors,[]);checks+=3;
  results.push({mode,shellMs:Date.now()-start,readyMs:Date.now()-start,bootRequests:calls.length,boot:calls});await context.close();continue;
 }
 if(mode==='limited-audit-system'){
  await page.waitForFunction(()=>document.querySelector('.qg-page-title h1')?.textContent==='พื้นที่ทำงานผู้ดูแล');await page.waitForLoadState('networkidle');await page.evaluate(()=>qgAdminSection('qt-sec-audit'));
  await page.waitForFunction(()=>document.querySelector('#qg-scoped-audit-rows article'));assert.equal(await page.locator('#qg-scoped-audit-rows button').count(),0);assert((await page.locator('#qg-scoped-audit-rows').innerText()).includes('suspended'));checks+=2;
  await page.evaluate(()=>location.hash='#admin-system');await page.waitForFunction(()=>document.getElementById('qg-ops-body')?.textContent.includes('ร้านเปิด 1'));checks++;
  assert(!calls.some(x=>/\/(users|orders|shop_profiles|rider_profiles|audit_logs|payments|settlements)\?/.test(x.path)));assert(!calls.some(x=>x.path.includes('/rpc/qg_admin_live_counts')||x.path.includes('/rpc/qg_admin_notification_health')));assert.deepEqual(errors,[]);checks+=3;
  results.push({mode,shellMs:Date.now()-start,readyMs:Date.now()-start,bootRequests:calls.length,boot:calls});await context.close();continue;
 }
 if(mode==='limited-pricing'){
  await page.waitForFunction(()=>document.querySelector('.qg-page-title h1')?.textContent==='พื้นที่ทำงานผู้ดูแล');await page.waitForLoadState('networkidle');await page.evaluate(()=>location.hash='#admin-pricing');
  await page.waitForFunction(()=>document.querySelector('#qg-express-policy input[name=base_fare]')?.value==='25');assert.equal(await page.locator('#qg-express-policy button[type=submit]').isVisible(),false);assert.equal(await page.locator('#qg-passenger-controls input:not(:disabled)').count(),0);assert.equal(await page.locator('#qg-ride-license-panel').isVisible(),false);checks+=3;
  assert(!calls.some(x=>/\/(users|orders|shop_profiles|rider_profiles|audit_logs|payments|settlements)\?/.test(x.path)));assert.deepEqual(errors,[]);checks+=2;
  results.push({mode,shellMs:Date.now()-start,readyMs:Date.now()-start,bootRequests:calls.length,boot:calls});await context.close();continue;
 }
 if(mode==='limited-finance'){
  await page.waitForFunction(()=>document.querySelector('.qg-page-title h1')?.textContent==='พื้นที่ทำงานผู้ดูแล');await page.waitForLoadState('networkidle');
  await page.evaluate(()=>location.hash='#admin-credit');await page.waitForFunction(()=>document.getElementById('qg-credit-admin')?.textContent.includes('ยังไม่มีบัญชีเครดิต'));assert.equal(await page.locator('#qg-credit-admin form').count(),0);checks++;
  await page.evaluate(()=>location.hash='#admin-dispatch');await page.waitForFunction(()=>document.querySelector('#qg-dispatch-overview select'));assert.equal(await page.locator('#qg-dispatch-orders article').count(),0);assert.equal(await page.locator('#qg-dispatch-state form').count(),0);assert((await page.locator('#qg-dispatch-state').innerText()).includes('สถานะ Backend: เปิด'));checks+=3;
  await page.evaluate(()=>location.hash='#admin-cash');await page.waitForFunction(()=>document.getElementById('qg-admin-cash-results')?.textContent.includes('ออเดอร์ 0'));checks++;
  assert(!calls.some(x=>/\/(users|orders|shop_profiles|rider_profiles|audit_logs|payments|settlements)\?/.test(x.path)));assert.deepEqual(errors,[]);checks+=2;
  results.push({mode,shellMs:Date.now()-start,readyMs:Date.now()-start,bootRequests:calls.length,boot:calls});await context.close();continue;
 }
 if(mode==='limited-documents'){
  await page.waitForFunction(()=>document.querySelector('.qg-page-title h1')?.textContent==='พื้นที่ทำงานผู้ดูแล');await page.waitForLoadState('networkidle');await page.evaluate(()=>location.hash='#admin-rider-review');
  await page.waitForFunction(()=>document.getElementById('qg-review-list')?.textContent.includes('Rider เอกสาร fixture'));await page.waitForLoadState('networkidle');
  const buttons=await page.locator('#qg-review-list button').allTextContents();assert(!buttons.includes('อนุมัติ'));assert(!buttons.includes('ส่งกลับแก้ไข'));assert(!buttons.includes('ขอตรวจใหม่'));checks+=3;
  await page.getByRole('button',{name:'ดูเอกสารสมัคร',exact:true}).click();await page.waitForFunction(()=>document.querySelector('dialog.qg-admin-detail')?.textContent.includes('เอกสารสมัครไรเดอร์'));checks++;
  await page.getByRole('button',{name:'ปิดเอกสาร',exact:true}).click();await page.getByRole('button',{name:'คิวใบขับขี่สาธารณะ',exact:true}).click();await page.waitForFunction(()=>document.querySelector('form.qg-public-license'));assert.equal(await page.locator('form.qg-public-license button[type=submit]').isVisible(),false);checks++;
  assert(!calls.some(x=>/\/(users|orders|shop_profiles|rider_profiles|audit_logs|payments|settlements)\?/.test(x.path)));assert.deepEqual(errors,[]);checks+=2;
  results.push({mode,shellMs:Date.now()-start,readyMs:Date.now()-start,bootRequests:calls.length,boot:calls});await context.close();continue;
 }
 if(mode==='limited-accounts'){
  await page.waitForFunction(()=>document.querySelector('.qg-page-title h1')?.textContent==='พื้นที่ทำงานผู้ดูแล');await page.waitForLoadState('networkidle');
  await page.evaluate(()=>qgAdminSection('qt-sec-delivery'));await page.waitForFunction(()=>document.getElementById('qg-scoped-accounts-rows')?.textContent.includes('Rider ในรายชื่อ'));await page.waitForLoadState('networkidle');
  assert.equal(await page.locator('#qg-scoped-accounts-rows button').count(),0);assert.equal(await page.locator('#qg-scoped-accounts-role').inputValue(),'rider');checks+=2;
  assert(!calls.some(x=>/\/(users|orders|shop_profiles|rider_profiles|audit_logs|payments|settlements)\?/.test(x.path)),'scoped directory must use RPCs only');checks++;
  assert.deepEqual(errors,[]);checks++;results.push({mode,shellMs:Date.now()-start,readyMs:Date.now()-start,bootRequests:calls.length,boot:calls});await context.close();continue;
 }
 if(mode==='limited'){
  await page.waitForFunction(()=>document.querySelector('.qg-page-title h1')?.textContent==='พื้นที่ทำงานผู้ดูแล');await page.waitForLoadState('networkidle');
  assert.equal(await page.locator('.qg-admin-sidebar a[data-page=admin-access]').count(),0);assert.equal(await page.locator('.qt-bottomnav a[data-page=admin-governance]').count(),0);checks+=2;
  await page.evaluate(()=>location.hash='#admin-orders');await page.waitForFunction(()=>document.querySelector('#qg-v22-order-list article'));await page.waitForLoadState('networkidle');
  assert.equal(await page.locator('[data-op=delete]').count(),0);assert.equal(await page.locator('[data-op=trace]').count(),1);checks+=2;
  await page.evaluate(()=>location.hash='#admin-access');await page.waitForFunction(()=>document.getElementById('app')?.textContent.includes('ยังเปิดหน้านี้ไม่ได้'));checks++;
  assert(!calls.some(x=>/\/(orders|shop_profiles|rider_profiles|audit_logs|payments|settlements)\?/.test(x.path)),'limited page must not issue legacy raw reads: '+JSON.stringify(calls));checks++;
  assert.deepEqual(errors,[]);checks++;results.push({mode,shellMs:Date.now()-start,readyMs:Date.now()-start,bootRequests:calls.length,boot:calls});await context.close();continue;
 }
 await page.locator('.qg-dashboard').waitFor();const shellMs=Date.now()-start;
 if(mode==='after')await page.waitForFunction(()=>window.QG_ADMIN_SUMMARY?.orders===1);
 else await page.waitForFunction(()=>typeof QT_DB_FULL_TRIED!=='undefined'&&QT_DB_FULL_TRIED);
 await page.waitForLoadState('networkidle');const readyMs=Date.now()-start,boot=calls.slice();console.log(JSON.stringify({mode,bootRequests:boot.length,boot}));
 if(mode==='after'){
  assert(boot.filter(x=>x.method==='GET').every(x=>!/(order_items|order_chat_messages|products|settlements|rider_profiles)/.test(x.path)));checks++;
  assert.equal(boot.filter(x=>x.method==='HEAD'&&x.path.includes('/orders?')).length,1);checks++;
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);checks++;
  await page.evaluate(()=>qgAdminSection('qt-sec-users'));await page.waitForFunction(()=>location.hash==='#admin-governance'&&window.QG_ADMIN_DIRECTORY_PAGE);await page.waitForLoadState('networkidle');
  const reads=calls.length;await page.evaluate(()=>{qtAdminTab('qt-sec-security');qtAdminTab('qt-sec-users')});await page.waitForLoadState('networkidle');assert.equal(calls.length,reads,'cached directory tab must not re-fetch: '+JSON.stringify(calls.slice(reads)));checks++;
  await page.evaluate(()=>qtAdminTab('qt-sec-audit'));await page.waitForFunction(()=>document.querySelector('#qt-sec-audit')?.classList.contains('active'));await page.waitForLoadState('networkidle');assert(calls.some(x=>x.path.includes('/audit_logs?')&&x.path.includes('order=created_at.desc,id.desc')&&x.path.includes('limit=101')&&!x.path.includes('offset=')));checks++;
  for(const routeName of ['admin-access','admin-orders','admin-cash','admin-support','admin-gp-rates','admin-market','admin-grocery','notifications','admin-credit','admin-ride','admin-express','admin-dispatch','admin-laundry','admin-system','admin-rider-review','admin-content','admin-pricing','admin-catalog','admin-market-master']){
   await page.evaluate(name=>{location.hash='#'+name},routeName);await page.waitForFunction(name=>location.hash==='#'+name,routeName);await page.waitForLoadState('networkidle');
   assert((await page.locator('#app').innerText()).trim().length>0,'visible page: '+routeName);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'mobile overflow: '+routeName);checks+=2;
  }
  // Exercise the real GP renderer and shipped stylesheet, including empty iOS date controls.
  await page.evaluate(()=>{const read=dbGet;window.__gpQaRead=read;window.dbGet=(key,fallback)=>key==='qt_users'?[...read(key,[]),{id:'qa-shop',type:'shop',shopName:'ร้านทดสอบชื่อยาวสำหรับหน้าจอมือถือ'}]:read(key,fallback);window.QT_GP_DEFAULT_RATE=10;location.hash='#admin-gp-rates'});
  await page.waitForFunction(()=>document.querySelector('#gp-until-qa-shop'));
  for(const width of [320,390,430]){
   await page.setViewportSize({width,height:844});
   const sizes=await page.evaluate(()=>{const card=document.querySelector('#gp-until-qa-shop').closest('.qg-gp-rate-card'),date=card.querySelector('input[type=date]'),number=card.querySelector('input[type=number]');return {background:getComputedStyle(card).backgroundColor,padding:parseFloat(getComputedStyle(card).paddingLeft),date:date.getBoundingClientRect().height,number:number.getBoundingClientRect().height,overflow:document.documentElement.scrollWidth>innerWidth+1}});
   assert.equal(sizes.background,'rgb(255, 255, 255)');assert(sizes.padding>=14);assert.equal(sizes.date,44);assert.equal(sizes.number,44);assert.equal(sizes.overflow,false);checks+=5;
  }
  await page.screenshot({path:'/tmp/queuego-admin-gp-mobile.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>{window.dbGet=window.__gpQaRead;delete window.__gpQaRead});
  await page.evaluate(()=>qgAdminSection('qt-sec-overview'));await page.waitForFunction(()=>location.hash==='#admin-governance');
  for(const sectionName of ['qt-sec-overview','qt-sec-orders','qt-sec-shops','qt-sec-users','qt-sec-delivery','qt-sec-approval','qt-sec-promote','qt-sec-finance','qt-sec-security','qt-sec-notify','qt-sec-audit','qt-sec-settings','qt-sec-permissions']){
   await page.evaluate(name=>qtAdminTab(name),sectionName);await page.waitForFunction(name=>document.querySelector('.qt-admin-panel.active')?.id===name,sectionName);await page.waitForLoadState('networkidle');
   assert.equal(await page.locator('.qt-admin-panel.active').count(),1);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'section overflow: '+sectionName);checks+=2;
  }

  for(const width of [320,390,768,1440]){
   await page.setViewportSize({width,height:900});
   for(const name of ['admin','admin-orders','admin-credit','admin-laundry','admin-express','admin-catalog','admin-system']){
    await page.evaluate(name=>{location.hash='#'+name},name);
    const expectedTitleSize=width<=700?'22px':'24px';
    await page.waitForFunction(async ({name,expected})=>{
     if(location.hash!=='#'+name)return false;
     const h=document.querySelector('.qg-page-title h1');
     if(!h||!h.isConnected||!h.textContent.trim())return false;
     const first=getComputedStyle(h).fontSize;
     await new Promise(requestAnimationFrame);
     return h.isConnected&&h===document.querySelector('.qg-page-title h1')
       &&first===expected&&getComputedStyle(h).fontSize===expected;
    },{name,expected:expectedTitleSize},{timeout:5000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'workspace overflow: '+name+' / '+width);checks++;
    assert.equal(await page.locator('.qg-page-title h1').evaluate(el=>window.getComputedStyle(el).fontSize),expectedTitleSize,'stable title size: '+name+' / '+width);checks++;
   }
   const nav=width>=1024?page.locator('.qg-admin-sidebar nav'):page.locator('#qg-admin-menu nav');
   assert.equal(await nav.locator('.qg-nav-group').count(),3);checks++;
   if(width===320){await page.evaluate(()=>document.getElementById('qg-admin-menu').showModal());await page.screenshot({path:'/tmp/queuego-admin-menu-mobile.png'});await page.evaluate(()=>document.getElementById('qg-admin-menu').close())}
   if(width===1440)await page.screenshot({path:'/tmp/queuego-admin-workspace-desktop.png',fullPage:true});
  }
 }
 assert.deepEqual(errors,[]);checks++;results.push({mode,shellMs,readyMs,bootRequests:boot.length,boot});await context.close();
 }
 if(results.some(x=>x.mode==='before')&&results.some(x=>x.mode==='after')){assert(results.find(x=>x.mode==='after').bootRequests<results.find(x=>x.mode==='before').bootRequests);checks++;}
 fs.writeFileSync(process.env.ADMIN_METRICS_PATH||'/tmp/queuego-admin-metrics.json',JSON.stringify({checks,results,scope:'50ms/request localhost fixture; not Production latency or physical iPhone'},null,2));
 console.log(JSON.stringify({checks,results:results.map(({boot,...x})=>x),scope:'whole-document mobile WebKit; isolated transport, not live authorization'}));
 }finally{await browser.close();await new Promise(r=>server.close(r))}
})().catch(e=>{console.error(e);process.exit(1)});
