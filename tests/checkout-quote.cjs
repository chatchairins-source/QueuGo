const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),{JSDOM}=require('jsdom');
const SHOP='20000000-0000-4000-8000-000000000001';
const PRODUCT='30000000-0000-4000-8000-000000000001';
const CUSTOMER='10000000-0000-4000-8000-000000000001';
const quote=(fee=0,subsidy=30,applied=true,extra={})=>({
  quote_kind:'queuego_delivery_checkout_quote_v1',
  quote_mode:'checkout_authoritative',
  checkout_integrated:true,
  shop_id:SHOP,
  subtotal:125,
  base_delivery_fee:30,
  customer_delivery_fee:fee,
  delivery_fee:fee,
  store_subsidy_amount:subsidy,
  rider_delivery_payout:30,
  total_amount:125+fee,
  free_delivery_enabled:true,
  free_delivery_eligible:applied,
  free_delivery_applied:applied,
  free_delivery_reason:applied?null:'policy_disabled',
  minimum_order_amount:100,
  max_subsidy_amount:50,
  ...extra
});
function boot(options={}){
  const d=new JSDOM(fs.readFileSync(path.resolve(__dirname,'../index.html'),'utf8'),{url:'https://queuego.test/#login',runScripts:'outside-only'});
  const w=d.window,ctx=d.getInternalVMContext();
  w.fetch=async()=>({ok:true,json:async()=>[]});
  w.AbortSignal=AbortSignal;
  w.setTimeout=()=>0;
  w.crypto.randomUUID=()=>crypto.randomUUID();
  for(const script of w.document.querySelectorAll('script')){
    let code=script.textContent;
    if(script.src){
      const url=new URL(script.src);
      if(url.hostname!=='queuego.test')continue;
      code=fs.readFileSync(path.resolve(__dirname,'..',url.pathname.slice(1)),'utf8');
    }
    if(code.trim())vm.runInContext(code,ctx);
  }
  const run=s=>vm.runInContext(s,ctx);
  w.menuFixture=options.menu||[{id:PRODUCT,name:'Food',price:125,available:true,delivery_available:true}];
  w.quoteDefault=options.quoteDefault||quote();
  w.quoteResponses=[...(options.quotes||[])];
  w.quoteError=options.quoteError===true;
  w.dbCalls=[];
  w.quoteCalls=[];
  w.placeCalls=[];
  run("routeVersion=100;token=async()=>'fixture';S.set({userId:'"+CUSTOMER+"',authUserId:'auth-customer',accessToken:'fixture'});currentPos={lat:13,lng:100,address:'Address'};cart={shopId:'"+SHOP+"',items:[{id:'"+PRODUCT+"',name:'Food',price:100,qty:1}],note:'No spicy'};initLocationPicker=(id,lat,lng,change)=>{window.locationChange=change;if(lat)void change(lat,lng);return {map:{resize(){},invalidateSize(){}},destroy(){}}};qtReverseGeocodeCustomer=async()=>'Automatic road';go=()=>{};toast=()=>{};");
  run(`db=async(path,opts={})=>{
    window.dbCalls.push({path,opts});
    if(path.startsWith('shop_profiles?'))return [{id:'${SHOP}',shop_name:'Shop',latitude:13,longitude:100}];
    if(path.startsWith('products?'))return window.menuFixture;
    if(path==='rpc/queuego_quote_cash_order'){
      window.quoteCalls.push({path,opts});
      if(window.quoteError)throw Error('quote service unavailable');
      const next=window.quoteResponses.length?window.quoteResponses.shift():window.quoteDefault;
      if(next instanceof Error)throw next;
      return next;
    }
    if(path==='rpc/queuego_place_cash_order'){
      window.placeCalls.push(opts.body);
      return {id:opts.body.p_order_id,order_number:'QT-TEST-0001'};
    }
    if(path.startsWith('orders?'))return [];
    throw Error('unexpected checkout test path: '+path);
  }`);
  return {d,w,run,close:()=>d.window.close()};
}
(async()=>{
  let checks=0;
  const eq=(a,b,m)=>{assert.deepStrictEqual(a,b,m);checks++};
  const ok=(v,m)=>{assert.ok(v,m);checks++};

  // Web displays the authoritative server quote, not the local distance estimate.
  const h=boot({quoteDefault:quote(0,30,true)});
  await h.run('V.checkout()');
  let displayed=h.run('window.__checkoutQuote()');
  ok(displayed,'authoritative quote is available after initial checkout load');
  eq(displayed.deliveryFee,0,'eligible store-funded delivery charges the Customer zero');
  eq(displayed.storeSubsidyAmount,30,'store subsidy is shown from the server quote');
  eq(h.w.document.getElementById('checkout-delivery-fee').textContent,h.run('baht(0)'),'server customer fee is rendered');
  eq(h.w.document.getElementById('checkout-total').textContent,h.run('baht(125)'),'server total is rendered');
  ok(h.w.document.getElementById('checkout-delivery-policy').textContent.includes('ร้านออกค่าส่ง'),'store-funded subsidy is visible');
  eq(h.w.document.getElementById('place-order-btn').disabled,false,'submit enables only after a valid quote and address');
  eq(h.w.quoteCalls.length,1,'initial location performs one deduplicated quote request');
  eq(h.w.quoteCalls[0].opts.body.p_shop_id,SHOP,'quote is scoped to active shop');
  eq(h.w.quoteCalls[0].opts.body.p_items[0].product_id,PRODUCT,'quote sends canonical product ID');
  eq(h.w.quoteCalls[0].opts.body.p_items[0].qty,1,'quote sends quantity');
  eq(h.w.quoteCalls[0].opts.body.p_delivery_lat,13,'quote sends selected latitude');
  eq(h.w.quoteCalls[0].opts.body.p_delivery_lng,100,'quote sends selected longitude');

  // Place order refreshes the quote immediately before journaling and uses only the fresh server values.
  await h.run('placeOrder()');
  eq(h.w.placeCalls.length,1,'existing cash-order RPC remains the only order creation path');
  eq(h.w.placeCalls[0].p_expected_subtotal,125,'server subtotal is passed to the existing checkout RPC');
  eq(h.w.placeCalls[0].p_expected_delivery_fee,0,'server customer fee is passed to the existing checkout RPC');
  eq(h.w.placeCalls[0].p_delivery_lat,13,'order uses the quoted location');
  eq(h.w.placeCalls[0].p_delivery_lng,100,'order uses the quoted location');
  eq(h.w.quoteCalls.length,2,'fresh quote is fetched again before journaling');
  eq(h.run('readPendingCheckout()'),null,'confirmed order clears the idempotent pending request');
  h.close();

  // A changed quote is displayed and submission is stopped; the user must confirm the new amount.
  const changed=boot({quotes:[quote(0,30,true),quote(30,0,false),quote(30,0,false)]});
  await changed.run('V.checkout()');
  await changed.run('placeOrder()');
  eq(changed.w.placeCalls.length,0,'changed quote is not silently charged');
  eq(changed.run('readPendingCheckout()'),null,'changed quote is not journaled as an order');
  eq(changed.w.document.getElementById('checkout-delivery-fee').textContent,changed.run('baht(30)'),'new fee is refreshed in the UI');
  ok(changed.w.document.body.textContent.includes('เปลี่ยนแปลง'),'user is told to review the changed quote');
  await changed.run('placeOrder()');
  eq(changed.w.placeCalls.length,1,'second confirmation uses the updated quote');
  eq(changed.w.placeCalls[0].p_expected_delivery_fee,30,'updated fee reaches the existing order RPC');
  changed.close();

  // Location changes invalidate the old quote; manual address text is preserved.
  const moved=boot();
  await moved.run('V.checkout()');
  moved.w.document.getElementById('delivery-address').value='Manual house detail';
  await moved.w.locationChange(14,100);
  await moved.run('window.__refreshCheckoutQuote()');
  eq(moved.w.document.getElementById('delivery-address').value,'Manual house detail','manual address survives pin movement');
  const movedQuote=moved.run('window.__checkoutQuote()');
  eq(movedQuote.location.lat,14,'quote follows the new latitude');
  eq(moved.w.quoteCalls[moved.w.quoteCalls.length-1].opts.body.p_delivery_lat,14,'server receives the new latitude');
  moved.close();

  // A failed or preview-only quote fails closed and never falls back to local pricing.
  const failed=boot({quoteError:true});
  await failed.run('V.checkout()');
  eq(failed.run('window.__checkoutQuote()'),null,'quote failure produces no usable quote');
  eq(failed.w.document.getElementById('place-order-btn').disabled,true,'submit stays disabled without server quote');
  await failed.run('placeOrder()');
  eq(failed.w.placeCalls.length,0,'no order is created when quote service fails');
  failed.close();

  const previewOnly=boot({quotes:[quote(0,30,true,{quote_mode:'preview_only',checkout_integrated:false})]});
  await previewOnly.run('V.checkout()');
  eq(previewOnly.run('window.__checkoutQuote()'),null,'preview-only response is rejected');
  eq(previewOnly.w.document.getElementById('place-order-btn').disabled,true,'preview-only response cannot enable checkout');
  previewOnly.close();

  // Existing pending requests replay unchanged without requiring a new quote.
  const replay=boot();
  const body={p_order_id:'40000000-0000-4000-8000-000000000001',p_shop_id:SHOP,p_items:[{product_id:PRODUCT,qty:1}],p_delivery_lat:13,p_delivery_lng:100,p_delivery_address:'Saved address',p_expected_subtotal:125,p_expected_delivery_fee:30,p_note:'Saved note'};
  const key=replay.run('pendingCheckoutKey()');
  replay.w.localStorage.setItem(key,JSON.stringify({cart:JSON.stringify({shopId:SHOP,items:[{id:PRODUCT,qty:1}]}),body}));
  await replay.run('V.checkout()');
  eq(replay.w.quoteCalls.length,0,'pending replay does not obtain a new quote');
  await replay.run('placeOrder()');
  eq(replay.w.quoteCalls.length,0,'pending replay preserves the original quote and does not reprice');
  eq(replay.w.placeCalls[0].p_order_id,body.p_order_id,'pending replay reuses the original request ID');
  eq(replay.w.placeCalls[0].p_expected_delivery_fee,30,'pending replay reuses the original expected fee');
  replay.close();

  // Unavailable products cannot be quoted or submitted.
  const unavailable=boot({menu:[{id:PRODUCT,name:'Food',price:125,available:true,delivery_available:false}]});
  await unavailable.run('V.checkout()');
  eq(unavailable.w.quoteCalls.length,0,'unavailable product prevents quote request');
  eq(unavailable.w.document.getElementById('place-order-btn').disabled,true,'unavailable product prevents checkout');
  eq(unavailable.run('window.__checkoutQuote()'),null,'unavailable product has no quote');
  unavailable.close();

  // Decimal subtotal behavior remains unchanged.
  for(const [price,qty,total] of [[20.1,3,60.3],[1.005,1,1.01],[19.999,3,60],[1e-7,99,0],[100,2,200]]){
    const d=boot();
    d.run('cart={shopId:"'+SHOP+'",items:[{id:"'+PRODUCT+'",price:'+price+',qty:'+qty+'}]};');
    eq(d.run('cartTotal()'),total,'cart subtotal rounding remains stable');
    d.close();
  }
  console.log(JSON.stringify({checks,failures:0,scope:'isolated Customer Web quote, freshness, subsidy display, idempotent replay and fail-closed checkout; no real order or payment'}));
})().catch(e=>{console.error(e);process.exit(1)});
