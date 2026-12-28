'use strict';
// Executes the shop-managed delivery migration on isolated PGlite only.
// Synthetic identities/orders; no Supabase Production access, writes or settlement.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {PGlite}=require('@electric-sql/pglite');

const read=p=>fs.readFileSync(path.resolve(__dirname,'..',p),'utf8');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const canonicalGpSource=read('supabase/migrations/20261017113000_passenger_ride_production_enable.sql');
function fn(source,name){
  const start=source.search(new RegExp('create or replace function public\\.'+name+'\\s*\\(','i'));
  assert(start>=0,'missing function '+name);
  const tail=source.slice(start);
  const open=tail.match(/\bAS\s+(\$[a-zA-Z0-9_]*\$)/i);
  assert(open,'missing function dollar-quote '+name);
  const delimiter=open[1];
  const openAt=tail.indexOf(delimiter);
  const closeAt=tail.indexOf(delimiter,openAt+delimiter.length);
  assert(closeAt>=0,'missing function closing delimiter '+name);
  const end=closeAt+delimiter.length;
  const suffix=tail.slice(end).match(/^\s*;/);
  return tail.slice(0,end+(suffix?suffix[0].length:0))+(suffix?'':';');
}
function fnSchema(source,schema,name){
  const start=source.search(new RegExp('create or replace function '+schema+'\\.'+name+'\\s*\\(','i'));
  assert(start>=0,'missing function '+schema+'.'+name);
  const tail=source.slice(start);
  const match=tail.match(/\$(function|qg)?\$\s*;/i);
  assert(match,'missing function terminator '+schema+'.'+name);
  return tail.slice(0,match.index+match[0].length);
}


async function testCentralOfferCleanup(){
  // Isolated PGlite fixture for the additive trigger migration. It proves
  // only the transitioning order loses its central offers; unrelated shops
  // and orders retain their offers. No hosted Supabase or Production access.
  const db=new PGlite();
  try{
    await db.exec("create role anon; create role authenticated;");
    await db.exec("create schema qg_private;");
    await db.exec(`
      create table public.orders(
        id uuid primary key,
        delivery_assignment_source text,
        status text not null,
        rider_id uuid
      );
      create table public.qg_rider_order_offers(
        order_id uuid not null,
        rider_id uuid
      );
      create function public.test_shop_assignment_guard()
      returns trigger language plpgsql as $function$ begin return new; end $function$;
      create trigger orders_shop_managed_delivery_snapshot_guard
      before update on public.orders
      for each row execute function public.test_shop_assignment_guard();
    `);
    const centralOfferCleanupMigration=read('supabase/migrations/20261201050000_shop_managed_assignment_clears_central_offers.sql');
    await db.exec(centralOfferCleanupMigration);
    const assigned='00000000-0000-4000-8000-000000000101';
    const unrelated='00000000-0000-4000-8000-000000000102';
    const rider='00000000-0000-4000-8000-000000000201';
    await db.query("insert into public.orders(id,delivery_assignment_source,status,rider_id) values($1,'central','searching_rider',null),($2,'central','searching_rider',null)",[assigned,unrelated]);
    await db.query("insert into public.qg_rider_order_offers(order_id,rider_id) values($1,$3),($2,$3)",[assigned,unrelated,rider]);
    await db.query("update public.orders set delivery_assignment_source='merchant',status='rider_assigned',rider_id=$2 where id=$1",[assigned,rider]);
    const remaining=(await db.query("select order_id from public.qg_rider_order_offers order by order_id")).rows;
    assert.deepEqual(remaining,[{order_id:unrelated}],"The unrelated second-shop central offer must remain untouched.");
    assert.equal((await db.query("select count(*)::int n from public.qg_rider_order_offers where order_id=$1",[assigned])).rows[0].n,0,"merchant-assigned order must not retain stale central offers");
    assert.equal((await db.query("select count(*)::int n from public.qg_rider_order_offers where order_id=$1",[unrelated])).rows[0].n,1,"The unrelated second-shop central offer must remain untouched.");
    console.log(JSON.stringify({checks:3,failures:0,scope:"isolated PGlite trigger migration removes only the assigned order central offers and preserves unrelated shop offers"}));
  }finally{
    await db.close();
  }
}

