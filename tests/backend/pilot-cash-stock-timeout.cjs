'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {Client}=require('pg');
const url=new URL(process.env.QG_CASH_HELPER_TEST_DATABASE_URL||'');
assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,'55440');assert.equal(url.pathname,'/qg_cash_helper_test_ci');
const sources=[
 ['qg_grocery_item_stock','20261012170449_grocery_master_catalog.sql','grocery_item_stock'],
 ['qg_grocery_cancel_stock','20261022141101_pos_generic_inventory_reservations.sql','grocery_cancel_stock','20261012170449_grocery_master_catalog.sql'],
 ['qg_pos_generic_item_stock','20261022145405_pos_market_inventory_owner_guard.sql','qg_pos_generic_item_stock','20261022141101_pos_generic_inventory_reservations.sql'],
 ['qg_pos_generic_cancel_stock','20261022141117_pos_inventory_adjustments.sql','qg_pos_generic_cancel_stock','20261022141101_pos_generic_inventory_reservations.sql'],
 ['qg_inventory_tracking_guard','20261022145405_pos_market_inventory_owner_guard.sql','qg_inventory_tracking_guard'],
 ['qg_pos_inventory_stock_guard','20261022141117_pos_inventory_adjustments.sql','qg_pos_inventory_stock_guard'],
 ['qg_pos_inventory_stock_audit','20261022141117_pos_inventory_adjustments.sql','qg_pos_inventory_stock_audit'],
 ['qg_pos_inventory_tracking_audit','20261022141117_pos_inventory_adjustments.sql','qg_pos_inventory_tracking_audit'],
 ['qg_market_inventory_owner_guard','20261022145405_pos_market_inventory_owner_guard.sql','qg_market_inventory_owner_guard']
];
const read=f=>fs.readFileSync('supabase/migrations/'+f,'utf8');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
(async()=>{
 const c=new Client({connectionString:url.href});await c.connect();
 const q=(...a)=>c.query(...a);
 const scalar=async(sql,args=[])=>Object.values((await q(sql,args)).rows[0])[0];
 try{
  await q('BEGIN');
  // Synthetic inventory schema on the existing actual cash/dispatch guard fixture.
  await q(`CREATE TABLE public.products(id uuid PRIMARY KEY,shop_id uuid NOT NULL,stock integer NOT NULL DEFAULT 0,available boolean NOT NULL DEFAULT true,grocery_master_id uuid,grocery_stock_tracking boolean NOT NULL DEFAULT false,inventory_stock_tracking boolean NOT NULL DEFAULT false);
    CREATE TABLE public.order_items(id uuid PRIMARY KEY,order_id uuid REFERENCES public.orders(id),product_id uuid REFERENCES public.products(id),quantity numeric NOT NULL);
    CREATE TABLE public.market_products(product_id uuid PRIMARY KEY,shop_id uuid);
    CREATE TABLE public.pos_inventory_adjustments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),shop_id uuid,product_id uuid,order_id uuid,actor_user_id uuid,event_type text,delta integer,stock_before integer,stock_after integer,reason text);
    CREATE FUNCTION public.pos_allowed(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    ALTER TABLE public.grocery_stock_reservations ADD COLUMN item_id uuid DEFAULT gen_random_uuid() UNIQUE,ADD COLUMN product_id uuid,ADD COLUMN quantity integer,ADD COLUMN released boolean NOT NULL DEFAULT false,ADD COLUMN updated_at timestamptz DEFAULT now();
    ALTER TABLE public.pos_inventory_reservations ADD COLUMN item_id uuid DEFAULT gen_random_uuid() UNIQUE,ADD COLUMN product_id uuid,ADD COLUMN quantity integer,ADD COLUMN released boolean NOT NULL DEFAULT false,ADD COLUMN updated_at timestamptz DEFAULT now();`);
  for(const [name,file,trigger,triggerFile] of sources){
   const def=read(file).match(new RegExp('create (?:or replace )?function public\\.'+name+'\\(\\)[\\s\\S]*?\\$\\$;','i'))?.[0];
   const tg=read(triggerFile||file).match(new RegExp('create trigger '+trigger+'\\b[\\s\\S]*?execute function public\\.'+name+'\\(\\);','i'))?.[0];
   assert.ok(def&&tg,'Git source anchors '+name);
   await q(def+'; REVOKE ALL ON FUNCTION public.'+name+'() FROM PUBLIC,anon,authenticated,service_role; '+tg);
  }
  let patch=fs.readFileSync('ops/p0/pilot-stock-timeout-review-only.sql','utf8');
  assert.match(patch,/\nBEGIN;[\s\S]*\nCOMMIT;\s*$/);
  patch=patch.replace(/\nBEGIN;/,'\n').replace(/\nCOMMIT;\s*$/,'\n');
  await q(patch);
  assert.equal(await scalar('SELECT qg_private.pilot_cash_stock_catalog_ready()'),true);
  const shop=id(9002),grocery=id(19801),generic=id(19802),market=id(19803);
  await q("SELECT set_config('qg.test_auth_uid',$1,true),set_config('qg.test_actor_role','admin',true)",[id(1299)]);
  await q('INSERT INTO public.products(id,shop_id,stock,grocery_master_id,grocery_stock_tracking) VALUES($1,$2,20,$3,true)',[grocery,shop,id(19804)]);
  await q('INSERT INTO public.products(id,shop_id,stock,inventory_stock_tracking) VALUES($1,$2,20,true)',[generic,shop]);
  await q('INSERT INTO public.products(id,shop_id,stock) VALUES($1,$2,20)',[market,shop]);
  await q('INSERT INTO public.market_products VALUES($1,$2)',[market,shop]);
  const seed=async(n,product,qty)=>{
   const o=id(n);
   await q('SELECT public.qg_test_seed_timeout($1,11)',[o]);
   await q("UPDATE public.orders SET fulfillment_vertical='food' WHERE id=$1",[o]);
   await q("SELECT qg_private.enroll_pilot_rider_search($1,'queuego_before_merchant')",[o]);
   await q('INSERT INTO public.order_items VALUES(gen_random_uuid(),$1,$2,$3)',[o,product,qty]);
   return o;
  };
  const g=await seed(19811,grocery,3),p=await seed(19812,generic,4),m=await seed(19813,market,1);
  assert.equal(await scalar('SELECT stock FROM public.products WHERE id=$1',[grocery]),17);
  assert.equal(await scalar('SELECT stock FROM public.products WHERE id=$1',[generic]),16);
  assert.equal(await scalar('SELECT qg_private.pilot_cash_stock_candidate($1)',[m]),false);
  // Disabled exact stock trigger must prevent cancellation, not just fail later.
  await q('ALTER TABLE public.orders DISABLE TRIGGER grocery_cancel_stock');
  assert.equal(await scalar('SELECT qg_private.pilot_cash_stock_candidate($1)',[g]),false);
  await q('ALTER TABLE public.orders ENABLE TRIGGER grocery_cancel_stock');
  // Keep the stock candidate but inject an incorrect stock mutation; the
  // terminalizer must roll back the cash, delivery, stock and audit together.
  const broken=await seed(19814,grocery,2);
  await q(`CREATE FUNCTION public.qg_test_corrupt_stock_return() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='${broken}' AND NEW.status='cancelled' THEN UPDATE public.products SET stock=stock-1 WHERE id='${grocery}'; END IF; RETURN NEW; END $$;
   CREATE TRIGGER zzzz_test_corrupt_stock_return AFTER UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION public.qg_test_corrupt_stock_return();`);
  await q("SELECT set_config('qg.test_actor_role','',true)");
  await q('SELECT qg_private.cancel_pilot_rider_timeout_cash(100)');
  for(const o of [g,p]){
   assert.equal(await scalar('SELECT status FROM public.orders WHERE id=$1',[o]),'cancelled');
   assert.equal(await scalar('SELECT status FROM public.payments WHERE order_id=$1',[o]),'cancelled');
   assert.equal(await scalar('SELECT status FROM public.deliveries WHERE order_id=$1',[o]),'cancelled');
   assert.equal(await scalar("SELECT count(*)::int FROM public.audit_logs WHERE entity_id=$1 AND action='no_rider_timeout'",[o]),1);
  }
  assert.equal(await scalar('SELECT released FROM public.grocery_stock_reservations WHERE order_id=$1',[g]),true);
  assert.equal(await scalar('SELECT released FROM public.pos_inventory_reservations WHERE order_id=$1',[p]),true);
  assert.equal(await scalar('SELECT stock FROM public.products WHERE id=$1',[grocery]),18);
  assert.equal(await scalar('SELECT stock FROM public.products WHERE id=$1',[generic]),20);
  assert.equal(await scalar("SELECT count(*)::int FROM public.pos_inventory_adjustments WHERE product_id=$1 AND order_id=$2 AND event_type='cancellation_release' AND delta=4",[generic,p]),1);
  for(const o of [m,broken]){
   assert.equal(await scalar('SELECT status FROM public.orders WHERE id=$1',[o]),'searching_rider');
   assert.equal(await scalar('SELECT status FROM public.payments WHERE order_id=$1',[o]),'pending');
   assert.equal(await scalar('SELECT status FROM public.deliveries WHERE order_id=$1',[o]),'pending');
  }
  assert.equal(await scalar('SELECT released FROM public.grocery_stock_reservations WHERE order_id=$1',[broken]),false);
  await q('DROP TRIGGER zzzz_test_corrupt_stock_return ON public.orders');
  await q('SELECT qg_private.cancel_pilot_rider_timeout_cash(100)');
  assert.equal(await scalar('SELECT stock FROM public.products WHERE id=$1',[grocery]),20);
  assert.equal(await scalar('SELECT status FROM public.orders WHERE id=$1',[broken]),'cancelled');
  await q('SELECT qg_private.cancel_pilot_rider_timeout_cash(100)');
  assert.equal(await scalar('SELECT stock FROM public.products WHERE id=$1',[grocery]),20);
  assert.equal(await scalar('SELECT stock FROM public.products WHERE id=$1',[generic]),20);
  console.log('PILOT_CASH_STOCK_ATOMIC_TIMEOUT_PASS (isolated PostgreSQL only)');
 }finally{await q('ROLLBACK');await c.end();}
})().catch(e=>{console.error(e);process.exitCode=1});
