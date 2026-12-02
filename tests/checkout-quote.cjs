const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert'),{JSDOM}=require('jsdom');
(async()=>{
  let checks=0;
  const eq=(actual,expected)=>{assert.deepEqual(actual,expected);checks++};
  const ok=(value,message)=>{assert.ok(value,message);checks++};
  const d=new JSDOM(fs.readFileSync(path.resolve(__dirname,'../index.html'),'utf8'),{
    url:'https://queuego.test/#login',runScripts:'outside-only'
  });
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
  const run=source=>vm.runInContext(source,ctx);
  await Promise.resolve();
  run(`
    routeVersion=100;
    token=async()=>'fixture';
    S.set({userId:'customer',authUserId:'auth',accessToken:'fixture'});
    currentPos={lat:13,lng:100,address:'Address'};
    cart={shopId:'20000000-0000-4000-8000-000000000001',items:[{id:'product',name:'Food',price:100,qty:1}],note:'No spicy'};
    window.mapCalls=0;
    window.locationChange=null;
    initLocationPicker=(id,lat,lng,change)=>{
      mapCalls++;
      window.locationChange=change;
      return {map:{invalidateSize(){},resize(){}},destroy(){}};
    };
    qtReverseGeocodeCustomer=async()=>'Automatic road';
    window.menuFixture=[{id:'product',name:'Food',price:125,delivery_price:125,available:true,delivery_available:true}];
    window.calls=[];
    window.orderMode='success';
    window.currentQuote={
      quote_kind:'queuego_delivery_checkout_quote_v1',
      quote_mode:'checkout_authoritative',
      checkout_integrated:true,
      shop_id:'20000000-0000-4000-8000-000000000001',
      subtotal:125,
      base_delivery_fee:30,
      customer_delivery_fee:0,
      store_subsidy_amount:30,
      rider_delivery_payout:30,
      total_amount:125,
      free_delivery_enabled:true,
      free_delivery_eligible:true,
      free_delivery_applied:true,
      free_delivery_reason:null,
      minimum_order_amount:100,
      max_subsidy_amount:null
    };
    db=async(path,opts={})=>{
      calls.push({path,opts});
      if(path.startsWith('shop_profiles?'))return [{id:'20000000-0000-4000-8000-000000000001',shop_name:'Shop',latitude:13,longitude:100}];
      if(path.startsWith('products?'))return menuFixture;
      if(path.startsWith('orders?'))return [];
      if(path==='rpc/queuego_quote_cash_order'){if(window.quoteGate)await window.quoteGate;return {...currentQuote};}
      if(path==='rpc/queuego_place_cash_order'){
        if(orderMode==='lost'){orderMode='success';throw Error('lost after commit')}
        return {id:opts.body.p_order_id,order_number:'QT-20261202-0001',status:'searching_rider'};
      }
      throw Error('unexpected request '+path);
    };
  `);
  await run('V.checkout()');
  eq(w.document.getElementById('delivery-address').value,'Address');
  eq(run('currentPos.address'),'Address');
  eq(run('cart.items[0].price'),125);
  eq(run('cartTotal()'),125);
  eq(run('window.__checkoutQuote().quote.customerDeliveryFee'),0);
  eq(run('window.__checkoutQuote().quote.storeSubsidyAmount'),30);
  eq(run('window.__checkoutQuote().quote.freeDeliveryApplied'),true);
  let badTotalRejected=false;
  try{run(`checkoutDeliveryQuoteFromResponse({...window.currentQuote,total_amount:126},'20000000-0000-4000-8000-000000000001',125)`)}catch(_){badTotalRejected=true}
  ok(badTotalRejected,'Customer Web must reject a server quote whose total_amount does not equal subtotal plus customer delivery fee');
  let partialSubsidyRejected=false;
  try{run(`checkoutDeliveryQuoteFromResponse({...window.currentQuote,customer_delivery_fee:29,store_subsidy_amount:1,free_delivery_enabled:false,free_delivery_eligible:false,free_delivery_applied:false,free_delivery_reason:'policy_disabled',total_amount:154},'20000000-0000-4000-8000-000000000001',125)`)}catch(_){partialSubsidyRejected=true}
  ok(partialSubsidyRejected,'Customer Web must reject partial store subsidy when the backend policy only permits full-fee subsidy');
  let mismatchedEligibilityRejected=false;
  try{run(`checkoutDeliveryQuoteFromResponse({...window.currentQuote,free_delivery_eligible:false},'20000000-0000-4000-8000-000000000001',125)`)}catch(_){mismatchedEligibilityRejected=true}
  ok(mismatchedEligibilityRejected,'Customer Web must reject inconsistent eligible/applied flags');
  run("S.set({userId:'different-customer',authUserId:'different-auth',accessToken:'fixture'})");
  eq(run('window.__checkoutQuote()'),null);
  run("S.set({userId:'customer',authUserId:'auth',accessToken:'fixture'})");
  ok(w.document.getElementById('checkout-quote-status').textContent.includes('ร้านค้ารับผิดชอบค่าจัดส่ง'),
    'Customer Web must explain the store-funded subsidy');
  ok(!w.document.getElementById('place-order-btn').disabled,'checkout is enabled only after an authoritative quote');
  const firstQuoteCall=run("calls.find(c=>c.path==='rpc/queuego_quote_cash_order')");
  eq(firstQuoteCall.opts.body.p_shop_id,'20000000-0000-4000-8000-000000000001');
  eq(firstQuoteCall.opts.body.p_items,[{product_id:'product',qty:1}]);
  eq(firstQuoteCall.opts.body.p_delivery_lat,13);
  eq(firstQuoteCall.opts.body.p_delivery_lng,100);

  w.document.getElementById('delivery-address').value='Manual house detail';
  run(`window.currentQuote={
    ...window.currentQuote,
    base_delivery_fee:40,
    customer_delivery_fee:40,
    store_subsidy_amount:0,
    rider_delivery_payout:40,
    total_amount:165,
    free_delivery_enabled:false,
    free_delivery_eligible:false,
    free_delivery_applied:false,
    free_delivery_reason:'policy_disabled'
  }`);
  await w.locationChange(14,101);
  eq(w.document.getElementById('delivery-address').value,'Manual house detail');
  eq(run('window.__checkoutQuote().location.lat'),14);
  eq(run('window.__checkoutQuote().location.lng'),101);
  eq(run('window.__checkoutQuote().quote.customerDeliveryFee'),40);
  const movedQuoteCall=run("calls.filter(c=>c.path==='rpc/queuego_quote_cash_order').at(-1)");
  eq(movedQuoteCall.opts.body.p_delivery_lat,14);
  eq(movedQuoteCall.opts.body.p_delivery_lng,101);

  run(`window.currentQuote={
    ...window.currentQuote,
    base_delivery_fee:50,
    customer_delivery_fee:50,
    rider_delivery_payout:50,
    total_amount:175
  }`);
  const ordersBeforeStale=run("calls.filter(c=>c.path==='rpc/queuego_place_cash_order').length");
  await run('placeOrder()');
  eq(run("calls.filter(c=>c.path==='rpc/queuego_place_cash_order').length"),ordersBeforeStale);
  eq(run('window.__checkoutQuote().quote.customerDeliveryFee'),50);
  ok(w.document.getElementById('checkout-quote-status').textContent.length>0,
    'a changed quote must be rendered for customer review');
  ok(!w.document.getElementById('place-order-btn').disabled,
    'a refreshed quote can be confirmed after the customer reviews the changed total');

  run("window.orderMode='lost'");
  await run('placeOrder()');
  const pending=run('readPendingCheckout()');
  ok(Boolean(pending),'ambiguous checkout must retain the exact idempotent request');
  eq(pending.body.p_expected_subtotal,125);
  eq(pending.body.p_expected_delivery_fee,50);
  eq(pending.body.p_delivery_lat,14);
  eq(pending.body.p_delivery_lng,101);
  eq(pending.body.p_delivery_address,'Manual house detail');
  const requestId=pending.body.p_order_id;
  const quoteCallsBeforeRetry=run("calls.filter(c=>c.path==='rpc/queuego_quote_cash_order').length");

  run("cart={shopId:null,items:[]};route=()=>{};window.orderMode='success'");
  await run('V.checkout()');
  ok(w.document.body.textContent.includes('ตรวจผลคำสั่งซื้อเดิม'),
    'pending checkout recovery must keep the original request visible');
  eq(w.document.getElementById('delivery-address'),null);
  await run('placeOrder()');
  eq(run("calls.filter(c=>c.path==='rpc/queuego_quote_cash_order').length"),quoteCallsBeforeRetry);
  const orderCalls=run("calls.filter(c=>c.path==='rpc/queuego_place_cash_order')");
  eq(orderCalls.length,2);
  eq(orderCalls[0].opts.body.p_order_id,requestId);
  eq(orderCalls[1].opts.body.p_order_id,requestId);
  eq(orderCalls[1].opts.body.p_expected_delivery_fee,50);
  eq(run('readPendingCheckout()'),null);

  run(`cart={shopId:'20000000-0000-4000-8000-000000000001',items:[{id:'product',name:'Food',price:125,qty:1}]};
    window.menuFixture=[{id:'product',name:'Food',price:125,available:true,delivery_available:false}]`);
  await run('V.checkout()');
  ok(w.document.getElementById('place-order-btn').disabled,'unavailable delivery products must block checkout');
  ok(w.document.body.textContent.includes('รายการที่ยังสั่งไม่ได้'),'unavailable products must be explained');
  eq(run('window.__checkoutQuote()'),null);
  w.document.getElementById('delivery-address').value='Manual house detail';
  await w.locationChange(14,100);
  eq(w.document.getElementById('delivery-address').value,'Manual house detail');

  run(`window.menuFixture=[{id:'product',name:'Food',price:125,available:true,delivery_available:true}];
    window.currentQuote={...window.currentQuote,quote_mode:'preview_only',checkout_integrated:false}`);
  await run('V.checkout()');
  eq(run('window.__checkoutQuote()'),null);
  ok(w.document.getElementById('place-order-btn').disabled,'preview-only quotes must fail closed');
  run(`window.currentQuote={
      quote_kind:'queuego_delivery_checkout_quote_v1',quote_mode:'checkout_authoritative',checkout_integrated:true,
      shop_id:'20000000-0000-4000-8000-000000000001',subtotal:125,base_delivery_fee:30,
      customer_delivery_fee:30,store_subsidy_amount:0,rider_delivery_payout:30,total_amount:155,
      free_delivery_enabled:false,free_delivery_eligible:false,free_delivery_applied:false,
      free_delivery_reason:'policy_disabled',minimum_order_amount:0,max_subsidy_amount:null
    }`);
  await run('window.__refreshCheckoutQuote()');
  eq(run('window.__checkoutQuote().quote.customerDeliveryFee'),30);

  for(const [price,qty,total] of [[20.1,3,60.3],[1.005,1,1.01],[19.999,3,60],[1e-7,99,0],[1e2,2,200]]){
    w.testPrice=price;w.testQty=qty;
    eq(run('cart={shopId:"shop",items:[{id:"product",price:testPrice,qty:testQty}]};cartTotal()'),total);
  }
  run(`cart={shopId:'20000000-0000-4000-8000-000000000001',items:[{id:'product',name:'Food',price:125,qty:1}]};
    currentPos={lat:13,lng:100,address:'Initial address'};
    window.menuFixture=[{id:'product',name:'Food',price:125,delivery_price:125,available:true,delivery_available:true}];
    window.currentQuote={quote_kind:'queuego_delivery_checkout_quote_v1',quote_mode:'checkout_authoritative',
      checkout_integrated:true,shop_id:'20000000-0000-4000-8000-000000000001',subtotal:125,
      base_delivery_fee:30,customer_delivery_fee:30,store_subsidy_amount:0,rider_delivery_payout:30,
      total_amount:155,free_delivery_enabled:false,free_delivery_eligible:false,free_delivery_applied:false,
      free_delivery_reason:'policy_disabled',minimum_order_amount:0,max_subsidy_amount:null};
    window.orderMode='success';window.quoteGate=null;`);
  await run('V.checkout()');
  const addressField=w.document.getElementById('delivery-address');
  addressField.value='Address confirmed by customer';
  run('window.quoteGate=new Promise(resolve=>window.releaseQuote=resolve)');
  const addressSubmit=run('placeOrder()');
  await Promise.resolve();await Promise.resolve();
  ok(addressField.disabled,'delivery address is locked while final authoritative quote is revalidated');
  addressField.value='Late edit during in-flight submission';
  run('window.releaseQuote()');
  await addressSubmit;
  const addressOrder=run("calls.filter(c=>c.path==='rpc/queuego_place_cash_order').at(-1)");
  eq(addressOrder.opts.body.p_delivery_address,'Address confirmed by customer');
  ok(!addressField.isConnected||!addressField.disabled,'delivery address control is restored after submission when still mounted');

  d.window.close();
  console.log(JSON.stringify({checks,failures:0,scope:'Customer Web authoritative quote, store-funded subsidy display, quote invalidation/freshness, route refresh, preview-only rejection, idempotent cash-checkout recovery and delivery-address freeze during final quote validation; no Production mutation or financial settlement'}));
})().catch(error=>{console.error(error);process.exit(1)});
