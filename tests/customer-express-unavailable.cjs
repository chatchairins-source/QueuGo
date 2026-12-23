const assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
(async()=>{
 const dom=new JSDOM('<main></main>',{url:'https://example.test/#express',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 let fail=true,scheduled=0,requests=0,mapCount=0;
 Object.assign(w,{S:{get:()=>({userId:'customer'})},V:{order:async()=>{}},routeVersion:1,currentPos:null,
 layout:html=>{w.document.querySelector('main').innerHTML=html},ico:()=>'',esc:s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),baht:String,
 QueueGoOrderNumber:{format:o=>o.id},go:()=>{},$:id=>w.document.getElementById(id),
 setTimeout:()=>{scheduled++;return 1},clearTimeout:()=>{},qgQueueGoPickerStyle:()=>({}),
 db:async path=>{if(path==='rpc/queuego_express_config')return {enabled:true,configured:true};if(path==='rpc/queuego_express_state'){if(fail)throw Error('Could not find the function public.queuego_express_state(p_order_id) in the schema cache');return {express_orders:[]}}requests++;throw Error('unexpected mutation')},
 maplibregl:{Map:class{constructor(){mapCount++;this.touchZoomRotate={disableRotation(){}}}addControl(){}on(){}remove(){}},NavigationControl:class{},Marker:class{setLngLat(){return this}addTo(){return this}}}
 });
 w.eval(fs.readFileSync('customer-express.js','utf8'));await w.V.express();
 assert(w.document.querySelector('#express-route-map'),'map remains available during backend failure');
 assert.equal(mapCount,1);assert.equal(scheduled,0,'missing RPC must not be hammered every five seconds');
 assert(w.document.querySelector('[role="alert"]').textContent.includes('ระบบส่งด่วนยังเชื่อมต่อไม่ครบ'));
 assert(!w.document.body.textContent.includes('schema cache'),'raw backend details must not reach customer');
 assert(w.document.querySelector('[data-action="quote"]').disabled);assert.equal(requests,0);
 assert.equal(w.document.querySelectorAll('.express-grid label').length,8);
 for(const label of w.document.querySelectorAll('label[for]'))assert(w.document.getElementById(label.htmlFor));
 fail=false;await w.V.express();assert(!w.document.querySelector('[role="alert"]'));assert.equal(scheduled,1);
 assert(w.document.querySelector('[data-action="quote"]').disabled,'route still required after recovery');
 console.log('Express unavailable/recovery: friendly errors, visible map, disabled checkout, no repeated failing poll, labels PASS');
 dom.window.close();
})().catch(e=>{console.error(e);process.exit(1)});
