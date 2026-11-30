const fs=require('fs'),path=require('path'),assert=require('node:assert/strict'),vm=require('node:vm');
const {PGlite}=require('@electric-sql/pglite');
const root=path.resolve(__dirname,'..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
const pos=read('merchant/pos-table-v2.js'),merchant=read('merchant/index.html'),pricing=read('supabase/migrations/20261022084500_separate_pos_delivery_markup_from_gp.sql');
let checks=0;const ok=(v,m)=>{assert.ok(v,m);checks++},eq=(a,b,m)=>{assert.deepEqual(a,b,m);checks++};
ok(!/deliveryOrders|deliveryItems|qgPosDeliveryAction|pos_delivery_kitchen_action|pos_enable_delivery/.test(pos),'POS has no Delivery state or action endpoints');
ok(pos.includes('qgPosShopDeliverySummary'),'POS exposes a separate read-only shop-delivery accounting panel');
ok(pos.includes('if(!el||!state.owner||!state.shop)return;'),'POS delivery accounting is owner-only and shop-scoped');
ok(pos.includes('sales_channel=eq.QUEUEGO_DELIVERY&delivery_assignment_source=eq.merchant'),'POS accounting reads only merchant-assigned QueueGo Delivery orders');
ok(pos.includes('gp_rate,gp_amount,merchant_delivery_funded,merchant_delivery_subsidy_amount'),'POS accounting reads per-order GP and store-funded delivery snapshots');
ok(pos.includes('const DELIVERY_HISTORY_PAGE_SIZE=50'),'POS delivery history uses a bounded 50-row page size');
ok(pos.includes('order=created_at.desc,id.desc'),'POS delivery history uses a stable timestamp and ID ordering');
ok(pos.includes('DELIVERY_HISTORY_PAGE_SIZE+1')&&pos.includes('deliveryHistoryHasNext'),'POS delivery history fetches one look-ahead row to detect another page');
ok(pos.includes('&offset=\'+offset'),'POS delivery history uses server-side offset pagination');
ok(pos.includes('window.qgPosShopDeliveryPage'),'POS delivery history exposes previous/next page controls');
ok(pos.includes('state.deliveryHistoryOffset=Math.max(0,state.deliveryHistoryOffset-DELIVERY_HISTORY_PAGE_SIZE)'),'POS previous-page navigation cannot produce a negative offset');
ok(pos.includes('state.deliveryHistoryOffset+=DELIVERY_HISTORY_PAGE_SIZE'),'POS next-page navigation advances by one page');
ok(pos.includes('deliveryHistoryActor:null'),'POS delivery pagination records the current owner session as well as the shop');
ok(pos.includes('const requestShop=String(state.shop)')&&pos.includes('const requestActor=qtSessionRead()?.authUserId??null'),'POS delivery report captures the exact shop and authenticated actor before querying');
ok(pos.includes('requestGeneration===generation')&&pos.includes("root()==='pos'")&&pos.includes('state.owner===true'),'POS delivery report discards responses after route, generation, or owner changes');
ok(/&shop_id=eq\.'\+encodeURIComponent\(requestShop\)\+/.test(pos),'POS delivery report query remains bound to its captured shop');
const payoutMatch=pos.match(/money\((o\.rider_delivery_payout\?\?o\.delivery_fee\?\?0)\)/);
ok(Boolean(payoutMatch),'POS delivery report uses nullish payout fallback so a valid zero payout is preserved');
const payoutForDisplay=new Function('o','return '+payoutMatch[1]);
eq(payoutForDisplay({rider_delivery_payout:0,delivery_fee:45}),0,'zero Rider payout must not fall back to the customer delivery fee');
eq(payoutForDisplay({rider_delivery_payout:null,delivery_fee:45}),45,'missing Rider payout may fall back to the existing delivery fee');

ok(!pos.includes('delivery_assignment_source=eq.merchant&order=created_at.desc&limit=200'),'POS delivery history no longer silently truncates at 200 rows');
ok(pos.includes('&sales_channel=eq.POS&created_at=gte.'),'POS history requests only POS orders');
ok(!pos.includes('value="DELIVERY"'),'POS history has no Delivery filter');
ok(merchant.includes('id="qgm-delivery-markup"'),'merchant product editor displays the shop Delivery markup');
ok(!merchant.includes('delivery_markup_percent:deliveryMarkup'),'merchant product save does not create per-product Delivery pricing policy');
ok(!merchant.includes("บันทึกสินค้าแล้ว · Delivery + GP"),'merchant save confirmation does not describe GP as price markup');
ok(pricing.includes("new.delivery_price:=round(v_store_price*(1+v_markup/100),2)"),'Delivery price derives from storefront price plus Delivery markup');
ok(!pricing.includes("effective_gp_rate_at"),'product price trigger no longer reads GP');
ok(pricing.includes("drop trigger if exists queuego_reprice_products_after_shop_gp_change_trg"),'shop GP changes no longer reprice products');
const match=merchant.match(/function qgmCanCancelDelivery\(o\)\{[\s\S]*?\n\}/);assert.ok(match);
const canCancel=new Function(`${match[0]};return qgmCanCancelDelivery`)();
for(const status of ['pending_shop','shop_accepted','searching_rider','rider_to_shop','rider_assigned','assigned'])eq(canCancel({status}),true,status+' can cancel before preparation');
for(const status of ['preparing','ready','waiting_rider','picked_up','in_progress','completed','cancelled'])eq(canCancel({status}),false,status+' cannot cancel');
for(const field of ['preparingAt','preparing_at','readyAt','ready_at'])eq(canCancel({status:'rider_to_shop',[field]:'2026-10-22T01:00:00Z'}),false,'timestamps override stale status');
const shopPricing=read('supabase/migrations/20261022093000_restore_shop_delivery_markup_default_10.sql');
ok(shopPricing.includes("'delivery_markup','{\"default_rate\":10}'::jsonb"),'Delivery markup defaults to 10 percent');
ok(shopPricing.includes('shop_delivery_markup_rates'),'Delivery markup supports shop-level overrides');
ok(shopPricing.includes('queuego_effective_delivery_markup'),'products use effective shop Delivery markup');


async function verifyPosDeliveryHistorySessionFence(){
  const start=pos.indexOf('window.qgPosShopDeliverySummary=async()=>{');
  const end=pos.indexOf('  window.qgPosShopDeliveryPage=async direction=>{',start);
  ok(start>=0&&end>start,'POS delivery report implementation can be isolated for runtime testing');
  const source=pos.slice(start,end);
  async function race(initialShop,initialActor,nextShop,nextActor,label){
    let resolveOld;
    const delayedOld=new Promise(resolve=>{resolveOld=resolve});
    const element={isConnected:true,innerHTML:'',attributes:{},setAttribute(k,v){this.attributes[k]=v}};
    const state={
      owner:true,shop:initialShop,deliveryHistoryOffset:50,deliveryHistoryHasNext:true,
      deliveryHistoryLoading:false,deliveryHistoryRequest:0,deliveryHistoryShop:null,deliveryHistoryActor:null
    };
    let session={authUserId:initialActor},calls=0,queryPaths=[];
    const currentOrder={
      id:'order-current',order_number:'CURRENT-'+label,status:'rider_assigned',
      created_at:'2026-11-30T10:00:00Z',gp_rate:10,gp_amount:9.09,
      merchant_delivery_funded:false,delivery_fee:45,rider_delivery_payout:0
    };
    const staleOrder={
      id:'order-stale',order_number:'STALE-'+label,status:'rider_assigned',
      created_at:'2026-11-30T09:00:00Z',gp_rate:10,gp_amount:9.09,
      merchant_delivery_funded:false,delivery_fee:45,rider_delivery_payout:45
    };
    const context={
      window:{},
      document:{getElementById:id=>id==='qg-pos-shop-delivery'?element:null},
      state,generation:7,
      qtSessionRead:()=>session,
      root:()=>'pos',
      request:async path=>{queryPaths.push(path);calls++;return calls===1?delayedOld:[currentOrder]},
      DELIVERY_HISTORY_PAGE_SIZE:50,
      encodeURIComponent,
      esc:value=>String(value??''),
      money:value=>Number(value||0).toFixed(2)+' ฿',
      message:()=>{}
    };
    vm.runInNewContext(source,context,{filename:'merchant/pos-table-v2.js#shop-delivery'});
    const oldLoad=context.window.qgPosShopDeliverySummary();
    session={authUserId:nextActor};
    state.shop=nextShop;
    const newLoad=context.window.qgPosShopDeliverySummary();
    await newLoad;
    ok(element.innerHTML.includes('CURRENT-'+label),'new '+label+' session renders its own delivery history');
    ok(element.innerHTML.includes('ไรเดอร์ 0.00 ฿'),'zero Rider payout is preserved in '+label+' report');
    ok(queryPaths[1].includes('shop_id=eq.'+encodeURIComponent(nextShop)),'new '+label+' query uses the current shop');
    ok(queryPaths[1].includes('offset=0'),'new '+label+' session resets delivery history pagination');
    resolveOld([staleOrder]);
    await oldLoad;
    ok(element.innerHTML.includes('CURRENT-'+label)&&!element.innerHTML.includes('STALE-'+label),'late '+label+' response cannot overwrite current session history');
    ok(state.deliveryHistoryLoading===false,'late '+label+' response cannot leave the current report loading');
  }
  await race('shop-a','actor-a','shop-b','actor-b','shop-switch');
  await race('shop-a','actor-a','shop-a','actor-b','actor-switch');
}

(async()=>{await verifyPosDeliveryHistorySessionFence();const db=new PGlite();
await db.exec(`create role anon;create role authenticated;
 create function pos_is_owner() returns boolean language sql as $$select current_setting('test.owner',true)='true'$$;
 create function pos_my_shop() returns uuid language sql as $$select '00000000-0000-4000-8000-000000000001'::uuid$$;
 create table orders(shop_id uuid,sales_channel text,order_type text,payment_status text,status text,total_amount numeric,created_at timestamptz);
 create function pos_owner_dashboard(integer default 1) returns jsonb language sql as $$select '{}'::jsonb$$;
 revoke execute on function pos_owner_dashboard(integer) from public,anon;grant execute on function pos_owner_dashboard(integer) to authenticated;
 select set_config('test.owner','true',false);
 insert into orders values
 ('00000000-0000-4000-8000-000000000001','POS','DINE_IN','PAID','completed',100,now()),
 ('00000000-0000-4000-8000-000000000001','POS','TAKEAWAY','PAID','completed',50,now()),
 ('00000000-0000-4000-8000-000000000001','QUEUEGO_DELIVERY','shopping','PAID','completed',900,now()),
 ('00000000-0000-4000-8000-000000000001',null,'shopping','PAID','completed',800,now()),
 ('00000000-0000-4000-8000-000000000001','POS','TAKEAWAY','UNPAID','pending',700,now()),
 ('00000000-0000-4000-8000-000000000002','POS','TAKEAWAY','PAID','completed',600,now());`);
await db.exec(read('supabase/migrations/20261022073650_pos_report_context_separation.sql'));
eq((await db.query('select pos_owner_dashboard(1) result')).rows[0].result,{DINE_IN:100,TAKEAWAY:50,orders:2},'Delivery, unpaid and foreign-shop orders excluded from totals and bill count');
eq((await db.query("select has_function_privilege('anon','pos_owner_dashboard(integer)','execute') allowed")).rows[0].allowed,false,'anonymous access remains denied');
eq((await db.query("select has_function_privilege('authenticated','pos_owner_dashboard(integer)','execute') allowed")).rows[0].allowed,true,'cashier API ACL preserved');
await db.exec("select set_config('test.owner','false',false)");await assert.rejects(()=>db.query('select pos_owner_dashboard(1)'),/owner only/);checks++;
await db.close();console.log(JSON.stringify({checks,failures:0,scope:'POS-only totals/history/actions and Delivery pre-preparation cancellation boundaries'}));
})().catch(e=>{console.error(e);process.exit(1)});
