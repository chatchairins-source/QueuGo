const fs=require('fs'),assert=require('assert/strict'),{JSDOM}=require('jsdom');
const {build}=require('../merchant/delivery-ticket.js');
const id='00000000-0000-4000-8000-000000000001',shop='00000000-0000-4000-8000-000000000002';
const order={id,shop_id:shop,order_number:'QT-20261228-0001',order_type:'shopping',fulfillment_vertical:'food',subtotal:280,total_amount:310,customer_id:'customer',created_at:'2026-12-28T03:00:00Z',merchant_ready_estimate_at:'2026-12-28T03:43:00Z',note:'__QT_ORDER_STATUS__=preparing\nไม่รับช้อนส้อม'};
const items=[{quantity:1,item_name:'ตำแตง',description:'ไม่ใส่ปลาร้า <script>alert(1)</script>',total_price:100},{quantity:1,item_name:'ลู่เพี้ย',total_price:180}];
(async()=>{
 for(const width of [58,80]){
  const slip=build(order,items,{width,shopName:'ร้านอาหาร',customerName:'ลูกค้า',printedAt:'2026-12-28T03:30:00Z'}),dom=new JSDOM(slip.html);
  assert(dom.window.document.querySelector('h1').textContent.includes('0001'));assert.equal(dom.window.document.querySelectorAll('.item').length,2);assert(slip.html.includes('size:'+width+'mm'));assert(slip.text.includes('280.00'));assert(!slip.text.includes('310.00'));assert(!slip.text.includes('__QT_'));assert.equal(dom.window.document.querySelectorAll('script').length,0);assert(dom.window.document.querySelector('.note').textContent.includes('<script>'));assert(slip.html.includes('Asia/Bangkok')===false);assert(slip.text.includes('10:43'));assert(slip.text.includes('ไม่รับช้อนส้อม'));dom.window.close();
 }
 assert(build({...order,status:'cancelled'},items).text.includes('ห้ามเตรียมสินค้า'));
 for(const type of ['DINE_IN','TAKEAWAY','service'])assert.throws(()=>build({...order,order_type:type},items));
 assert.throws(()=>build({...order,subtotal:NaN},items));assert.throws(()=>build(order,[]));assert.throws(()=>build(order,[{...items[0],total_price:null}]));
 const dom=new JSDOM('<main></main>',{url:'https://isolated.invalid/merchant/',runScripts:'outside-only'}),w=dom.window;
 let reads=[],opened=[],defer=null;
 w.toast=()=>{};w.qtGetAccessToken=async()=> 'fixture';w.shopUser=()=>({id:'user'});w.shopOrders=()=>[{id,customerId:'customer',customerName:'ลูกค้าจริง'}];
 w.qtSupabaseTable=async path=>{reads.push(path);if(defer)await new Promise(resolve=>defer=resolve);return path.startsWith('orders?')?[order]:items};
 w.open=()=>{const popup={closed:false,html:'',document:{open(){popup.html=''},write(s){popup.html+=s},close(){}},close(){popup.closed=true}};opened.push(popup);return popup};
 w.eval(fs.readFileSync('merchant/delivery-ticket.js','utf8'));w.eval(fs.readFileSync('merchant/printer-v1.js','utf8'));w.qgPrinterMount(shop,'ร้านจริง');
 await w.qgPrinterDelivery(id);assert.equal(opened.length,1);assert(opened[0].html.includes('ลูกค้าจริง'));assert(opened[0].html.includes('font-size:44px'));assert(reads.some(path=>path.includes('&shop_id=eq.'+shop)));assert(reads.every(path=>!path.includes('rpc/')));
 w.localStorage.setItem('qg_printer_settings_v1',JSON.stringify({width:'58',mode:'browser'}));await w.qgPrinterDelivery(id);assert(opened[1].html.includes('size:58mm'));
 w.qtSupabaseTable=async()=>{throw Error('permission denied')};await assert.rejects(w.qgPrinterDelivery(id),/permission denied/);assert(opened.at(-1).closed);
 let release;w.qtSupabaseTable=path=>new Promise(resolve=>{if(path.startsWith('orders?'))release=()=>resolve([order]);else resolve(items)});
 const pending=w.qgPrinterDelivery(id);await new Promise(r=>setImmediate(r));w.qgPrinterDisconnect();release();await pending;assert(opened.at(-1).closed);
 dom.window.close();console.log('PASS Delivery slips: 58/80 mm, Thai notes, escaping, saved subtotal, cancellation, scoped reads, popup errors and shop-switch fencing');
})().catch(e=>{console.error(e);process.exit(1)});