async function testProductionShapeGpMigration(){
  // Reproduce the inspected Production shape: the canonical GP trigger exists,
  // while the shop assignment RPC and legacy delivery-only GP trigger do not.
  const db=new PGlite();
  try{
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create table public.shop_profiles(id uuid,user_id uuid);
      create table public.shop_gp_rates(shop_user_id uuid,rate_percent numeric,promo_until date);
      create table public.system_settings(key text,value jsonb);
      create function public.queuego_feature_enabled(text,timestamptz) returns boolean language sql stable as $$select false$$;
      create function public.queuego_rule_numeric(text,numeric,timestamptz) returns numeric language sql stable as $$select null::numeric$$;
      create table public.orders(
        id uuid primary key, fulfillment_vertical text, order_type text, sales_channel text,
        shop_id uuid, subtotal numeric, gp_rate numeric, gp_amount numeric
      );
    `);
    const gpSnapshot=read('supabase/migrations/20261201042500_queuego_delivery_gp_snapshot.sql');
    await db.exec(fn(gpSnapshot,'effective_gp_rate_at'));
    await db.exec(fn(canonicalGpSource,'orders_set_gp'));
    await db.exec("create trigger orders_set_gp_trg before insert or update on public.orders for each row execute function public.orders_set_gp(); revoke all on function public.orders_set_gp() from public,anon,authenticated; grant execute on function public.orders_set_gp() to service_role;");
    const before=(await db.query("select md5(pg_get_functiondef('public.orders_set_gp()'::regprocedure)) gp,md5(pg_get_functiondef('public.effective_gp_rate_at(uuid,timestamptz)'::regprocedure)) effective")).rows[0];
    assert.deepEqual(before,{gp:'38a122f7703552847a46f47b8d525ac2',effective:'a394bccf0b423d1840dd2b7f97616ba7'});

    await db.exec(read('supabase/migrations/20261212042000_queuego_delivery_gross_subtotal_gp.sql'));
    const delivery=(await db.query("insert into public.orders(id,fulfillment_vertical,order_type,sales_channel,subtotal) values($1,'food','shopping','QUEUEGO_DELIVERY',150) returning gp_rate::float8 gp_rate,gp_amount::float8 gp_amount",[id(9911)])).rows[0];
    assert.deepEqual(delivery,{gp_rate:10,gp_amount:15});
    const pos=(await db.query("insert into public.orders(id,fulfillment_vertical,order_type,sales_channel,subtotal) values($1,'food','DINE_IN','POS',150) returning gp_rate::float8 gp_rate,gp_amount::float8 gp_amount",[id(9912)])).rows[0];
    assert.deepEqual(pos,{gp_rate:0,gp_amount:0});
    assert.equal((await db.query("select count(*)::int n from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal and tgenabled='O' and tgfoid='public.orders_set_gp()'::regprocedure")).rows[0].n,1);
    assert.equal((await db.query("select to_regprocedure('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)') is null absent")).rows[0].absent,true);
    console.log(JSON.stringify({checks:5,failures:0,scope:'Production-shaped isolated GP migration; canonical trigger only, no legacy trigger or shop RPC'}));
  }finally{
    await db.close();
  }
}

(async()=>{
  await testCentralOfferCleanup();
  await testProductionShapeGpMigration();
  const db=new PGlite();
  let checks=0;
  const eq=(a,b,message)=>{assert.deepEqual(a,b,message);checks++};
  const ok=(v,message)=>{assert.ok(v,message);checks++};
  const rejects=async(p,pattern,message)=>{await assert.rejects(p,pattern,message);checks++};
  const as=async authId=>{
    await db.exec('reset role');
    await db.query("select set_config('test.uid',$1,false)",[authId||'']);
    await db.exec('set role authenticated');
  };
  const count=async(sql,params=[])=>Number((await db.query(sql,params)).rows[0].n);
  const countPrivileged=async(sql,params=[])=>{
    await db.exec('begin');
    try {
      await db.exec('set local role service_role');
      const n=await count(sql,params);
      await db.exec('commit');
      return n;
    } catch(error) {
      await db.exec('rollback');
      throw error;
    }
  };

  try{
    const bootstrap=[
      "create role anon;",
      "create role authenticated;",
      "create role service_role bypassrls;",
      "create schema auth;",
      "create schema qg_private;",
      "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;",
      "create table public.users(id uuid primary key,auth_user_id uuid unique,name text,phone text,role text,status text);",
      "create table public.shop_profiles(id uuid primary key,user_id uuid,shop_name text,phone text,public_category text,status text,delivery_enabled boolean not null default true,archived_at timestamptz,created_at timestamptz default now(),updated_at timestamptz default now());",
      "create table public.rider_profiles(id uuid primary key,user_id uuid,status text,rider_name text,updated_at timestamptz default now(),metadata jsonb default '{}'::jsonb);",
      "create table public.orders(id uuid primary key,order_number text,shop_id uuid,rider_id uuid,customer_id uuid,order_type text,fulfillment_vertical text,status text,market_order_id uuid,route_bundle_id uuid,route_bundle_sequence integer,bundle_original_delivery_fee numeric,bundle_customer_savings numeric,bundle_rider_extra_fee numeric,bundle_detour_km numeric,bundle_added_minutes integer,bundle_route_sequence text,sales_channel text,payment_status text,subtotal numeric,total_amount numeric,delivery_fee numeric,rider_delivery_payout numeric,gp_rate numeric,gp_amount numeric,merchant_accepted_at timestamptz,rider_assigned_at timestamptz,rider_search_started_at timestamptz,rider_arrived_shop_at timestamptz,note text,pickup_address text,pickup_latitude double precision,pickup_longitude double precision,delivery_address text,delivery_latitude double precision,delivery_longitude double precision,created_by uuid,created_at timestamptz default now(),updated_at timestamptz default now());",
      "create table public.order_items(order_id uuid,product_id uuid);",
      "create table public.payments(order_id uuid primary key,status text,amount numeric,payer_id uuid,payment_method text,paid_at timestamptz,transaction_reference text,updated_at timestamptz default now());",
      "create table public.deliveries(order_id uuid primary key,rider_id uuid,status text,distance_km numeric,pickup_address text,pickup_latitude double precision,pickup_longitude double precision,delivery_address text,delivery_latitude double precision,delivery_longitude double precision,delivery_fee numeric,note text,updated_at timestamptz default now());",
      "create table public.notifications(user_id uuid,title text,message text,type text,reference_id uuid);",
      "create table public.audit_logs(user_id uuid,action text,entity_type text,entity_id uuid,description text,metadata jsonb);",
      "create table public.qg_merchant_action_receipts(request_id uuid primary key,user_id uuid,kind text,payload jsonb,result jsonb,created_at timestamptz default now());",
      "alter table public.qg_merchant_action_receipts enable row level security;",
      "revoke all on public.qg_merchant_action_receipts from public,anon,authenticated;",
      "create table public.queuego_cash_order_locks(order_id uuid primary key);",
      "create function public.get_my_user_id() returns uuid language sql stable security definer set search_path=public as $$ select id from public.users where auth_user_id=auth.uid() and status='active' limit 1 $$;",
      "create function public.get_my_role() returns text language sql stable security definer set search_path=public as $$ select role from public.users where auth_user_id=auth.uid() and status='active' limit 1 $$;",
      "create function public.is_active_admin() returns boolean language sql stable security definer set search_path=public as $$ select coalesce(public.get_my_role()='admin',false) $$;",
      "create table public.queuego_platform_rules(rule_key text primary key,value jsonb);",
      "create table if not exists public.shop_gp_rates(shop_user_id uuid,rate_percent numeric,promo_until date,note text,updated_at timestamptz,updated_by uuid);",
      "create table if not exists public.system_settings(key text primary key,value jsonb,updated_at timestamptz,updated_by uuid);",
      "create function public.queuego_rule_numeric(p_key text,p_default numeric,p_at timestamptz) returns numeric language sql stable as $qg$ select coalesce((select (value #>> '{}')::numeric from public.queuego_platform_rules where rule_key=p_key),p_default) $qg$;",
      "create function public.queuego_feature_enabled(p_key text,p_at timestamptz) returns boolean language sql stable as $qg$ select true $qg$;",
      "insert into public.queuego_platform_rules(rule_key,value) values('merchant_rider.max_batch_orders','30'::jsonb),('merchant_rider.max_active_orders','30'::jsonb);",
      "insert into public.users(id,auth_user_id,name,phone,role,status) values"+
        "($1,$2,'Shop One','0800000001','shop','active'),"+
        "($3,$4,'Shop Two','0800000002','shop','active'),"+
        "($5,$6,'Rider One','+66 81 000 0001','rider','active'),"+
        "($7,$8,'Rider Two','0810000002','rider','active'),"+
        "($9,$10,'Customer One','0820000001','customer','active'),($11,$12,'Customer Two','0830000002','customer','active');"
    ];
    await db.exec(bootstrap.slice(0,-1).join('\n'));
    await db.query(bootstrap[bootstrap.length-1],[
      id(1),id(101),id(2),id(102),id(3),id(103),id(4),id(104),id(5),id(105),id(7),id(107)
    ]);
    await db.exec(
      "insert into public.shop_profiles(id,user_id,shop_name,phone,public_category,status,archived_at) values"+
      "('"+id(11)+"','"+id(1)+"','Shop One','0800000001','food','active',null),"+
      "('"+id(12)+"','"+id(2)+"','Shop Two','0800000002','food','active',null);"+
      "insert into public.rider_profiles(id,user_id,status,rider_name) values"+
      "('"+id(21)+"','"+id(3)+"','active','Rider One'),"+
      "('"+id(22)+"','"+id(4)+"','active','Rider Two');"+
      "alter table public.orders enable row level security;"+
      "alter table public.order_items enable row level security;"+
      "alter table public.deliveries enable row level security;"+
      "alter table public.payments enable row level security;"+
      "create policy orders_shop_select on public.orders for select to authenticated using (shop_id in (select id from public.shop_profiles where user_id=public.get_my_user_id()) and (sales_channel is distinct from 'QUEUEGO_DELIVERY' or (rider_id is not null and status not in ('pending','accepted','searching_rider'))));"+
      "create policy orders_rider_select on public.orders for select to authenticated using (rider_id in (select id from public.rider_profiles where user_id=public.get_my_user_id()));"+
      "create policy deliveries_rider_select on public.deliveries for select to authenticated using (rider_id in (select id from public.rider_profiles where user_id=public.get_my_user_id()));"+
      "create policy order_items_shop_select on public.order_items for select to authenticated using (order_id in (select o.id from public.orders o join public.shop_profiles s on s.id=o.shop_id where s.user_id=public.get_my_user_id() and (o.sales_channel is distinct from 'QUEUEGO_DELIVERY' or (o.rider_id is not null and o.status not in ('pending','accepted','searching_rider')))));"+
      "create policy deliveries_shop_select on public.deliveries for select to authenticated using (order_id in (select o.id from public.orders o join public.shop_profiles s on s.id=o.shop_id where s.user_id=public.get_my_user_id() and (o.sales_channel is distinct from 'QUEUEGO_DELIVERY' or (o.rider_id is not null and o.status not in ('pending','accepted','searching_rider')))));"+
      "create policy payments_shop_select on public.payments for select to authenticated using (order_id in (select o.id from public.orders o join public.shop_profiles s on s.id=o.shop_id where s.user_id=public.get_my_user_id() and (o.sales_channel is distinct from 'QUEUEGO_DELIVERY' or (o.rider_id is not null and o.status not in ('pending','accepted','searching_rider')))));"+
      "grant usage on schema public,auth to authenticated,anon,service_role;"+
      "grant select on public.shop_profiles,public.rider_profiles,public.orders,public.order_items,public.deliveries,public.payments to authenticated;"+
      "grant select on public.notifications,public.audit_logs to service_role;"+
      "grant update on public.orders,public.payments,public.deliveries to service_role;"
    );

    const gpSnapshotMigration=read('supabase/migrations/20261201042500_queuego_delivery_gp_snapshot.sql');
    ok(gpSnapshotMigration.includes("new.sales_channel='QUEUEGO_DELIVERY'") &&
       gpSnapshotMigration.includes('effective_gp_rate_at') &&
       gpSnapshotMigration.includes('gp_amount') &&
       gpSnapshotMigration.includes('100+v_rate'),
       'QueueGo Delivery snapshots effective GP per order without touching POS storefront orders');
    await db.exec(gpSnapshotMigration);

    const transitionSource=read('QueueGo-Rider-Shop-Arrival-Notifications.sql');
    await db.exec(fn(transitionSource,'qg_v22_order_transition_guard'));
    await db.exec("create trigger qg_v22_order_transition_guard before update on public.orders for each row execute function public.qg_v22_order_transition_guard();");

    const cashOrderGuardSource=read('tests/fixtures/cash-order-guard-prod-snapshot-20261121.sql');
    const cashDependentGuardSource=read('tests/fixtures/cash-dependent-guards-prod-snapshot-20261121.sql');
    await db.exec(fn(cashOrderGuardSource,'queuego_guard_cash_order'));
    await db.exec(fn(cashDependentGuardSource,'queuego_guard_cash_payment'));
    await db.exec(fn(cashDependentGuardSource,'queuego_guard_cash_delivery'));
    await db.exec("create trigger zz_queuego_cash_order_guard before update on public.orders for each row execute function public.queuego_guard_cash_order();");
    await db.exec("create trigger zz_queuego_cash_payment_guard before insert or update or delete on public.payments for each row execute function public.queuego_guard_cash_payment();");
    await db.exec("create trigger zz_queuego_cash_delivery_guard before insert or update or delete on public.deliveries for each row execute function public.queuego_guard_cash_delivery();");

    const migrationSource=read('supabase/migrations/20261130112200_shop_managed_delivery_memberships.sql');
    const riderRosterMigration=read('supabase/migrations/20261130172314_shop_rider_membership_roster_rpc.sql');
    const deliveryRlsMigration=read('supabase/migrations/20261130172400_shop_managed_delivery_detail_rls.sql');
    const membershipEpochMigration=read('supabase/migrations/20261201005000_shop_rider_membership_epoch_rls.sql');
    const assignmentIdentityMigration=read('supabase/migrations/20261201012000_shop_rider_assignment_identity_immutable.sql');
    const grossSubtotalGpMigration=read('supabase/migrations/20261212042000_queuego_delivery_gross_subtotal_gp.sql');
    const currentProfileMigration=read('supabase/migrations/20261221090000_shop_managed_current_profile_consistency.sql');
    const assignmentGpMigration=read('supabase/migrations/20261224070000_shop_managed_assignment_gp_gross_subtotal.sql');
    ok(migrationSource.includes('faec72ee314f12ef37a2c72005c44bc0') &&
       migrationSource.includes('cd73f6eec0a50bb8fd02fa2684ed685d') &&
       migrationSource.includes('034a0abb8a4743ae46325d1923022126'),
       'migration pins the reviewed cash guard source versions');
    ok(migrationSource.includes('qg_shop_delivery_settings') &&
       migrationSource.includes('qg_shop_update_delivery_settings') &&
       migrationSource.includes('guard_shop_free_delivery_policy'),
       'migration adds owner-scoped persistent free-delivery settings and assignment enforcement');
    const migrationForPglite=migrationSource.replace(/do \$cash_guard_preflight\$[\s\S]*?\$cash_guard_preflight\$;/i,'');
    await db.exec(migrationForPglite);
    await db.exec(riderRosterMigration);
    await db.exec(deliveryRlsMigration);
    await db.exec(membershipEpochMigration);
    await db.exec(currentProfileMigration);
    await db.exec(currentProfileMigration);
    await db.exec(assignmentGpMigration);
    const assignmentGpDefinition=(await db.query("select pg_get_functiondef('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::regprocedure) source")).rows[0].source;
    ok(assignmentGpDefinition.includes('10::numeric/100::numeric,2') && !assignmentGpDefinition.includes('10::numeric/110::numeric,2'),
      'merchant assignment validates the canonical 10% gross merchandise subtotal GP snapshot');
    ok(assignmentGpDefinition.includes("queuego_rule_numeric('merchant_rider.max_active_orders',null,now())") &&
       assignmentGpDefinition.includes('v_active_limit is not null and'),
       'merchant active-order capacity has no implicit business maximum; only an explicit owner rule caps it');
    const currentProfileRpcSignatures=[
      'public.qg_shop_invite_rider(text)',
      'public.qg_shop_rider_memberships()',
      'public.qg_shop_revoke_rider(uuid)',
      'public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)',
      'public.qg_shop_delivery_settings()',
      'public.qg_shop_update_delivery_settings(boolean,numeric,numeric)'
    ];
    for (const signature of currentProfileRpcSignatures) {
      const definition=(await db.query('select pg_get_functiondef($1::regprocedure) source',[signature])).rows[0].source;
      ok(definition.includes('order by current_profile.created_at desc nulls last,current_profile.id desc') && !definition.includes('order by sp.created_at,sp.id'),
        signature+' must select the current profile before checking whether it is active');
    }
    ok(assignmentIdentityMigration.includes('new.shop_id is distinct from old.shop_id') &&
       assignmentIdentityMigration.includes('new.customer_id is distinct from old.customer_id') &&
       assignmentIdentityMigration.includes('new.rider_id is distinct from old.rider_id') &&
       assignmentIdentityMigration.includes('before update of shop_id,customer_id,rider_id,delivery_assignment_source,rider_assigned_at,merchant_rider_membership_accepted_at'),
       'assignment identity migration freezes shop, customer and Rider ownership after merchant assignment');
    await db.exec(assignmentIdentityMigration);
    ok(grossSubtotalGpMigration.includes('38a122f7703552847a46f47b8d525ac2') &&
       grossSubtotalGpMigration.includes('2114a63a7764f5b248b574473a8f75b8') &&
       grossSubtotalGpMigration.includes('a394bccf0b423d1840dd2b7f97616ba7') &&
       grossSubtotalGpMigration.includes('pg_get_functiondef') &&
       grossSubtotalGpMigration.includes("v_new_expression text:='coalesce(v_order.subtotal,0)*10::numeric/100::numeric,2'"),
       'gross-subtotal GP migration locks known canonical GP states and patches only the assignment formula');
    // Normalize the pre-correction fixture to one canonical trigger and one
    // legacy delivery-only trigger, regardless of whether an earlier migration
    // in the isolated schema already installed the legacy trigger.
    await db.exec(fn(canonicalGpSource,'orders_set_gp'));
    await db.exec("revoke all on function public.orders_set_gp() from public,anon,authenticated; grant execute on function public.orders_set_gp() to service_role;");
    await db.exec(`
      drop trigger if exists qg_queuego_delivery_gp_snapshot on public.orders;
      create trigger orders_set_gp
      before insert or update on public.orders
      for each row execute function public.orders_set_gp();

      -- The pre-correction baseline also has the legacy delivery-only trigger.
      -- Model it explicitly so the forward migration can remove that exact trigger.
      create or replace function public.qg_queuego_delivery_gp_snapshot()
      returns trigger language plpgsql
      as $legacy$ begin return new; end $legacy$;
      drop trigger if exists qg_queuego_delivery_gp_snapshot on public.orders;
      create trigger qg_queuego_delivery_gp_snapshot
      before insert or update on public.orders
      for each row execute function public.qg_queuego_delivery_gp_snapshot();
    `);
    eq(await count("select count(*)::int n from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal and tgfoid='public.orders_set_gp()'::regprocedure"),1,
      'isolated baseline includes the existing canonical GP trigger');
    eq(await count("select count(*)::int n from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal and tgname='qg_queuego_delivery_gp_snapshot'"),1,
      'isolated baseline includes the legacy delivery-only GP trigger');

    await db.exec(grossSubtotalGpMigration);
    eq(await count("select count(*)::int n from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal and tgfoid='public.orders_set_gp()'::regprocedure"),1,
      'gross-subtotal GP retains exactly one canonical GP trigger');
    eq(await count("select count(*)::int n from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal and tgname='qg_queuego_delivery_gp_snapshot'"),0,
      'gross-subtotal GP removes the duplicate delivery-only trigger');

    await db.query("insert into public.users(id,auth_user_id,name,phone,role,status) values($1,$2,'Rider Three','0810000003','rider','active')",[id(6),id(106)]);
    await db.query("insert into public.rider_profiles(id,user_id,status,rider_name) values($1,$2,'active','Rider Three')",[id(23),id(6)]);
    await db.exec("create table qg_private.rider_dispatch_preferences(rider_id uuid primary key,bundle_enabled boolean not null default false);");
    await db.exec("create function qg_private.rider_work_allows(p_rider uuid,p_order uuid) returns boolean language sql stable security definer set search_path='' as $$ select p_rider <> '"+id(23)+"'::uuid $$;");
    const workPreferenceSource=read('supabase/migrations/20261023075430_rider_web_work_preferences.sql');
    await db.exec(fnSchema(workPreferenceSource,'qg_private','guard_rider_work_choice'));
    await db.exec("create trigger orders_rider_work_choice before update of rider_id on public.orders for each row execute function qg_private.guard_rider_work_choice()");

    const orderRows=[
      [31,'QT-SM-31',11,5,'shopping','food','searching_rider','unpaid',100,130,30,'Shop One','Customer A',15.01,103.01],
      [32,'QT-SM-32',11,5,'shopping','food','searching_rider','unpaid',200,220,20,'Shop One','Customer B',15.02,103.02],
      [33,'QT-SM-33',11,5,'shopping','food','searching_rider','unpaid',150,165,15,'Shop One','Customer C',15.03,103.03],
      [34,'QT-SM-34',12,5,'shopping','food','searching_rider','unpaid',100,125,25,'Shop Two','Customer D',15.04,103.04],
      [35,'QT-SM-35',11,5,'DINE_IN','food','searching_rider','unpaid',100,100,0,'Shop One','POS',15,103],
      [36,'QT-SM-36',11,5,'shopping','food','searching_rider','paid',100,130,30,'Shop One','Paid Customer',15,103]
    ];
    for(const o of orderRows){
      await db.query(
        "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,subtotal,total_amount,delivery_fee,pickup_address,pickup_latitude,pickup_longitude,delivery_address,delivery_latitude,delivery_longitude) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,15,103,$13,$14,103)",
        [id(o[0]),o[1],id(o[2]),id(o[3]),o[4],o[5],o[6],o[7],o[8],o[9],o[10],o[11],o[12],o[13]]
      );
      await db.query('update public.orders set sales_channel=$2 where id=$1',[id(o[0]),o[0]===35?'POS':'QUEUEGO_DELIVERY']);
    }
    for(const o of orderRows){
      const paymentStatus=o[0]===36?'paid':'pending';
      const paymentMethod=o[0]===36?'card':'cash';
      await db.query('insert into public.payments(order_id,status,amount,payment_method) values($1,$2,$3,$4)',
        [id(o[0]),paymentStatus,o[9],paymentMethod]);
      await db.query('insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,$2,$3)',
        [id(o[0]),'pending',o[10]]);
      await db.query('insert into public.queuego_cash_order_locks(order_id) values($1)',[id(o[0])]);
    }
    // Exercise a batch larger than the former 20-order UI cap. Each order keeps its own GP snapshot and delivery row.
    const batchOrderIds=Array.from({length:25},(_,index)=>id(100+index));
    for(let index=0;index<batchOrderIds.length;index++){
      const orderId=batchOrderIds[index];
      await db.query(
        "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,subtotal,total_amount,delivery_fee,pickup_address,pickup_latitude,pickup_longitude,delivery_address,delivery_latitude,delivery_longitude) values($1,$2,$3,$4,'shopping','food','searching_rider','unpaid',100,110,10,'Shop One',15,103,'Batch Customer',15,103)",
        [orderId,'QT-SM-BATCH-'+String(index+1).padStart(2,'0'),id(11),id(5)]
      );
      await db.query("update public.orders set sales_channel='QUEUEGO_DELIVERY' where id=$1",[orderId]);
      await db.query("insert into public.payments(order_id,status,amount,payment_method) values($1,'pending',110,'cash')",[orderId]);
      await db.query("insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',10)",[orderId]);
      await db.query("insert into public.queuego_cash_order_locks(order_id) values($1)",[orderId]);
    }
    const batchGpRows=(await db.query(
      'select gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=any($1::uuid[]) order by id',
      [batchOrderIds]
    )).rows;
    eq(batchGpRows.length,25,'all 25 batch orders receive an independent GP snapshot');
    eq(batchGpRows.map(row=>row.gp_rate),Array(25).fill(10),'each batch order snapshots the 10% gross-subtotal rate');
    eq(batchGpRows.map(row=>row.gp_amount),Array(25).fill(10),'each 100-baht gross-subtotal order records GP 10 independently');
    // Seed one historical order with an explicit non-10% GP snapshot.
    // Disable only the GP INSERT trigger for this synthetic fixture row; normal
    // order creation and all later UPDATE guards remain enabled and are exercised.
    await db.exec("alter table public.orders disable trigger orders_set_gp");
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,subtotal,total_amount,delivery_fee,pickup_address,pickup_latitude,pickup_longitude,delivery_address,delivery_latitude,delivery_longitude,sales_channel,gp_rate,gp_amount) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,15,103,$13,$14,103,'QUEUEGO_DELIVERY',$15,$16)",
      [id(9001),'QT-SM-GP',id(11),id(5),'shopping','food','searching_rider','unpaid',100,130,30,'Shop One','Customer GP',15.05,15,13.04]
    );
    await db.exec("alter table public.orders enable trigger orders_set_gp");
    const legacyGp=(await db.query(
      'select gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=$1',[id(9001)]
    )).rows[0];
    eq(legacyGp,{gp_rate:15,gp_amount:13.04},'legacy GP fixture preserves its explicit non-10% snapshot');
    await db.query("update public.orders set sales_channel='QUEUEGO_DELIVERY' where id=$1",[id(9001)]);
    await db.query("insert into public.payments(order_id,status,amount,payment_method) values($1,'pending',130,'cash')",[id(9001)]);
    await db.query("insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',30)",[id(9001)]);
    await db.query("insert into public.queuego_cash_order_locks(order_id) values($1)",[id(9001)]);

    await db.exec("insert into public.order_items(order_id,product_id) values('00000000-0000-4000-8000-000000000031','00000000-0000-4000-8000-000000000601'),('00000000-0000-4000-8000-000000000034','00000000-0000-4000-8000-000000000604');");

    const gpBefore=(await db.query(
      'select id,gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=any($1::uuid[]) order by id',
      [[id(31),id(32)]]
    )).rows;
    eq(gpBefore.map(x=>x.gp_rate),[10,10],'existing orders snapshot the configured 10% GP independently');
    eq(gpBefore.map(x=>x.gp_amount),[10,20],'GP is 10% of each gross merchandise subtotal, not a deferred batch aggregate');
    const ownerExampleGp=(await db.query("insert into public.orders(id,order_type,fulfillment_vertical,sales_channel,subtotal) values($1,'shopping','food','QUEUEGO_DELIVERY',150) returning gp_rate::float8 gp_rate,gp_amount::float8 gp_amount",[id(9902)])).rows[0];
    eq(ownerExampleGp,{gp_rate:10,gp_amount:15},'owner example: THB 150 merchandise subtotal produces THB 15 GP on that order');
    const posGp=(await db.query('select gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=$1',[id(35)])).rows[0];
    eq(posGp,{gp_rate:0,gp_amount:0},'canonical GP keeps DINE_IN/POS GP at zero without changing storefront pricing');

    await as(id(101));
    const invited=(await db.query('select public.qg_shop_invite_rider($1) result',['081-000-0001'])).rows[0].result;
    eq(invited.status,'pending','shop can invite an existing active Rider by phone');
    eq(invited.rider_id,id(21),'invite resolves the existing Rider profile');
    eq(await countPrivileged('select count(*)::int n from public.notifications where user_id=$1',[id(3)]),1,'Rider gets one invitation notification');
    const phoneReplay=(await db.query('select public.qg_shop_invite_rider($1) result',['+66 81 000 0001'])).rows[0].result;
    eq(phoneReplay.status,'pending','Thai +66 and local 0 phone formats resolve to the same existing Rider');
    eq(phoneReplay.replayed,true,'phone-format retry reuses the existing pending invitation');
    eq(await countPrivileged('select count(*)::int n from public.notifications where user_id=$1',[id(3)]),1,'phone-format retry does not duplicate the invitation notification');

    const shopRoster=(await db.query('select public.qg_shop_rider_memberships() result')).rows[0].result;
    eq(shopRoster.length,1,'shop roster is scoped to the current shop');
    eq(shopRoster[0].status,'pending','shop roster shows pending invitation');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(31)]),0,'shop cannot see unassigned QueueGo orders before Rider acceptance');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(31)]),0,'shop cannot see order items before Rider acceptance');

    await as(id(104));
    const wrongRiderInvites=(await db.query('select public.qg_rider_shop_invitations() result')).rows[0].result;
    eq(wrongRiderInvites.length,0,'uninvited Rider sees no invitation');
    const wrongRiderRoster=(await db.query('select public.qg_rider_shop_memberships() result')).rows[0].result;
    eq(wrongRiderRoster.length,0,'Rider roster RPC returns no other Rider memberships');
    await rejects(
      db.query('select public.qg_rider_shop_invitation_action($1,true)',[invited.membership_id]),
      /invitation unavailable/,
      'a different Rider cannot accept another Rider invitation'
    );

    await as(id(103));
    const riderInvites=(await db.query('select public.qg_rider_shop_invitations() result')).rows[0].result;
    eq(riderInvites.length,1,'invited Rider sees the pending shop invitation');
    const accepted=(await db.query('select public.qg_rider_shop_invitation_action($1,true) result',[invited.membership_id])).rows[0].result;
    eq(accepted.status,'accepted','Rider accepts invitation from the existing QueueGo account');
    const acceptedRoster=(await db.query('select public.qg_rider_shop_memberships() result')).rows[0].result;
    eq(acceptedRoster.length,1,'Rider roster RPC returns only the authenticated Rider membership');
    eq(acceptedRoster[0].shop_id,id(11),'Rider roster RPC returns the associated shop id');
    eq(acceptedRoster[0].shop_name,'Shop One','Rider roster RPC returns the shop display name without shop_profiles table access');
    eq(acceptedRoster[0].status,'accepted','Rider roster RPC returns the accepted membership state');
    const acceptedReplay=(await db.query('select public.qg_rider_shop_invitation_action($1,true) result',[invited.membership_id])).rows[0].result;
    eq(acceptedReplay.replayed,true,'same Rider acceptance can be safely retried');
    eq(await countPrivileged('select count(*)::int n from public.notifications where user_id=$1',[id(1)]),1,'shop receives one acceptance notification');
    await as(id(101));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(31)]),1,'accepted shop sees its own unassigned QueueGo order');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(31)]),1,'accepted shop sees only that order items');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(31)]),1,'accepted shop sees its delivery row');
    eq(await count('select count(*)::int n from public.payments where order_id=$1',[id(31)]),1,'accepted shop sees its pending payment row');

    // POS Delivery opt-in must be enforced by both RLS and the assignment RPC.
    await db.exec('reset role');
    await db.query('update public.shop_profiles set delivery_enabled=false where id=$1',[id(11)]);
    await as(id(101));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(31)]),0,'disabled shop cannot read unassigned QueueGo delivery orders');
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(305),id(21),[id(31)]]),
      /shop Delivery must be enabled/,
      'disabled shop cannot bypass the existing POS Delivery opt-in through the assignment RPC'
    );
    await db.exec('reset role');
    await db.query('update public.shop_profiles set delivery_enabled=true where id=$1',[id(11)]);
    await as(id(101));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(31)]),1,'shop order visibility returns only after POS Delivery is re-enabled');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(34)]),0,'accepted shop cannot read another shop unassigned order');


    const defaultPolicy=(await db.query('select public.qg_shop_delivery_settings() result')).rows[0].result;
    eq(defaultPolicy.enabled,false,'store-funded free delivery is opt-in by default');
    eq(Number(defaultPolicy.minimum_order_amount),0,'default minimum order threshold is zero');
    eq(defaultPolicy.max_subsidy_amount,null,'null subsidy cap means no configured cap');

    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],true)',[id(299),id(21),[id(33)]]),
      /merchant free delivery is disabled/,
      'free delivery cannot be selected before the shop enables its policy'
    );
    eq((await db.query('select status,rider_id from public.orders where id=$1',[id(33)])).rows[0],
      {status:'searching_rider',rider_id:null},
      'disabled free-delivery policy rejects without changing the order');

    const savedPolicy=(await db.query(
      'select public.qg_shop_update_delivery_settings($1,$2,$3) result',[true,100,30]
    )).rows[0].result;
    eq(savedPolicy.enabled,true,'shop owner can enable persistent store-funded free delivery');
    eq(Number(savedPolicy.minimum_order_amount),100,'shop owner can set a minimum order amount');
    eq(Number(savedPolicy.max_subsidy_amount),30,'shop owner can set a per-order subsidy cap');
    eq((await db.query("select current_setting('queuego.shop_delivery_settings_rpc',true) value")).rows[0].value,'','settings RPC clears its trusted context before returning');
    const reloadedPolicy=(await db.query('select public.qg_shop_delivery_settings() result')).rows[0].result;
    eq({enabled:reloadedPolicy.enabled,minimum_order_amount:Number(reloadedPolicy.minimum_order_amount),max_subsidy_amount:Number(reloadedPolicy.max_subsidy_amount)},
      {enabled:savedPolicy.enabled,minimum_order_amount:Number(savedPolicy.minimum_order_amount),max_subsidy_amount:Number(savedPolicy.max_subsidy_amount)},
      'saved free-delivery settings persist through the canonical read RPC');

    await rejects(
      db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[true,-1,30]),
      /invalid merchant free-delivery settings/,
      'negative minimum order amount is rejected'
    );
    await as(id(105));
    await rejects(
      db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[true,0,null]),
      /active shop login required/,
      'customer cannot update a shop free-delivery policy'
    );
    await as(id(101));
    await rejects(
      db.query('update public.shop_profiles set merchant_free_delivery_enabled=false where id=$1',[id(11)]),
      /permission denied/,
      'authenticated clients cannot mutate shop free-delivery settings outside the owner RPC'
    );
    await db.exec('reset role');
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,rider_delivery_payout,pickup_address,delivery_address) values($1,'QT-SM-MIN',$2,$3,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',50,60,10,10,'Shop One','Minimum Customer')",
      [id(9003),id(11),id(5)]
    );
    await db.query("insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',10)",[id(9003)]);
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,rider_delivery_payout,pickup_address,delivery_address) values($1,'QT-SM-CAP',$2,$3,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',150,190,40,40,'Shop One','Cap Customer')",
      [id(9004),id(11),id(5)]
    );
    await db.query("insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',40)",[id(9004)]);
    await as(id(101));
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],true)',[id(298),id(21),[id(9003)]]),
      /below the shop free-delivery minimum/,
      'free delivery enforces the persistent minimum on every order'
    );
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],true)',[id(297),id(21),[id(9004)]]),
      /exceeds the shop free-delivery cap/,
      'free delivery enforces the per-order subsidy ceiling'
    );
    eq(await count("select count(*)::int n from public.orders where id=any($1::uuid[]) and rider_id is null and status='searching_rider'",[[id(9003),id(9004)]]),
      2,'threshold and subsidy-cap rejection leave both orders unchanged');

    await as(id(102));
    const shopTwoInvite=(await db.query('select public.qg_shop_invite_rider($1) result',['0810000002'])).rows[0].result;
    eq(shopTwoInvite.status,'pending','second shop can invite its own existing Rider');
    await as(id(104));
    await db.query('select public.qg_rider_shop_invitation_action($1,true)',[shopTwoInvite.membership_id]);

    await as(id(102));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(34)]),1,'second shop sees its own unassigned QueueGo order after acceptance');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(34)]),1,'second shop sees only its own order item');

    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(301),id(22),[id(31)]]),
      /order unavailable/,
      'a shop cannot assign another shop order even when it has its own accepted Rider'
    );
    eq(await count('select count(*)::int n from public.orders where id=$1 and rider_id is not null',[id(31)]),0,'cross-shop rejection leaves the order unchanged');

    await as(id(101));
    const assigned=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],true) result',
      [id(302),id(21),[id(32),id(31)]]
    )).rows[0].result;
    eq(assigned.assigned_count,2,'shop can atomically batch assign two of its own orders');
    eq(assigned.assignment_source,'merchant','assignment is marked merchant-managed');
    eq(assigned.gp_accounting,'per_order_snapshot','existing per-order GP snapshots remain authoritative');
    eq((await db.query("select current_setting('queuego.shop_managed_delivery',true) value")).rows[0].value,'','assignment RPC clears its trusted context before returning');

    const order31=(await db.query(
      'select status,rider_id,delivery_assignment_source,delivery_fee::float8 delivery_fee,total_amount::float8 total_amount,rider_delivery_payout::float8 rider_delivery_payout,merchant_delivery_funded,merchant_delivery_subsidy_amount::float8 subsidy,gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=$1',
      [id(31)]
    )).rows[0];
    eq(order31.status,'rider_assigned','assigned order enters the existing Rider state machine');
    eq(order31.rider_id,id(21),'only the accepted Rider receives the assignment');
    eq(order31.delivery_assignment_source,'merchant','order records its assignment source');
    eq(order31.delivery_fee,0,'store-funded free delivery is zero to the customer');
    eq(order31.total_amount,100,'customer total removes only the delivery fee');
    eq(order31.rider_delivery_payout,30,'Rider payout preserves the original delivery fee');
    eq(order31.merchant_delivery_funded,true,'store-funded free delivery is snapshotted');
    eq(order31.subsidy,30,'subsidy is recorded on this order only');
    eq(order31.gp_rate,10,'per-order GP rate is unchanged');
    eq(order31.gp_amount,10,'per-order GP is 10% of this order gross merchandise subtotal');

    const order32=(await db.query(
      'select delivery_fee::float8 delivery_fee,total_amount::float8 total_amount,rider_delivery_payout::float8 rider_delivery_payout,merchant_delivery_subsidy_amount::float8 subsidy,gp_amount::float8 gp_amount from public.orders where id=$1',
      [id(32)]
    )).rows[0];
    eq(order32.delivery_fee,0,'second customer also sees zero delivery fee');
    eq(order32.total_amount,200,'second customer total is reduced by its own fee');
    eq(order32.rider_delivery_payout,20,'second Rider payout remains per order');
    eq(order32.subsidy,20,'second subsidy is not merged into an aggregate');
    eq(order32.gp_amount,20,'second GP snapshot remains independent at 10% of its subtotal');

    eq((await db.query('select amount::float8 from public.payments where order_id=$1',[id(31)])).rows[0].amount,100,'only pending payment amount is repriced');
    eq((await db.query('select delivery_fee::float8 from public.deliveries where order_id=$1',[id(31)])).rows[0].delivery_fee,0,'delivery record matches customer zero-fee snapshot');
    eq(await countPrivileged("select count(*)::int n from public.audit_logs where action='merchant_rider_assign_order'"),2,'one audit entry is written per order');
    eq(await countPrivileged("select count(*)::int n from public.notifications where user_id=$1 and type='order'",[id(3)]),2,'Rider gets one assignment notification per order');

    const replay=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],true) result',
      [id(302),id(21),[id(31),id(32)]]
    )).rows[0].result;
    eq(replay.replayed,true,'same request id and normalized payload is idempotent');
    eq(await countPrivileged("select count(*)::int n from public.audit_logs where action='merchant_rider_assign_order'"),2,'retry does not duplicate per-order audit');
    eq(await countPrivileged("select count(*)::int n from public.notifications where user_id=$1 and type='order'",[id(3)]),2,'retry does not duplicate notifications');

    const largeBatch=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],false) result',
      [id(700),id(21),batchOrderIds]
    )).rows[0].result;
    eq(largeBatch.assigned_count,25,'shop can assign a 25-order batch without a 20-order business cap');
    eq(await count(
      "select count(*)::int n from public.orders where id=any($1::uuid[]) and rider_id=$2 and delivery_assignment_source='merchant' and gp_rate=10 and gp_amount=10",
      [batchOrderIds,id(21)]
    ),25,'large batch preserves each order independent 10% GP snapshot');


    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(9002),id(21),[id(9001)]]),
      /per-order 10 percent GP snapshot/,
      'shop-managed assignment rejects an order without its own 10% GP snapshot'
    );
    eq((await db.query(
      'select status,rider_id,gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=$1',[id(9001)]
    )).rows[0],{
      status:'searching_rider',rider_id:null,gp_rate:15,gp_amount:13.04
    },'rejected non-10% order remains unassigned with its original GP snapshot');
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(302),id(21),[id(31),id(32)]]),
      /request id already in use/,
      'same request id cannot change the free-delivery decision'
    );

    await as(id(103));
    eq(await count('select count(*)::int n from public.orders'),27,'Rider RLS exposes only this Rider two original plus 25 batched shop orders');
    eq(await count('select count(*)::int n from public.shop_rider_memberships'),1,'Rider can read only its own shop membership');

    await as(id(104));
    eq(await count('select count(*)::int n from public.orders'),0,'unassigned Rider cannot read another Rider orders');
    eq(await count('select count(*)::int n from public.shop_rider_memberships'),1,'second Rider can read only its own membership');

    await as(id(102));
    eq(await count('select count(*)::int n from public.shop_rider_memberships'),1,'second shop cannot read first shop membership');
    eq(await count('select count(*)::int n from public.orders'),1,'second shop sees only its own order');

    await as(id(101));
    eq(await count('select count(*)::int n from public.shop_rider_memberships'),1,'first shop cannot read another shop membership');
    await rejects(
      db.query('insert into public.shop_rider_memberships(shop_id,rider_id,status) values($1,$2,$3)',[id(11),id(22),'accepted']),
      /permission denied/,
      'clients cannot write membership rows directly'
    );
    await rejects(
      db.query('update public.orders set rider_id=$1 where id=$2',[id(21),id(33)]),
      /permission denied/,
      'clients cannot bypass the assignment RPC'
    );

    ok(transitionSource.includes("current_setting('queuego.v22_transition',true) is distinct from 'rpc'"),
      'existing cash-order transition guard still requires the trusted RPC context');

    await as(id(101));
    const revoked=(await db.query('select public.qg_shop_revoke_rider($1) result',[id(21)])).rows[0].result;
    eq(revoked.status,'revoked','shop can revoke Rider access');
    await as(id(103));
    const revokedRoster=(await db.query('select public.qg_rider_shop_memberships() result')).rows[0].result;
    eq(revokedRoster[0].status,'revoked','Rider roster retains the revoked membership state');
    ok(Boolean(revokedRoster[0].last_revoked_at),'Rider roster preserves the revocation boundary for existing assigned work');
    eq(revoked.existing_assignments_retained,true,'already assigned work remains visible for safe completion');
    await db.exec('reset role');
    await db.query("select set_config('queuego.shop_managed_delivery','rpc',false)");
    await rejects(
      db.query(
        "insert into public.orders(id,shop_id,rider_id,status,delivery_assignment_source,rider_assigned_at) values($1,$2,$3,'rider_assigned','merchant',now()+interval '1 day')",
        [id(9002),id(11),id(21)]
      ),
      /shop Rider membership acceptance epoch is required/,
      'assignment trigger rejects a new merchant assignment while the membership is revoked, even with trusted context'
    );
    await db.query("select set_config('queuego.shop_managed_delivery','',false)");
    // Seed a stale row from a legacy/privileged path to prove the Rider RLS
    // policy still hides it after re-invitation. Disable only this new trigger
    // inside isolated PGlite; never disable it in a hosted database.
    await db.exec('alter table public.orders disable trigger orders_shop_rider_membership_epoch_insert_guard');
    await db.query(
      "insert into public.orders(id,shop_id,rider_id,status,delivery_assignment_source,rider_assigned_at,merchant_rider_membership_accepted_at) values($1,$2,$3,'rider_assigned','merchant',now()+interval '1 day',(select accepted_at from public.shop_rider_memberships where shop_id=$2 and rider_id=$3))",
      [id(9002),id(11),id(21)]
    );
    await db.exec('alter table public.orders enable trigger orders_shop_rider_membership_epoch_insert_guard');
    await db.query(
      "insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,$2,'assigned',0)",
      [id(9002),id(21)]
    );
    await as(id(103));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(9002)]),0,'Rider cannot read a merchant assignment created after the shop membership was revoked');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(9002)]),0,'Rider cannot read delivery address/details when the parent merchant order is hidden after revocation');
    eq(await count("select count(*)::int n from public.deliveries d join public.orders o on o.id=d.order_id where d.rider_id=$1 and o.delivery_assignment_source='merchant'",[id(21)]),27,'pre-revocation merchant deliveries remain visible for safe completion');
    await as(id(101));
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(303),id(21),[id(33)]]),
      /accepted shop Rider membership required/,
      'revoked Rider cannot receive new shop assignments'
    );
    await as(id(103));
    eq(await count('select count(*)::int n from public.orders'),27,'revocation does not strand any existing assigned shop orders');

    await as(id(101));
    const reinvited=(await db.query('select public.qg_shop_invite_rider($1) result',['0810000001'])).rows[0].result;
    eq(reinvited.status,'pending','revoked existing Rider can be invited again without a duplicate profile');
    await as(id(103));
    eq(await count('select count(*)::int n from public.orders'),27,'all pre-revocation assigned orders remain visible while a fresh invite is pending');
    await db.query('select public.qg_rider_shop_invitation_action($1,true)',[reinvited.membership_id]);
    await as(id(103));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(9002)]),0,'a stale assignment from the revoked membership epoch remains hidden after re-acceptance even with a future assignment timestamp');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(31)]),1,'pre-revocation assignments remain visible after re-acceptance');

    // A privileged stale-row repair must not rewrite the assignment timestamp,
    // source, or accepted epoch to make a revoked-gap assignment pass Rider RLS.
    await db.exec('reset role');
    await rejects(
      db.query("update public.orders set rider_assigned_at=now()-interval '1 day' where id=$1",[id(9002)]),
      /merchant assignment fields are immutable after assignment/,
      'a stale merchant assignment cannot be retimestamped into the pre-revocation visibility window'
    );
    await rejects(
      db.query("update public.orders set merchant_rider_membership_accepted_at=(select accepted_at from public.shop_rider_memberships where shop_id=$1 and rider_id=$2) where id=$3",[id(11),id(21),id(9002)]),
      /merchant assignment fields are immutable after assignment/,
      'a stale merchant assignment cannot be stamped with a later accepted membership epoch'
    );
    const shopRebindError=await db.query(
      "update public.orders set shop_id=$1 where id=$2",
      [id(12),id(9002)]
    ).then(()=>null,error=>error);
    ok(Boolean(shopRebindError),'a stale merchant assignment cannot be moved into another shop');
    ok(
      /(merchant assignment fields are immutable after assignment|shop-managed delivery snapshot requires authoritative RPC)/.test(String(shopRebindError?.message||'')),
      'cross-shop reassignment is rejected by the membership-epoch or existing cash-order guard; actual error: '+String(shopRebindError?.message||'no error')
    );
    const riderRebindError=await db.query(
      "update public.orders set rider_id=$1 where id=$2",
      [id(22),id(9002)]
    ).then(()=>null,error=>error);
    ok(Boolean(riderRebindError),'a stale merchant assignment cannot be moved to another Rider');
    ok(
      /merchant assignment fields are immutable after assignment/.test(String(riderRebindError?.message||'')),
      'Rider reassignment is rejected by the membership-epoch identity guard; actual error: '+String(riderRebindError?.message||'no error')
    );
    const customerRebindError=await db.query(
      "update public.orders set customer_id=$1 where id=$2",
      [id(7),id(9002)]
    ).then(()=>null,error=>error);
    ok(Boolean(customerRebindError),'a stale merchant assignment cannot be transferred to another customer');
    ok(
      /merchant assignment fields are immutable after assignment/.test(String(customerRebindError?.message||'')),
      'customer reassignment is rejected by the membership-epoch identity guard; actual error: '+String(customerRebindError?.message||'no error')
    );
    const sourceReclassifyError=await db.query(
      "update public.orders set delivery_assignment_source='central',merchant_rider_membership_accepted_at=null where id=$1",
      [id(9002)]
    ).then(()=>null,error=>error);
    ok(Boolean(sourceReclassifyError),'a stale merchant assignment cannot be reclassified into the central Rider visibility path');
    ok(
      /(merchant assignment fields are immutable after assignment|shop-managed delivery snapshot requires authoritative RPC)/.test(String(sourceReclassifyError?.message||'')),
      'source reclassification is rejected by the membership-epoch or existing cash-order guard; actual error: '+String(sourceReclassifyError?.message||'no error')
    );
    await as(id(103));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(9002)]),0,'blocked assignment rewrites leave the stale order hidden after re-acceptance');
    await as(id(101));
    const normal=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],false) result',
      [id(304),id(21),[id(33)]]
    )).rows[0].result;
    eq(normal.assigned_count,1,'reaccepted Rider can receive a new order');
    const normalOrder=(await db.query(
      'select delivery_fee::float8 delivery_fee,total_amount::float8 total_amount,merchant_delivery_funded,merchant_delivery_subsidy_amount::float8 subsidy,delivery_assignment_source from public.orders where id=$1',
      [id(33)]
    )).rows[0];
    eq(normalOrder.delivery_fee,15,'normal merchant delivery preserves storefront delivery pricing');
    eq(normalOrder.total_amount,165,'normal assignment does not reprice customer total');
    eq(normalOrder.merchant_delivery_funded,false,'normal assignment does not create a subsidy');
    eq(normalOrder.subsidy,0,'normal assignment has no store-funded subsidy');
    eq(normalOrder.delivery_assignment_source,'merchant','normal assignment is still marked merchant-managed');
    await as(id(103));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(33)]),1,'a new assignment stamped with the current membership epoch is visible after re-acceptance');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(9002)]),0,'the prior revoked-epoch assignment remains hidden beside new accepted-epoch work');
    await as(id(101));

    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],true)',[id(305),id(21),[id(36)]]),
      /before payment is settled/,
      'store-funded free delivery cannot rewrite a settled payment'
    );
    eq((await db.query('select delivery_fee::float8,total_amount::float8 from public.orders where id=$1',[id(36)])).rows[0],
      {delivery_fee:30,total_amount:130},
      'settled order remains unchanged after free-delivery rejection');

    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(306),id(21),[id(35)]]),
      /not eligible for shop-managed assignment/,
      'POS storefront orders are excluded from merchant delivery'
    );
    await db.exec('reset role');
    await db.query("update public.queuego_platform_rules set value='30'::jsonb where rule_key='merchant_rider.max_batch_orders'");
    await as(id(101));
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[
        id(307),id(21),Array.from({length:31},(_,i)=>id(500+i))
      ]),
      /batch exceeds configured limit/,
      'batch limit follows the configured platform rule rather than a hard-coded twenty'
    );
    await db.exec('reset role');
    await db.query("update public.queuego_platform_rules set value='500'::jsonb where rule_key='merchant_rider.max_batch_orders'");
    await as(id(101));
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(308),id(21),[id(33),id(33)]]),
      /unique and non-null/,
      'duplicate order ids are rejected'
    );

    await as(id(101));
    await rejects(
      db.query('insert into public.shop_rider_memberships(shop_id,rider_id,status) values($1,$2,$3)',[id(11),id(22),'accepted']),
      /permission denied/,
      'membership invitation and acceptance remain RPC-only'
    );
    await as(null);
    await rejects(
      db.query('select public.qg_shop_invite_rider($1)',['0810000001']),
      /active shop login required/,
      'sessionless invitation is denied'
    );
    await db.exec('reset role; set role anon');
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(309),id(21),[id(33)]]),
      /permission denied/,
      'anonymous assignment execution is denied'
    );
    // Seed the next synthetic batch as the fixture owner, never as anon.
    await db.exec('reset role');

    const riderWeb=read('rider/index.html');
    const start=riderWeb.indexOf('function riderEarning(o){');
    const end=riderWeb.indexOf('/* ---------- profile panel ---------- */',start);
    ok(start>=0&&end>start,'Rider Web earning function is present');
    const earningSource=riderWeb.slice(start,end);
    ok(earningSource.includes('o?.merchant_delivery_funded===true'),'Rider Web recognizes store-funded free delivery');
    ok(earningSource.includes('o?.rider_delivery_payout'),'Rider Web reads the preserved Rider payout');
    const riderEarning=vm.runInNewContext(earningSource+';riderEarning',{});
    eq(riderEarning({merchant_delivery_funded:true,rider_delivery_payout:30,delivery_fee:0}),30,
      'Rider Web earnings remain funded when customer delivery is free');
    eq(riderEarning({merchant_delivery_funded:false,rider_delivery_payout:null,delivery_fee:15}),15,
      'ordinary central Rider earnings preserve existing delivery fee behavior');

    const nativeApi=read('native-android/rider/src/main/java/com/queuego/rider/QueueGoApi.kt');
    ok(nativeApi.includes('deliveryFee = o.doubleOrNull("rider_delivery_payout") ?: o.doubleOrNull("delivery_fee")'),
      'existing Queue Rider Android app already reads per-order Rider payout without a new app');
    const batchIds=Array.from({length:25},(_,i)=>id(40+i));
    for(let i=0;i<batchIds.length;i++){
      await db.query(
        "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,pickup_address,pickup_latitude,pickup_longitude,delivery_address,delivery_latitude,delivery_longitude) values($1,$2,$3,$4,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,100,0,'Shop Two',15,103,'Batch Customer',15.1,103.1)",
        [batchIds[i],'QT-SM-B'+i,id(12),id(5)]
      );
      await db.query("insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',0)",[batchIds[i]]);
    }
    await db.exec('reset role');
    await db.query("update public.queuego_platform_rules set value='30'::jsonb where rule_key='merchant_rider.max_active_orders'");
    await as(id(102));
    const batch=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],false) result',
      [id(310),id(22),batchIds]
    )).rows[0].result;
    eq(batch.assigned_count,25,'existing Queue Rider accepts a configurable batch larger than twenty orders');
    await db.exec('reset role');
    const capacityIds=Array.from({length:6},(_,i)=>id(80+i));
    for(let i=0;i<capacityIds.length;i++){
      await db.query(
        "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,pickup_address,delivery_address) values($1,$2,$3,$4,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,100,0,'Shop Two','Capacity Customer')",
        [capacityIds[i],'QT-SM-C'+i,id(12),id(5)]
      );
      await db.query("insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',0)",[capacityIds[i]]);
    }
    await as(id(102));
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(312),id(22),capacityIds]),
      /configured active-order limit/,
      'active Rider queue capacity is configurable and enforced server-side'
    );
    await db.exec('reset role');
    // No Owner-configured active cap means the technical RPC chunk limit must
    // not become a business cap. Seed 501 already-active merchant assignments
    // for this rider, then prove one more order can be assigned in isolation.
    await db.query("delete from public.queuego_platform_rules where rule_key='merchant_rider.max_active_orders'");
    const activeFixtureIds=Array.from({length:501},(_,i)=>id(20001+i));
    for(let offset=0;offset<activeFixtureIds.length;offset+=25){
      const chunk=activeFixtureIds.slice(offset,offset+25);
      for(let i=0;i<chunk.length;i++){
        await db.query(
          "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,pickup_address,delivery_address) values($1,$2,$3,$4,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,100,0,'Shop Two','Capacity Fixture')",
          [chunk[i],'QT-SM-ACTIVE-'+(offset+i+1),'00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000005']
        );
        await db.query(
          "insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',0)",
          [chunk[i]]
        );
      }
      await as('00000000-0000-4000-8000-000000000102');
      const assigned=(await db.query(
        'select public.qg_shop_assign_orders($1,$2,$3::uuid[],false) result',
        [id(50000+Math.floor(offset/25)), '00000000-0000-4000-8000-000000000022', chunk]
      )).rows[0].result;
      eq(assigned.assigned_count,chunk.length,
        '501-order fixture is established through the canonical assignment RPC without bypassing membership epoch guards');
      await db.exec('reset role');
    }
    const beyondDefaultCap=id(21000);
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,pickup_address,delivery_address) values($1,'QT-SM-BEYOND-500',$2,$3,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,100,0,'Shop Two','Capacity Customer')",
      [beyondDefaultCap,id(12),id(5)]
    );
    await db.query("insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',0)",[beyondDefaultCap]);
    await as(id(102));
    const beyondCapacity=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],false) result',
      [id(313),id(22),[beyondDefaultCap]]
    )).rows[0].result;
    eq(beyondCapacity.assigned_count,1,
      'without an Owner capacity rule, assignment succeeds after 501 existing active orders');

    await db.exec('reset role');
    await db.query("update public.queuego_platform_rules set value='500'::jsonb where rule_key='merchant_rider.max_active_orders'");
    await db.query(
      "insert into public.shop_rider_memberships(id,shop_id,rider_id,status,accepted_at,revoked_at,last_revoked_at) values($1,$2,$3,'revoked',now()-interval '1 day',now(),now())",
      [id(902),id(11),id(22)]
    );
    // Simulate a stale row left by a legacy/privileged writer; the active
    // assignment trigger is tested separately above and remains enabled in app paths.
    await db.exec('alter table public.orders disable trigger orders_shop_rider_membership_epoch_insert_guard');
    await db.query(
      "insert into public.orders(id,order_number,shop_id,rider_id,customer_id,order_type,fulfillment_vertical,status,subtotal,total_amount,delivery_fee,delivery_assignment_source,merchant_rider_membership_accepted_at) values($1,'QT-SM-FORBIDDEN',$2,$3,$4,'shopping','food','rider_assigned',100,100,0,'merchant',(select accepted_at from public.shop_rider_memberships where shop_id=$2 and rider_id=$3))",
      [id(37),id(11),id(22),id(5)]
    );
    await db.exec('alter table public.orders enable trigger orders_shop_rider_membership_epoch_insert_guard');
    await db.query("select set_config('queuego.shop_managed_delivery','',false)");
    await db.query(
      "insert into public.orders(id,order_number,shop_id,rider_id,customer_id,order_type,fulfillment_vertical,status,subtotal,total_amount,delivery_fee,delivery_assignment_source) values($1,'QT-SM-CENTRAL',$2,$3,$4,'shopping','food','rider_assigned',100,100,0,'central')",
      [id(38),id(11),id(22),id(5)]
    );
    await db.query(
      "insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,$2,'assigned',0)",
      [id(38),id(22)]
    );
    await as(id(104));
    eq(await count('select count(*)::int n from public.orders'),528,'Rider RLS exposes all 527 own merchant assignments (501 capacity fixtures + 1 beyond-default + 25 existing) plus the existing central assignment');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(38)]),1,'central Rider delivery details remain visible through the parent-order policy');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(37)]),0,'Rider cannot read a merchant order from a shop where the membership is revoked');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(38)]),1,'existing central Rider assignments remain visible without merchant membership');

    await as(id(102));
    const riderThreeInvite=(await db.query('select public.qg_shop_invite_rider($1) result',['0810000003'])).rows[0].result;
    eq(riderThreeInvite.status,'pending','shop can invite a third existing Rider account');
    await as(id(106));
    await db.query('select public.qg_rider_shop_invitation_action($1,true)',[riderThreeInvite.membership_id]);
    await db.exec('reset role');
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,pickup_address,delivery_address) values($1,'QT-SM-WORK-PREF',$2,$3,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,110,10,'Shop Two','Customer')",
      [id(39),id(12),id(5)]
    );
    await db.query(
      "insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',10)",
      [id(39)]
    );
    await as(id(102));
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(311),id(23),[id(39)]]),
      /rider has not selected this service/,
      'existing Rider work-preference guard still blocks a service the Rider has not enabled'
    );
    eq((await db.query('select status,rider_id from public.orders where id=$1',[id(39)])).rows[0],
      {status:'searching_rider',rider_id:null},
      'work-preference rejection rolls back the assignment atomically');

    // Exercise the current-profile selector with TWO active shops owned by
    // the SAME authenticated Merchant. The earlier fixture's two shops belong
    // to different users and therefore cannot catch an oldest-vs-newest bug.
    await db.exec('reset role');
    await db.exec(
      "insert into public.shop_profiles(id,user_id,shop_name,phone,public_category,status,archived_at,created_at) "+
      "values('"+id(13)+"','"+id(1)+"','Shop One Newest','0800000013','food','active',null,'2099-01-01T00:00:00Z')"
    );
    await as(id(101));
    const olderShopMembershipCountBefore=await count(
      "select count(*)::int n from public.shop_rider_memberships where shop_id=$1 and rider_id=$2",
      [id(11),id(22)]
    );
    const newestShopInvite=(await db.query(
      "select public.qg_shop_invite_rider($1) result",["0810000002"]
    )).rows[0].result;
    eq(newestShopInvite.status,"pending",
      "multi-profile Merchant can invite an existing Rider through the newest active shop");
    eq(await count(
      "select count(*)::int n from public.shop_rider_memberships where shop_id=$1 and rider_id=$2 and status='pending'",
      [id(13),id(22)]
    ),1,"invitation RPC resolves the newest active shop owned by the authenticated Merchant");
    const newestShopRoster=(await db.query(
      "select public.qg_shop_rider_memberships() result"
    )).rows[0].result;
    eq(newestShopRoster.length,1,"multi-profile Merchant roster is scoped to the newest active shop");
    const newestShopMembership=(await db.query(
      "select id from public.shop_rider_memberships where shop_id=$1 and rider_id=$2 and status='pending'",
      [id(13),id(22)]
    )).rows[0].id;
    eq(newestShopRoster[0].membership_id,newestShopMembership,
      "roster RPC returns the membership created under the newest active shop");
    eq(newestShopRoster[0].rider_id,id(22),
      "roster RPC returns the invited Rider from the newest active shop");
    const newestShopDefaults=(await db.query(
      "select public.qg_shop_delivery_settings() result"
    )).rows[0].result;
    eq(newestShopDefaults.enabled,false,
      "delivery settings read resolves the newest active shop, not the older profile");
    const newestShopSaved=(await db.query(
      "select public.qg_shop_update_delivery_settings($1,$2,$3) result",[true,150,40]
    )).rows[0].result;
    eq(newestShopSaved.enabled,true,
      "delivery settings update resolves the newest active shop");
    eq(Number(newestShopSaved.minimum_order_amount),150,
      "newest-shop settings update persists its own minimum order");
    eq(Number(newestShopSaved.max_subsidy_amount),40,
      "newest-shop settings update persists its own per-order subsidy cap");
    const newestShopStoredSettings=(await db.query(
      "select merchant_free_delivery_enabled,merchant_free_delivery_minimum,merchant_free_delivery_max_subsidy "+
      "from public.shop_profiles where id=$1",[id(13)]
    )).rows[0];
    eq({
      merchant_free_delivery_enabled:newestShopStoredSettings.merchant_free_delivery_enabled,
      merchant_free_delivery_minimum:Number(newestShopStoredSettings.merchant_free_delivery_minimum),
      merchant_free_delivery_max_subsidy:Number(newestShopStoredSettings.merchant_free_delivery_max_subsidy)
    },{
      merchant_free_delivery_enabled:true,
      merchant_free_delivery_minimum:150,
      merchant_free_delivery_max_subsidy:40
    },"settings update writes only the newest selected shop profile");
    const newestShopRevoked=(await db.query(
      "select public.qg_shop_revoke_rider($1) result",[newestShopInvite.rider_id]
    )).rows[0].result;
    eq(newestShopRevoked.status,"revoked",
      "revocation RPC resolves the same newest active shop");
    eq(await count(
      "select count(*)::int n from public.shop_rider_memberships where shop_id=$1 and rider_id=$2 and status='revoked'",
      [id(13),id(22)]
    ),1,"revocation affects the newest shop membership without touching the older shop");
    eq(await count(
      "select count(*)::int n from public.shop_rider_memberships where shop_id=$1 and rider_id=$2",
      [id(11),id(22)]
    ),olderShopMembershipCountBefore,"multi-profile operations leave the older shop membership unchanged");

    await db.exec('reset role');
    await db.query(
      "insert into public.shop_profiles(id,user_id,shop_name,public_category,status,created_at) "+
      "values($1,$2,'Newer pending shop','food','pending','2099-01-02T00:00:00Z')",
      [id(14),id(1)]
    );
    await as(id(101));
    await rejects(
      db.query('select public.qg_shop_delivery_settings()'),
      /active shop login required/,
      'a current pending profile blocks self-delivery for the older active shop'
    );
    await rejects(
      db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[false,0,0]),
      /active shop login required/,
      'the pending profile also prevents settings writes against an older active profile'
    );
    await db.exec('reset role');
    await db.query("update public.shop_profiles set created_at='2099-01-01T00:00:00Z' where id=$1",[id(11)]);
    await db.query('update public.shop_profiles set archived_at=now() where id=$1',[id(14)]);
    await as(id(101));
    const tiedShop=(await db.query('select public.qg_shop_delivery_settings() result')).rows[0].result;
    eq(tiedShop.shop_id,id(13),
      'archived profiles are skipped and equal creation timestamps select the highest shop ID');

    console.log(JSON.stringify({
      checks,
      failures:0,
      scope:'isolated shop/rider membership and detail-row RLS, invite/accept/revoke, 25-order configurable batch and active capacity, cash-guard integration, central-flow preservation, store-funded free-delivery snapshots, existing Rider payout, per-order GP and receipt idempotency'
    }));
  }finally{
    await db.close();
  }
})().catch(error=>{
  console.error(error);
  process.exitCode=1;
});
