const fs=require('fs'),assert=require('assert/strict'),{JSDOM}=require('jsdom');
(async()=>{
 const html=fs.readFileSync('admin/index.html','utf8'),start=html.indexOf('async function qgLoadAdminCash('),end=html.indexOf('</script>',start);
 const dom=new JSDOM('<div id="qg-admin-cash-results"></div>',{url:'https://isolated.invalid/admin/#admin-cash',runScripts:'outside-only'}),w=dom.window;
 let actor={id:'admin',type:'admin',status:'approved'},calls=[],deferred=[];
 w.currentUser=()=>actor;w.qgAdminToday=()=> '2026-12-28';w.qtGetAccessToken=async()=> 'fixture';w.escapeHtml=String;w.QueueGoOrderNumber={format:String};
 w.qtSupabaseTable=async(path,options)=>{calls.push({path,options});return []};w.eval(html.slice(start,end));
 await w.qgLoadAdminCash(undefined);assert.equal(calls[0].options.body.p_from,'2026-12-28');assert.equal(calls[0].options.body.p_to,'2026-12-28');assert(w.document.body.textContent.includes('ออเดอร์ 0'));
 w.qgAdminCashDay='2026-12-23';await w.qgLoadAdminCash(undefined);assert.equal(calls[1].options.body.p_from,'2026-12-23');
 await w.qgLoadAdminCash('2026-12-22');assert.equal(calls[2].options.body.p_to,'2026-12-22');
 w.qtSupabaseTable=async()=>[
  {order_number:'completed',order_status:'completed',subtotal:100,rider_advance:100,merchant_receipt:100,total_amount:130,gp_amount:10,customer_payment_status:'paid'},
  {order_number:'timeout',order_status:'no_rider_available',subtotal:200,gp_amount:20},
  {order_number:'cancelled',order_status:'cancelled',subtotal:300,gp_amount:30}
 ];
 await w.qgLoadAdminCash();
 const report=w.document.body.textContent;
 assert(report.includes('GP ของออเดอร์: ฿10.00'));
 assert(report.includes('ยอดรวมออเดอร์ส่งสำเร็จ: ฿130.00'));
 assert(report.includes('ตรวจสอบเพิ่มเติม 0'));
 assert(!report.includes('GP ฿20.00'));assert(!report.includes('GP ฿30.00'));
 assert(html.includes('รายงานเงินสด Delivery เท่านั้น • ไม่รวม POS, Express และ Ride'));
 w.qtSupabaseTable=()=>new Promise(resolve=>deferred.push(resolve));
 const tick=()=>new Promise(r=>setImmediate(r));const stale=w.qgLoadAdminCash('2026-12-21');await tick();const fresh=w.qgLoadAdminCash('2026-12-22');await tick();deferred[1]([]);await fresh;
 const el=w.document.getElementById('qg-admin-cash-results');el.textContent='latest report';deferred[0]([]);await stale;assert.equal(el.textContent,'latest report');
 const switched=w.qgLoadAdminCash();await tick();actor={...actor,id:'other-admin'};el.textContent='another account';deferred[2]([]);await switched;assert.equal(el.textContent,'another account');
 actor={...actor,type:'customer'};await w.qgLoadAdminCash();assert.equal(deferred.length,3);
 dom.window.close();console.log('Admin cash: default/selected/explicit dates, empty data, late response and changed actor checks passed');
})().catch(e=>{console.error(e);process.exit(1)});
