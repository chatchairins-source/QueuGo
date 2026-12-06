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

(async()=>{
  const db=new PGlite();
  let checks=0;
  const eq=(a,b,message)=>{assert.deepEqual(a,b,message);checks++};
  const ok=(v,message)=>{assert.ok(v,message);checks++};
  const rejects=async(p,pattern,message)=>{
    let error=null;
    try { await p; } catch (caught) { error=caught; }
    assert.ok(error,message+': expected rejection');
    if(pattern) assert.match(String(error.message||error),pattern,message+': '+String(error.message||error));
    checks++;
  };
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
  const rowPrivileged=async(sql,params=[])=>{
    await db.exec('begin');
    try {
      await db.exec('set local role service_role');
      const row=(await db.query(sql,params)).rows[0];
      await db.exec('commit');
      return row;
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
      "create table qg_private.rider_dispatch_preferences(rider_id uuid primary key,bundle_enabled boolean not null default false,services text[]);",
      "create function qg_private.ride_owner_authorized(p_rider uuid) returns boolean language sql stable security definer set search_path='' as $$ select false $$;",
      "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;",
      "create table public.users(id uuid primary key,auth_user_id uuid unique,name text,phone text,role text,status text);",
      "create table public.shop_profiles(id uuid primary key,user_id uuid,shop_name text,phone text,public_category text,status text,delivery_enabled boolean not null default true,address text default 'Synthetic shop address',latitude double precision default 15,longitude double precision default 103,archived_at timestamptz,created_at timestamptz default now(),updated_at timestamptz default now());",
      "create table public.rider_profiles(id uuid primary key,user_id uuid,status text,rider_name text,updated_at timestamptz default now(),metadata jsonb default '{}'::jsonb);",
      "create table public.orders(id uuid primary key,order_number text,shop_id uuid,rider_id uuid,customer_id uuid,order_type text,fulfillment_vertical text default 'food',status text,market_order_id uuid,route_bundle_id uuid,route_bundle_sequence integer,bundle_original_delivery_fee numeric,bundle_customer_savings numeric,bundle_rider_extra_fee numeric,bundle_detour_km numeric,bundle_added_minutes integer,bundle_route_sequence text,sales_channel text,payment_status text,subtotal numeric,total_amount numeric,delivery_fee numeric,rider_delivery_payout numeric,gp_rate numeric,gp_amount numeric,merchant_accepted_at timestamptz,rider_assigned_at timestamptz,rider_search_started_at timestamptz,rider_arrived_shop_at timestamptz,note text,pickup_address text,pickup_latitude double precision,pickup_longitude double precision,delivery_address text,delivery_latitude double precision,delivery_longitude double precision,created_by uuid,created_at timestamptz default now(),updated_at timestamptz default now());",
      "create table public.order_items(order_id uuid,product_id uuid,item_type text,item_name text,description text,quantity integer,unit_price numeric,total_price numeric);",
      "create table public.products(id uuid primary key,shop_id uuid,name text,description text,price numeric,delivery_price numeric,available boolean,delivery_available boolean);",
      "create table public.shop_open_states(shop_id uuid,is_open boolean,resume_at timestamptz);",
      "create table public.payments(order_id uuid primary key,status text,amount numeric,payer_id uuid,payment_method text,note text,paid_at timestamptz,transaction_reference text,updated_at timestamptz default now());",
      "create table public.deliveries(order_id uuid primary key,rider_id uuid,status text,distance_km numeric,pickup_address text,pickup_latitude double precision,pickup_longitude double precision,delivery_address text,delivery_latitude double precision,delivery_longitude double precision,delivery_fee numeric,note text,updated_at timestamptz default now());",
      // Mirror the existing Production dispatch-offer table required by the new atomic cleanup trigger.
      "create table public.qg_rider_order_offers(order_id uuid primary key references public.orders(id) on delete cascade,rider_id uuid not null references public.rider_profiles(id) on delete cascade,offered_at timestamptz not null default now(),expires_at timestamptz not null,attempt integer not null default 1,constraint qg_rider_order_offers_expiry check(expires_at>offered_at));",
      "create index qg_rider_order_offers_rider_exp_idx on public.qg_rider_order_offers(rider_id,expires_at);",
      "create table public.qg_rider_offer_history(id bigserial primary key,order_id uuid not null references public.orders(id) on delete cascade,rider_id uuid not null references public.rider_profiles(id) on delete cascade,offered_at timestamptz not null,resolved_at timestamptz not null,outcome text not null check(outcome in ('declined','expired','accepted')),attempt integer not null);",
      "alter table public.qg_rider_order_offers enable row level security;",
      "revoke all on public.qg_rider_order_offers from public,anon,authenticated;",
      "grant select on public.qg_rider_order_offers to service_role;",
      "create table public.notifications(user_id uuid,title text,message text,type text,reference_id uuid);",
      "create table public.audit_logs(user_id uuid,action text,entity_type text,entity_id uuid,description text,metadata jsonb);",
      "create table public.qg_merchant_action_receipts(request_id uuid primary key,user_id uuid,kind text,payload jsonb,result jsonb,created_at timestamptz default now());",
      "alter table public.qg_merchant_action_receipts enable row level security;",
      "revoke all on public.qg_merchant_action_receipts from public,anon,authenticated;",
      "create table public.queuego_cash_order_locks(order_id uuid primary key);",
      "create sequence public.qg_test_order_number_seq;",
      "create function public.qg_next_order_number() returns text language sql volatile as $$ select 'QT-TEST-'||lpad(nextval('public.qg_test_order_number_seq')::text,6,'0') $$;",
      "create function public.get_my_user_id() returns uuid language sql stable security definer set search_path=public as $$ select id from public.users where auth_user_id=auth.uid() and status='active' limit 1 $$;",
      "create function public.get_my_role() returns text language sql stable security definer set search_path=public as $$ select role from public.users where auth_user_id=auth.uid() and status='active' limit 1 $$;",
      "create function public.is_active_admin() returns boolean language sql stable security definer set search_path=public as $$ select coalesce(public.get_my_role()='admin',false) $$;",
      "create table public.queuego_platform_rules(rule_key text primary key,value jsonb);",
      "create table if not exists public.shop_gp_rates(shop_user_id uuid,rate_percent numeric,promo_until date,note text,updated_at timestamptz,updated_by uuid);",
      "create table if not exists public.system_settings(key text primary key,value jsonb,updated_at timestamptz,updated_by uuid);",
      "create function public.queuego_rule_numeric(p_key text,p_default numeric,p_at timestamptz) returns numeric language sql stable as $qg$ select coalesce((select (value #>> '{}')::numeric from public.queuego_platform_rules where rule_key=p_key),p_default) $qg$;",
      "create function public.queuego_feature_enabled(p_key text,p_at timestamptz) returns boolean language sql stable as $qg$ select true $qg$;",
      "create function public.queuego_assert_service_route(p_pickup_lat double precision,p_pickup_lng double precision,p_delivery_lat double precision,p_delivery_lng double precision,p_vertical text default 'delivery') returns numeric language plpgsql stable security definer set search_path=public,pg_temp as $qg$ begin if p_delivery_lat is null or p_delivery_lng is null or abs(p_delivery_lat)>90 or abs(p_delivery_lng)>180 then raise exception 'outside service area'; end if; return 5.0; end $qg$;",
      "insert into public.queuego_platform_rules(rule_key,value) values('merchant_rider.max_batch_orders','30'::jsonb),('merchant_rider.max_active_orders','30'::jsonb);",
      "insert into public.users(id,auth_user_id,name,phone,role,status) values"+
        "($1,$2,'Shop One','0800000001','shop','active'),"+
        "($3,$4,'Shop Two','0800000002','shop','active'),"+
        "($5,$6,'Rider One','+66 81 000 0001','rider','active'),"+
        "($7,$8,'Rider Two','0810000002','rider','active'),"+
        "($9,$10,'Customer One','0820000001','customer','active'),($11,$12,'Customer Two','0830000002','customer','active'),"+
        "($13,$14,'Checkout Customer','0840000008','customer','active'),($15,$16,'Checkout Rider','0810000004','rider','active'),"+
        "($17,$18,'Stale Quote Customer','0850000010','customer','active'),($19,$20,'Below Minimum Customer','0860000011','customer','active');"
    ];
    await db.exec(bootstrap.slice(0,-1).join('\n'));
    await db.query(bootstrap[bootstrap.length-1],[
      id(1),id(101),id(2),id(102),id(3),id(103),id(4),id(104),id(5),id(105),id(7),id(107),id(8),id(108),id(9),id(109),id(10),id(110),id(11),id(111)
    ]);
    await db.exec(
      "insert into public.shop_profiles(id,user_id,shop_name,phone,public_category,status,archived_at,created_at) values"+
      "('"+id(11)+"','"+id(1)+"','Shop One','0800000001','food','active',null,'2026-12-01T00:00:00Z'),"+
      "('"+id(12)+"','"+id(2)+"','Shop Two','0800000002','food','active',null,'2026-12-01T00:00:00Z');"+
      "insert into public.rider_profiles(id,user_id,status,rider_name) values"+
      "('"+id(21)+"','"+id(3)+"','active','Rider One'),"+
      "('"+id(22)+"','"+id(4)+"','active','Rider Two'),"+
      "('"+id(24)+"','"+id(9)+"','active','Checkout Rider');"+
      "alter table public.orders enable row level security;"+
      "alter table public.order_items enable row level security;"+
      "alter table public.deliveries enable row level security;"+
      "alter table public.payments enable row level security;"+
      "alter table public.notifications enable row level security;"+
      "create policy notifications_select_own on public.notifications for select to authenticated using (user_id=public.get_my_user_id());"+
      "grant select on public.notifications to authenticated;"+
      "create policy orders_shop_select on public.orders for select to authenticated using (shop_id in (select id from public.shop_profiles where user_id=public.get_my_user_id()) and (sales_channel is distinct from 'QUEUEGO_DELIVERY' or (rider_id is not null and status not in ('pending','accepted','searching_rider'))));"+
      "create policy orders_rider_select on public.orders for select to authenticated using (rider_id in (select id from public.rider_profiles where user_id=public.get_my_user_id()));"+
      // Match the current Production Rider detail policies before the forward hardening migration.
      "create policy deliveries_rider_select on public.deliveries for select to authenticated using (rider_id in (select id from public.rider_profiles where user_id=public.get_my_user_id()));"+
      "create policy order_items_rider_select on public.order_items for select to authenticated using (exists (select 1 from public.orders o join public.rider_profiles r on r.id=o.rider_id where o.id=order_items.order_id and r.user_id=public.get_my_user_id()));"+
      "create policy order_items_shop_select on public.order_items for select to authenticated using (order_id in (select o.id from public.orders o join public.shop_profiles s on s.id=o.shop_id where s.user_id=public.get_my_user_id() and (o.sales_channel is distinct from 'QUEUEGO_DELIVERY' or (o.rider_id is not null and o.status not in ('pending','accepted','searching_rider')))));"+
      "create policy deliveries_shop_select on public.deliveries for select to authenticated using (order_id in (select o.id from public.orders o join public.shop_profiles s on s.id=o.shop_id where s.user_id=public.get_my_user_id() and (o.sales_channel is distinct from 'QUEUEGO_DELIVERY' or (o.rider_id is not null and o.status not in ('pending','accepted','searching_rider')))));"+
      "create policy payments_shop_select on public.payments for select to authenticated using (order_id in (select o.id from public.orders o join public.shop_profiles s on s.id=o.shop_id where s.user_id=public.get_my_user_id() and (o.sales_channel is distinct from 'QUEUEGO_DELIVERY' or (o.rider_id is not null and o.status not in ('pending','accepted','searching_rider')))));"+
      "grant usage on schema public,auth to authenticated,anon,service_role;"+
      "grant select on public.shop_profiles,public.rider_profiles,public.orders,public.order_items,public.deliveries,public.payments to authenticated;"+
      "grant select on public.notifications,public.audit_logs,public.orders,public.payments,public.deliveries to service_role;"+
      "grant update on public.orders,public.payments,public.deliveries to service_role;"
    );

    await db.exec(
      "insert into public.products(id,shop_id,name,description,price,delivery_price,available,delivery_available) values"+
      "('"+id(601)+"','"+id(11)+"','Food 100','Quote fixture',100,100,true,true),"+
      "('"+id(602)+"','"+id(11)+"','Food 50','Quote fixture',50,50,true,true),"+
      "('"+id(604)+"','"+id(12)+"','Other Shop Food','Quote fixture',100,100,true,true);"
    );

    // Model the already-deployed Production GP trigger, not a second QueueGo Delivery trigger.
    // The existing orders_set_gp_trg owns GP snapshots for delivery, POS and passenger-ride rows.
    const productionGpSource=read('supabase/migrations/20261017113000_passenger_ride_production_enable.sql');
    const ordersSetGp=fn(productionGpSource,'orders_set_gp');
    ok(ordersSetGp.includes("new.fulfillment_vertical='ride'") &&
       ordersSetGp.includes('public.effective_gp_rate_at') &&
       ordersSetGp.includes('old.gp_amount/old.subtotal'),
       'the canonical Production orders_set_gp trigger preserves ride exclusion and historical GP proportions');
    await db.exec("create or replace function public.effective_gp_rate_at(p_shop_profile_id uuid,p_at timestamptz default now()) returns numeric language sql stable security definer set search_path to 'public','pg_temp' as $qg$ select 0::numeric $qg$;");
    await db.exec(ordersSetGp);
    await db.exec("drop trigger if exists orders_set_gp_trg on public.orders; create trigger orders_set_gp_trg before insert or update on public.orders for each row execute function public.orders_set_gp();");
    await db.exec("revoke all on function public.orders_set_gp() from public,anon,authenticated; grant execute on function public.orders_set_gp() to service_role;");
    eq(await count("select count(*)::int n from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal and tgfoid='public.orders_set_gp()'::regprocedure"),1,
      'exactly one canonical orders_set_gp trigger owns per-order GP snapshots');
    eq(await count("select count(*)::int n from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal and tgname='qg_queuego_delivery_gp_snapshot'"),0,
      'shop-managed delivery does not install a duplicate GP trigger');
    const rideGp=(await db.query(
      "insert into public.orders(id,order_type,fulfillment_vertical,subtotal) values($1,'shopping','ride',100) returning gp_rate::float8 gp_rate,gp_amount::float8 gp_amount",
      [id(8999)]
    )).rows[0];
    eq(rideGp,{gp_rate:0,gp_amount:0},'existing GP trigger continues to exclude passenger rides');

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
    const centralOfferCleanupMigration=read('supabase/migrations/20261201050000_shop_managed_assignment_clears_central_offers.sql');
    const centralOfferNotificationCleanupMigration=read('supabase/migrations/20261201104640_shop_managed_assignment_clears_stale_central_offer_notifications.sql');
    const rosterCapacityMigration=read('supabase/migrations/20261201053000_shop_rider_roster_capacity.sql');
    const riderCapacityMigration=read('supabase/migrations/20261201060530_shop_rider_capacity_read_rpc.sql');
    const fixedQueueGoGpMigration=read('supabase/migrations/20261201054500_queuego_delivery_fixed_ten_percent_gp.sql');
    const grossSubtotalGpMigration=read('supabase/migrations/20261201063553_queuego_delivery_gross_subtotal_gp.sql');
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
     const cashGuardHash=(await db.query("select md5(pg_get_functiondef('public.queuego_guard_cash_order()'::regprocedure)) hash")).rows[0].hash;
     console.log('SHOP_MANAGED_CASH_GUARD_HASH '+cashGuardHash);
    await db.exec(riderRosterMigration);
    await db.exec(deliveryRlsMigration);
    await db.exec(membershipEpochMigration);
    ok(assignmentIdentityMigration.includes('new.shop_id is distinct from old.shop_id') &&
       assignmentIdentityMigration.includes('new.customer_id is distinct from old.customer_id') &&
       assignmentIdentityMigration.includes('new.rider_id is distinct from old.rider_id') &&
       assignmentIdentityMigration.includes('before update of shop_id,customer_id,rider_id,delivery_assignment_source,rider_assigned_at,merchant_rider_membership_accepted_at'),
       'assignment identity migration freezes shop, customer and Rider ownership after merchant assignment');
    await db.exec(assignmentIdentityMigration);
    await db.exec(centralOfferCleanupMigration);
    ok(centralOfferNotificationCleanupMigration.includes('3de7063f8ad8a450bbe7574fdc2469f6') &&
       centralOfferNotificationCleanupMigration.includes('b3ed195686c7d8e75920bab21441b986') &&
       centralOfferNotificationCleanupMigration.includes('qg_rider_offer_history') &&
       centralOfferNotificationCleanupMigration.includes('มีงานใหม่'),
       'central-offer notification migration pins the live cleanup and dispatcher contracts');
    const centralOfferNotificationCleanupForPglite=centralOfferNotificationCleanupMigration.replace(/do \$preflight\$[\s\S]*?\$preflight\$;/i,'');
    await db.exec(centralOfferNotificationCleanupForPglite);
    eq(await count(`select count(*)::int n from pg_trigger
      where tgrelid='public.orders'::regclass
        and tgname='orders_clear_central_offers_after_merchant_assignment'
        and tgfoid='qg_private.clear_central_rider_offers_after_merchant_assignment()'::regprocedure
        and not tgisinternal and tgenabled in ('O','A')
        and (tgtype & 1)=1 and (tgtype & 16)=16 and (tgtype & 2)=0`),1,
      'stale-notification cleanup remains attached to exactly one enabled AFTER UPDATE row trigger');
    await db.exec(rosterCapacityMigration);
    await db.exec(riderCapacityMigration);
    ok(fixedQueueGoGpMigration.includes('38a122f7703552847a46f47b8d525ac2') &&
       fixedQueueGoGpMigration.includes('a394bccf0b423d1840dd2b7f97616ba7') &&
       fixedQueueGoGpMigration.includes("new.sales_channel='QUEUEGO_DELIVERY'"),
       'fixed 10% migration pins the exact canonical GP source and QueueGo Delivery channel');
    const fixedQueueGoGpForPglite=fixedQueueGoGpMigration.replace(/do \$preflight\$[\s\S]*?\$preflight\$;/i,'');
    await db.exec(fixedQueueGoGpForPglite);
    ok(grossSubtotalGpMigration.includes('538990e8fe0d10cd5b4cd087fe47548f') &&
       grossSubtotalGpMigration.includes('2e23f5c053df31907d00c29d477aead3') &&
       grossSubtotalGpMigration.includes('a394bccf0b423d1840dd2b7f97616ba7') &&
       grossSubtotalGpMigration.includes('10::numeric/100::numeric'),
       'forward-only gross-subtotal migration pins both canonical functions and validates 10% per order');
    const grossSubtotalGpForPglite=grossSubtotalGpMigration.replace(/do \$preflight\$[\s\S]*?\$preflight\$;/i,'');
    await db.exec(grossSubtotalGpForPglite);

    // Load the exact existing QueueGo cash-order wrapper/core and the forward route-lock correction.
    // The checkout integration migration below replaces this canonical core; it does not create a second order path.
    await db.exec(read('QueueGo-Market-Checkout-Migration.sql'));
    await db.exec(read('supabase/migrations/20261013023547_grocery_cash_checkout_lock_order.sql'));

    // Read-only customer quote preview: it must not create orders, payments, deliveries or notifications.
    const checkoutQuoteMigration=read('supabase/migrations/20261201080000_queuego_delivery_checkout_quote_preview.sql');
    await db.exec(checkoutQuoteMigration);
    const checkoutIntegrationMigration=read('supabase/migrations/20261201090000_queuego_delivery_checkout_integration.sql');
    ok(checkoutIntegrationMigration.includes('bc93d44b90ffd55589e36a1e45f498d9') &&
       checkoutIntegrationMigration.includes('a5729388564a186e9784d7e21df444f8') &&
       checkoutIntegrationMigration.includes('c8126cc00f7ee983fccdd7c9851a069e') &&
       checkoutIntegrationMigration.includes('b8029eada20034e64ad4bdfb06f87b1e') &&
       'checkout integration pins the exact existing core, assignment and two shop snapshot guards');
    const checkoutIntegrationForPglite=checkoutIntegrationMigration.replace(/do \$preflight\$[\s\S]*?\$preflight\$;/i,'');
    await db.exec(checkoutIntegrationForPglite);
    const fundedAssignmentGuardMigration=read('supabase/migrations/20261201103238_queuego_checkout_funded_assignment_guard.sql');
    const currentShopSelectionMigration=read('supabase/migrations/20261201144154_shop_managed_delivery_current_shop_selection.sql');
    ok(fundedAssignmentGuardMigration.includes('2c1b53e6390515ae6d30f56b5f3eedf1') &&
       fundedAssignmentGuardMigration.includes('7bd30ce3edcb570f0e2592f3fac8c73c') &&
       fundedAssignmentGuardMigration.includes('old.merchant_delivery_funded=true') &&
       fundedAssignmentGuardMigration.includes('new.merchant_delivery_funded=true'),
       'funded-assignment guard pins the live source and permits only immutable checkout-funded snapshots');
    const fundedAssignmentGuardForPglite=fundedAssignmentGuardMigration.replace(/do \$preflight\$[\s\S]*?\$preflight\$;/i,'');
    await db.exec(fundedAssignmentGuardForPglite);
    ok((currentShopSelectionMigration.match(/join lateral \(\s+select \*\s+from public\.shop_profiles sp\s+where sp\.user_id=u\.id/g)||[]).length===7,
      'all seven shop-managed RPCs select the newest non-archived profile before requiring active status');
    ok((currentShopSelectionMigration.match(/order by sp\.created_at desc,sp\.id desc/g)||[]).length===14,
      'all seven current-shop resolvers use the same creation-time and UUID descending order');
    await db.exec(currentShopSelectionMigration);
    const exclusiveModeMigration=read('supabase/migrations/20261202042700_shop_managed_rider_exclusive_mode.sql');
    ok(exclusiveModeMigration.includes('qg_private.rider_work_allows') &&
       exclusiveModeMigration.includes('qg_private.rider_assigned_order_access') &&
       exclusiveModeMigration.includes('complete central or other-shop Rider work') &&
       exclusiveModeMigration.includes('notifications_select_own') &&
       exclusiveModeMigration.includes('orders_rider_select') &&
       exclusiveModeMigration.includes("if to_regprocedure('qg_private.guard_rider_work_choice()') is not null then") &&
       exclusiveModeMigration.includes("pg_get_functiondef(to_regprocedure('qg_private.guard_rider_work_choice()'))") &&
       !exclusiveModeMigration.includes("pg_get_functiondef('qg_private.guard_rider_work_choice()'::regprocedure)") &&
       !exclusiveModeMigration.includes('delete from public.notifications n'),
       'exclusive merchant Rider mode gates central dispatch and RLS while retaining notification history');
     eq((exclusiveModeMigration.match(/qg_private\.rider_assigned_order_access\(v_rider,p_order_id\)/g)||[]).length,4,
        'all four Rider-facing SECURITY DEFINER action RPCs use the RLS-aligned assigned-order predicate');
     eq((exclusiveModeMigration.match(/qg_private\.rider_work_allows\(v_rider,p_order_id\)/g)||[]).length,0,
        'existing assigned-order actions do not re-evaluate dispatch service preferences');
    const exclusiveModeForPglite=exclusiveModeMigration.replace(/do \$preflight\$[\s\S]*?\$preflight\$;/i,'');
    await db.exec(exclusiveModeForPglite);
    const offeredOrderRlsMigration=read('supabase/migrations/20261202065116_shop_managed_offer_rls_exclusive_guard.sql');
    ok(offeredOrderRlsMigration.includes('public.qg_has_live_rider_offer') &&
       offeredOrderRlsMigration.includes('public.shop_rider_memberships') &&
       offeredOrderRlsMigration.includes("m.status='accepted'"),
       'canonical live-offer helper excludes accepted merchant Rider memberships');
    await db.exec(`
      create function public.qg_has_live_rider_offer(p_order_id uuid)
      returns boolean
      language sql stable security definer
      set search_path=public,pg_temp
      as $function$
        select exists(
          select 1
          from public.qg_rider_order_offers f
          join public.rider_profiles r on r.id=f.rider_id
          join public.users u on u.id=r.user_id
          where f.order_id=p_order_id and f.expires_at>now()
            and u.auth_user_id=auth.uid() and u.role='rider'
            and u.status='active' and r.status='active'
        )
      $function$;
      revoke all on function public.qg_has_live_rider_offer(uuid) from public,anon;
      grant execute on function public.qg_has_live_rider_offer(uuid) to authenticated;
      create policy rider_orders_offered_select on public.orders
      for select to authenticated using (
        get_my_role()='rider'
        and ((order_type='shopping') or (order_type='service' and fulfillment_vertical='ride'))
        and status='searching_rider'
        and rider_id is null
        and (select public.qg_has_live_rider_offer(orders.id))
      );
    `);
    const offeredOrderRlsForPglite=offeredOrderRlsMigration.replace(/do \$preflight\$[\s\S]*?\$preflight\$;/i,'');
    await db.exec(offeredOrderRlsForPglite);
    const offeredHelperAcl=(await db.query("select has_function_privilege('anon','public.qg_has_live_rider_offer(uuid)','EXECUTE') anon_exec,has_function_privilege('authenticated','public.qg_has_live_rider_offer(uuid)','EXECUTE') auth_exec")).rows[0];
    eq(offeredHelperAcl,{anon_exec:false,auth_exec:true},
      'exclusive-offer hardening preserves anon denial and authenticated policy-helper execution');
    const multiShopMembershipMigration=read('supabase/migrations/20261202122100_shop_managed_multi_shop_rider_memberships.sql');
    ok(multiShopMembershipMigration.includes('drop index if exists public.shop_rider_memberships_one_accepted_per_rider') &&
       multiShopMembershipMigration.includes('complete central Rider work before accepting merchant invitation') &&
       multiShopMembershipMigration.includes('qg_private.rider_assigned_order_access') &&
       multiShopMembershipMigration.includes('alter policy orders_rider_select') &&
       multiShopMembershipMigration.includes('alter policy order_items_rider_select') &&
       multiShopMembershipMigration.includes('alter policy deliveries_rider_select'),
       'forward migration removes only the one-shop limit while retaining central and per-shop RLS boundaries');
    const multiShopMembershipForPglite=multiShopMembershipMigration.replace(/do \$preflight\$[\s\S]*?\$preflight\$;/i,'');
    await db.exec(multiShopMembershipForPglite);
    eq(await count("select count(*)::int n from pg_indexes where schemaname='public' and indexname='shop_rider_memberships_one_accepted_per_rider'"),0,
       'the single-accepted-shop index is removed by the forward-only multi-shop migration');
    eq(await count("select count(*)::int n from pg_constraint where conrelid='public.shop_rider_memberships'::regclass and conname='shop_rider_memberships_shop_id_rider_id_key' and contype='u'"),1,
       'the per-shop Rider membership uniqueness constraint remains');
    const riderArrivalAcl=(await db.query("select has_function_privilege('anon','public.qg_rider_mark_arrival(uuid,text,double precision,double precision)','EXECUTE') anon_exec,has_function_privilege('authenticated','public.qg_rider_mark_arrival(uuid,text,double precision,double precision)','EXECUTE') auth_exec")).rows[0];
    eq(riderArrivalAcl.anon_exec,false,'anon cannot execute Rider arrival action RPC');
    eq(riderArrivalAcl.auth_exec,true,'authenticated Rider retains the existing arrival RPC');
    const lowLevelActionAcl=(await db.query("select has_function_privilege('authenticated','public.rider_order_action(uuid,text)','EXECUTE') auth_exec,has_function_privilege('service_role','public.rider_order_action(uuid,text)','EXECUTE') service_exec")).rows[0];
    eq(lowLevelActionAcl.auth_exec,false,'authenticated clients cannot execute the low-level order transition RPC directly');
    eq(lowLevelActionAcl.service_exec,true,'service role retains the low-level transition RPC used by guarded wrappers');
    const cashGuardAcl=(await db.query(`
      select has_function_privilege('anon','public.queuego_guard_cash_order()','EXECUTE') anon_execute,
             has_function_privilege('authenticated','public.queuego_guard_cash_order()','EXECUTE') authenticated_execute,
             has_function_privilege('service_role','public.queuego_guard_cash_order()','EXECUTE') service_execute
    `)).rows[0];
    eq(cashGuardAcl,{anon_execute:false,authenticated_execute:false,service_execute:false},
       'cash-order trigger function remains non-callable by application roles');
    // Match the hosted grant: RLS restricts rows, while authenticated still needs table SELECT.
    await db.exec('reset role');
    await db.exec('grant select on public.order_items to authenticated,service_role');
    const orderItemsSelectGrant=(await db.query("select has_table_privilege('authenticated','public.order_items','SELECT') authenticated_grant,has_table_privilege('service_role','public.order_items','SELECT') service_role_grant")).rows[0];
    ok(orderItemsSelectGrant.authenticated_grant===true && orderItemsSelectGrant.service_role_grant===true,'authenticated and service_role have the same order_items table grants as Hosted Testing');
    const quoteCounts=async()=>({
      orders:await countPrivileged('select count(*)::int n from public.orders'),
      payments:await countPrivileged('select count(*)::int n from public.payments'),
      deliveries:await countPrivileged('select count(*)::int n from public.deliveries'),
      audit_logs:await countPrivileged('select count(*)::int n from public.audit_logs'),
      notifications:await countPrivileged('select count(*)::int n from public.notifications')
    });
    const quoteArgs=(items,lat=15.01,lng=103.01)=>[
      id(11),JSON.stringify(items),lat,lng
    ];
    await as(id(105));
    const beforeDisabledQuote=await quoteCounts();
    const disabledQuote=(await db.query(
      'select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4) result',
      quoteArgs([{product_id:id(601),qty:1}])
    )).rows[0].result;
    eq(disabledQuote.quote_kind,'queuego_delivery_checkout_quote_v1','quote uses the integrated Customer checkout contract');
    eq(disabledQuote.quote_mode,'checkout_authoritative','quote is the authoritative price contract for the existing cash-order core');
    eq(disabledQuote.checkout_integrated,true,'existing cash-order core independently enforces the same shop policy');
    eq(disabledQuote.free_delivery_applied,false,'disabled policy keeps ordinary delivery fee in the authoritative quote');
    eq(Number(disabledQuote.subtotal),100,'quote recomputes subtotal from the shop product rows');
    eq(Number(disabledQuote.base_delivery_fee),30,'quote uses the existing authoritative delivery fee schedule');
    eq(Number(disabledQuote.customer_delivery_fee),30,'disabled shop policy keeps the ordinary customer delivery fee');
    eq(Number(disabledQuote.total_amount),130,'disabled policy keeps the ordinary checkout total');
    eq(disabledQuote.free_delivery_eligible,false,'free delivery is opt-in and disabled by default');
    eq(disabledQuote.free_delivery_reason,'policy_disabled','disabled policy has an explicit quote reason');
    eq(await quoteCounts(),beforeDisabledQuote,'read-only quote creates no order, payment, delivery, audit or notification rows');

    await as(id(101));
    await db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[true,100,30]);
    await as(id(105));
    const beforeEligibleQuote=await quoteCounts();
    const eligibleQuote=(await db.query(
      'select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4) result',
      quoteArgs([{product_id:id(601),qty:1}])
    )).rows[0].result;
    eq(eligibleQuote.free_delivery_eligible,true,'enabled shop policy with minimum met and full rider-fee cap qualifies');
    eq(eligibleQuote.free_delivery_applied,true,'eligible authoritative quote applies the full store-funded fee to the customer total');
    eq(Number(eligibleQuote.customer_delivery_fee),0,'eligible customer delivery fee is zero');
    eq(Number(eligibleQuote.store_subsidy_amount),30,'store subsidy equals the full per-order base delivery fee');
    eq(Number(eligibleQuote.rider_delivery_payout),30,'Rider payout remains the original per-order fee');
    eq(Number(eligibleQuote.total_amount),100,'customer total is merchandise subtotal when fully subsidized');
    eq(await quoteCounts(),beforeEligibleQuote,'eligible quote preview is read-only');

    const belowMinimumQuote=(await db.query(
      'select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4) result',
      quoteArgs([{product_id:id(602),qty:1}])
    )).rows[0].result;
    eq(belowMinimumQuote.free_delivery_eligible,false,'subtotal below the saved minimum is not eligible');
    eq(belowMinimumQuote.free_delivery_reason,'minimum_order_not_met','minimum threshold rejection is explicit');
    eq(belowMinimumQuote.free_delivery_applied,false,'below-minimum preflight will not apply a subsidy');
    eq(Number(belowMinimumQuote.customer_delivery_fee),30,'ineligible minimum keeps the ordinary customer fee');

    await as(id(101));
    await db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[true,100,20]);
    await as(id(105));
    const cappedQuote=(await db.query(
      'select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4) result',
      quoteArgs([{product_id:id(601),qty:1}])
    )).rows[0].result;
    eq(cappedQuote.free_delivery_eligible,false,'a cap below the full base fee cannot promise free delivery');
    eq(cappedQuote.free_delivery_reason,'subsidy_cap_below_base_fee','full-free-delivery cap rejection is explicit');
    eq(cappedQuote.free_delivery_applied,false,'insufficient cap will not be applied at order creation');
    eq(Number(cappedQuote.customer_delivery_fee),30,'insufficient subsidy cap leaves the ordinary fee unchanged');

    await as(id(101));
    await db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[true,100,30]);
    await as(id(105));
    await rejects(
      db.query('select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4)',quoteArgs([{product_id:id(604),qty:1}])),
      /product unavailable/,
      'a Customer cannot quote another shop product against this shop'
    );
    await rejects(
      db.query('select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4)',quoteArgs([{product_id:id(601),qty:1},{product_id:id(601),qty:1}])),
      /duplicate product in cart/,
      'duplicate products are rejected before a quote is returned'
    );
    await rejects(
      db.query('select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4)',quoteArgs([{product_id:id(601),qty:0}])),
      /invalid cart item/,
      'zero quantity is rejected'
    );
    await rejects(
      db.query('select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4)',quoteArgs([{product_id:id(601),qty:1}],91,103)),
      /delivery location required/,
      'invalid delivery coordinates are rejected'
    );
    await as(id(999));
    await rejects(
      db.query('select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4)',quoteArgs([{product_id:id(601),qty:1}])),
      /active customer required/,
      'an unregistered or inactive identity cannot quote as a Customer'
    );
    await db.exec('reset role; set role anon');
    await rejects(
      db.query('select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4)',quoteArgs([{product_id:id(601),qty:1}])),
      /permission denied/,
      'anonymous execution of the customer quote RPC is denied'
    );
    await db.exec('reset role');
    await as(id(101));
    await db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[false,0,null]);
    await db.exec('reset role');
    eq(await count("select count(*)::int n from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal and tgfoid='public.orders_set_gp()'::regprocedure"),1,
      'fixed QueueGo Delivery GP keeps exactly one canonical trigger');
    eq(await count("select count(*)::int n from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal and tgname='qg_queuego_delivery_gp_snapshot'"),0,
      'fixed QueueGo Delivery GP does not add a parallel trigger');
    eq(Number((await db.query('select public.effective_gp_rate_at($1,now()) rate',[id(11)])).rows[0].rate),0,
      'fixture disables the dynamic GP rate to prove QueueGo Delivery remains fixed at ten percent');

    await db.query("insert into public.users(id,auth_user_id,name,phone,role,status) values($1,$2,'Rider Three','0810000003','rider','active')",[id(6),id(106)]);
    await db.query("insert into public.rider_profiles(id,user_id,status,rider_name) values($1,$2,'active','Rider Three')",[id(23),id(6)]);
    await db.query("insert into qg_private.rider_dispatch_preferences(rider_id,services) values($1,array['grocery'])",[id(23)]);
    await db.query("insert into public.users(id,auth_user_id,name,phone,role,status) values($1,$2,'Rider Four','0810000005','rider','active')",[id(14),id(114)]);
    await db.query("insert into public.rider_profiles(id,user_id,status,rider_name) values($1,$2,'active','Rider Four')",[id(25),id(14)]);
    const workPreferenceSource=read('supabase/migrations/20261023075430_rider_web_work_preferences.sql');
    ok(workPreferenceSource.includes('qg_private.rider_work_allows(r.id,j.id)') &&
       workPreferenceSource.includes('qg_private.rider_work_allows(rr,o.id)'),
       'central dispatch and targeted offer reads share the Rider mode predicate');
    ok(exclusiveModeMigration.includes("current_setting('queuego.shop_managed_delivery',true)") &&
       exclusiveModeMigration.includes("new.delivery_assignment_source='merchant'"),
       'trusted merchant assignment guard authorizes only the canonical shop RPC');
    eq(await count("select count(*)::int n from pg_trigger where tgrelid='public.orders'::regclass and tgname='orders_rider_work_choice' and not tgisinternal and tgenabled in ('O','A')"),1,
       'exactly one enabled Rider work-choice trigger uses the exclusive-mode guard');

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
        "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,pickup_address,pickup_latitude,pickup_longitude,delivery_address,delivery_latitude,delivery_longitude) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,15,103,$14,$15,103)",
        [id(o[0]),o[1],id(o[2]),id(o[3]),o[4],o[5],o[6],o[7],o[0]===35?'POS':'QUEUEGO_DELIVERY',o[8],o[9],o[10],o[11],o[12],o[13]]
      );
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
        "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,pickup_address,pickup_latitude,pickup_longitude,delivery_address,delivery_latitude,delivery_longitude) values($1,$2,$3,$4,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,110,10,'Shop One',15,103,'Batch Customer',15,103)",
        [orderId,'QT-SM-BATCH-'+String(index+1).padStart(2,'0'),id(11),id(5)]
      );
      await db.query("insert into public.payments(order_id,status,amount,payment_method) values($1,'pending',110,'cash')",[orderId]);
      await db.query("insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',10)",[orderId]);
      await db.query("insert into public.queuego_cash_order_locks(order_id) values($1)",[orderId]);
    }
    // Seed one historical order with an explicit non-10% GP snapshot.
    // Disable only the GP INSERT trigger for this synthetic fixture row; normal
    // order creation and all later UPDATE guards remain enabled and are exercised.
    await db.exec("alter table public.orders disable trigger orders_set_gp_trg");
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,subtotal,total_amount,delivery_fee,pickup_address,pickup_latitude,pickup_longitude,delivery_address,delivery_latitude,delivery_longitude,sales_channel,gp_rate,gp_amount) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,15,103,$13,$14,103,'QUEUEGO_DELIVERY',$15,$16)",
      [id(9001),'QT-SM-GP',id(11),id(5),'shopping','food','searching_rider','unpaid',100,130,30,'Shop One','Customer GP',15.05,15,13.04]
    );
    await db.exec("alter table public.orders enable trigger orders_set_gp_trg");
    const legacyGp=(await db.query(
      'select gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=$1',[id(9001)]
    )).rows[0];
    eq(legacyGp,{gp_rate:15,gp_amount:13.04},'legacy GP fixture preserves its explicit non-10% snapshot');
    await db.query("update public.orders set subtotal=200,total_amount=230 where id=$1",[id(9001)]);
    const legacyGpRescaled=(await db.query(
      'select gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=$1',[id(9001)]
    )).rows[0];
    eq(legacyGpRescaled,{gp_rate:15,gp_amount:26.08},
      'canonical orders_set_gp preserves the historical per-order GP proportion when subtotal changes');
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
    const ownerExampleGp=(await db.query(
      "insert into public.orders(id,order_type,fulfillment_vertical,sales_channel,subtotal) values($1,'shopping','food','QUEUEGO_DELIVERY',150) returning gp_rate::float8 gp_rate,gp_amount::float8 gp_amount",
      [id(9902)]
    )).rows[0];
    eq(ownerExampleGp,{gp_rate:10,gp_amount:15},'owner example: THB 150 merchandise subtotal produces THB 15 GP on that order');
    const posGp=(await db.query('select gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=$1',[id(35)])).rows[0];
    eq(posGp,{gp_rate:0,gp_amount:0},'canonical orders_set_gp keeps DINE_IN/POS GP at zero without changing storefront pricing');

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
    eq(Number(shopRoster[0].active_order_count),0,'shop roster exposes this shop Rider active-order count');
    eq(Number(shopRoster[0].max_active_orders),30,'shop roster exposes the configured Rider active-order capacity');
    eq(Number(shopRoster[0].remaining_active_capacity),30,'shop roster exposes remaining capacity without other-shop queue details');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(31)]),0,'shop cannot see unassigned QueueGo orders before Rider acceptance');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(31)]),0,'shop cannot see order items before Rider acceptance');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(31)]),0,'shop cannot see delivery details before Rider acceptance');
    eq(await count('select count(*)::int n from public.payments where order_id=$1',[id(31)]),0,'shop cannot see pending payment details before Rider acceptance');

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

    await db.exec('reset role');
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,rider_id,delivery_assignment_source,rider_assigned_at,pickup_address,delivery_address) values($1,'QT-SM-CENTRAL-ACTIVE',$2,$3,'shopping','food','rider_assigned','unpaid','QUEUEGO_DELIVERY',100,130,30,$4,'central',now(),'Shop One','Central Customer')",
      [id(8001),id(11),id(5),id(21)]
    );
    await as(id(103));
    await rejects(
      db.query('select public.qg_rider_shop_invitation_action($1,true)',[invited.membership_id]),
      /complete central Rider work/,
      'Rider cannot accept a shop invitation while a central assignment is active'
    );
    await db.exec('reset role');
    await db.query('delete from public.orders where id=$1',[id(8001)]);

    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee) values($1,'QT-SM-CENTRAL-OFFER',$2,$3,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,130,30)",
      [id(8002),id(11),id(5)]
    );
    await db.query(
      "insert into public.qg_rider_order_offers(order_id,rider_id,offered_at,expires_at,attempt) values($1,$2,now(),now()+interval '30 seconds',1)",
      [id(8002),id(21)]
    );
    await db.query(
      "insert into public.notifications(user_id,title,message,type,reference_id) values($1,'มีงานใหม่','มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที','order',$2)",
      [id(3),id(8002)]
    );
    await as(id(103));
    await rejects(
      db.query('select public.qg_rider_shop_invitation_action($1,true)',[invited.membership_id]),
      /active central Rider offer/,
      'Rider cannot accept merchant mode while a central offer is still live'
    );
    await db.exec('reset role');
    await db.query('delete from public.qg_rider_order_offers where order_id=$1',[id(8002)]);
    await db.query(
      "insert into public.qg_rider_offer_history(order_id,rider_id,offered_at,resolved_at,outcome,attempt) values($1,$2,now()-interval '1 minute',now(),'expired',1)",
      [id(8002),id(21)]
    );

    await as(id(103));
    const accepted=(await db.query('select public.qg_rider_shop_invitation_action($1,true) result',[invited.membership_id])).rows[0].result;
    eq(accepted.status,'accepted','Rider accepts invitation from the existing QueueGo account');

    // Simulate a late/stale central offer appearing after merchant acceptance.
    // The existing offer helper and orders RLS must still hide the public job.
    await db.exec('reset role');
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,delivery_assignment_source) values($1,'QT-SM-LATE-CENTRAL-OFFER',$2,$3,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,130,30,'central')",
      [id(8003),id(12),id(5)]
    );
    await db.query(
      "insert into public.qg_rider_order_offers(order_id,rider_id,offered_at,expires_at,attempt) values($1,$2,now(),now()+interval '30 minutes',1)",
      [id(8003),id(21)]
    );
    eq(await countPrivileged('select count(*)::int n from public.qg_rider_order_offers where order_id=$1 and rider_id=$2',[id(8003),id(21)]),1,
      'synthetic late central offer row exists before testing merchant-mode RLS');
    await as(id(103));
    eq((await db.query('select public.qg_has_live_rider_offer($1) allowed',[id(8003)])).rows[0].allowed,false,
      'accepted merchant Rider has no visible live central offer even if a late offer row exists');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(8003)]),0,
      'accepted merchant Rider cannot read a late central/public order through offered-order RLS');
    await db.exec('reset role');
    await db.query('delete from public.qg_rider_order_offers where order_id=$1',[id(8003)]);
    await db.query('delete from public.orders where id=$1',[id(8003)]);

    const acceptedRoster=(await db.query('select public.qg_rider_shop_memberships() result')).rows[0].result;
    eq(acceptedRoster.length,1,'Rider roster RPC returns only the authenticated Rider membership');
    eq(acceptedRoster[0].shop_id,id(11),'Rider roster RPC returns the associated shop id');
    eq(acceptedRoster[0].shop_name,'Shop One','Rider roster RPC returns the shop display name without shop_profiles table access');
    eq(acceptedRoster[0].status,'accepted','Rider roster RPC returns the accepted membership state');
    eq(await countPrivileged("select count(*)::int n from public.notifications where user_id=$1 and reference_id=$2 and title='มีงานใหม่'",[id(3),id(8002)]),1,
      'acceptance retains the exact stale central-offer notification for audit/history');
    await as(id(103));
    eq(await count("select count(*)::int n from public.notifications where user_id=$1 and reference_id=$2 and title='มีงานใหม่'",[id(3),id(8002)]),0,
      'accepted merchant Rider cannot read the retained central-offer notification through RLS');
    await as(id(103));
    eq(await count("select count(*)::int n from public.notifications where title='ร้านค้าเชิญคุณร่วมจัดส่ง QueueGo'"),1,
      'merchant-mode notification policy preserves the Rider invitation notification');
    await as(id(102));
    const secondShopInvite=(await db.query('select public.qg_shop_invite_rider($1) result',['0810000001'])).rows[0].result;
    await as(id(103));
    const secondShopAccepted=(await db.query('select public.qg_rider_shop_invitation_action($1,true) result',[secondShopInvite.membership_id])).rows[0].result;
    eq(secondShopAccepted.status,'accepted','an existing Rider can accept a second shop invitation');
    const multiShopRoster=(await db.query('select public.qg_rider_shop_memberships() result')).rows[0].result;
    eq(multiShopRoster.map(row=>row.shop_id).sort(),[id(11),id(12)].sort(),
      'Rider roster returns both accepted shops without exposing any other shop');
    eq((await db.query('select public.qg_has_live_rider_offer($1) allowed',[id(8003)])).rows[0].allowed,false,
      'central offer visibility remains disabled while multiple shop memberships are accepted');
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

    await db.exec('begin');
    await db.exec('set local role service_role');
    await db.query("select set_config('queuego.v22_transition','rpc',true)");
    await rejects(
      db.query("update public.orders set rider_id=$1,status='rider_assigned',rider_assigned_at=now() where id=$2",[id(21),id(33)]),
      /rider has not selected this service/,
      'accepted merchant Rider cannot claim a public central order through the direct assignment path'
    );
    await db.exec('rollback');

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
    await rejects(
      db.query('select public.qg_shop_rider_capacity($1)',[id(21)]),
      /active shop login required/,
      'customer cannot inspect a shop Rider capacity preview'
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
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(31)]),0,'second shop cannot read another shop order items');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(31)]),0,'second shop cannot read another shop delivery details');
    eq(await count('select count(*)::int n from public.payments where order_id=$1',[id(31)]),0,'second shop cannot read another shop payment details');

    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(301),id(22),[id(31)]]),
      /order unavailable/,
      'a shop cannot assign another shop order even when it has its own accepted Rider'
    );
    eq(await count('select count(*)::int n from public.orders where id=$1 and rider_id is not null',[id(31)]),0,'cross-shop rejection leaves the order unchanged');

    // A live central offer must be retired atomically when the shop takes ownership.
    // The unrelated second-shop central offer must remain untouched.
    await db.exec('reset role');
    await db.query(
      "insert into public.qg_rider_order_offers(order_id,rider_id,offered_at,expires_at,attempt) values($1,$2,now(),now()+interval '30 seconds',1),($3,$4,now(),now()+interval '30 seconds',1),($5,$6,now(),now()+interval '30 seconds',1)",
      [id(31),id(22),id(32),id(22),id(34),id(22)]
    );
    await db.query(
      "insert into public.qg_rider_offer_history(order_id,rider_id,offered_at,resolved_at,outcome,attempt) values($1,$2,now()-interval '1 minute',now(),'expired',1),($3,$2,now()-interval '1 minute',now(),'declined',1)",
      [id(31),id(21),id(32)]
    );
    await db.query(
      "insert into public.notifications(user_id,title,message,type,reference_id) values"+
      "($1,'มีงานใหม่','มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที','order',$2),"+
      "($1,'มีงานใหม่','มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที','order',$3),"+
      "($1,'มีงานใหม่','มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที','order',$4),"+
      "($5,'มีงานใหม่','มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที','order',$2),"+
      "($5,'มีงานใหม่','มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที','order',$3),"+
      "($1,'สถานะออเดอร์','ร้านรับออเดอร์แล้ว','order',$2),"+
      "($1,'มีงานใหม่','ข้อความแจ้งเตือนอื่น','order',$2),"+
      "($1,'มีงานใหม่','มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที','system',$2)",
      [id(4),id(31),id(32),id(34),id(3)]
    );
    await as(id(101));
    const assigned=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],true) result',
      [id(302),id(21),[id(32),id(31)]]
    )).rows[0].result;
    eq(assigned.assigned_count,2,'shop can atomically batch assign two of its own orders');
    eq(assigned.assignment_source,'merchant','assignment is marked merchant-managed');
    eq(assigned.gp_accounting,'per_order_snapshot','existing per-order GP snapshots remain authoritative');
    const assignedRoster=(await db.query('select public.qg_shop_rider_memberships() result')).rows[0].result;
    eq(Number(assignedRoster[0].active_order_count),2,'shop roster counts its own two active merchant assignments');
    eq(Number(assignedRoster[0].max_active_orders),30,'shop roster keeps the configured active-order ceiling');
    eq(Number(assignedRoster[0].remaining_active_capacity),28,'shop roster reports remaining capacity after assignment');
    eq(await countPrivileged("select count(*)::int n from public.qg_rider_order_offers where order_id=any($1::uuid[])",[[id(31),id(32)]]),0,
      'merchant assignment atomically clears outstanding central Rider offers for the assigned orders');
    eq(await countPrivileged("select count(*)::int n from public.qg_rider_order_offers where order_id=$1",[id(34)]),1,
      'merchant assignment leaves unrelated central Rider offers untouched');
    eq(await countPrivileged("select count(*)::int n from public.notifications where user_id=$1 and reference_id=any($2::uuid[]) and type='order' and title='มีงานใหม่' and message='มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที'",[id(4),[id(31),id(32)]]),0,
      'merchant assignment removes live central-offer notifications for its assigned orders');
    eq(await countPrivileged("select count(*)::int n from public.notifications where user_id=$1 and reference_id=any($2::uuid[]) and type='order' and title='มีงานใหม่' and message='มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที'",[id(3),[id(31),id(32)]]),0,
      'merchant assignment removes stale notifications for prior expired/declined central offers');
    eq(await countPrivileged("select count(*)::int n from public.notifications where user_id=$1 and reference_id=$2 and type='order' and title='มีงานใหม่'",[id(4),id(34)]),1,
      'merchant assignment preserves an unrelated central-offer notification');
    eq(await countPrivileged("select count(*)::int n from public.notifications where user_id=$1 and reference_id=$2 and ((type='order' and title='สถานะออเดอร์') or (type='order' and title='มีงานใหม่' and message='ข้อความแจ้งเตือนอื่น') or (type='system' and title='มีงานใหม่'))",[id(4),id(31)]),3,
      'merchant assignment preserves same-order notifications that do not match the exact central-offer type, title and message');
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
    eq(order31.gp_amount,10,'per-order GP is 10% of the THB 100 gross merchandise subtotal');

    const order32=(await db.query(
      'select delivery_fee::float8 delivery_fee,total_amount::float8 total_amount,rider_delivery_payout::float8 rider_delivery_payout,merchant_delivery_subsidy_amount::float8 subsidy,gp_amount::float8 gp_amount from public.orders where id=$1',
      [id(32)]
    )).rows[0];
    eq(order32.delivery_fee,0,'second customer also sees zero delivery fee');
    eq(order32.total_amount,200,'second customer total is reduced by its own fee');
    eq(order32.rider_delivery_payout,20,'second Rider payout remains per order');
    eq(order32.subsidy,20,'second subsidy is not merged into an aggregate');
    eq(order32.gp_amount,20,'second GP is 10% of the THB 200 gross merchandise subtotal');

    eq((await db.query('select amount::float8 from public.payments where order_id=$1',[id(31)])).rows[0].amount,100,'only pending payment amount is repriced');
    eq((await db.query('select delivery_fee::float8 from public.deliveries where order_id=$1',[id(31)])).rows[0].delivery_fee,0,'delivery record matches customer zero-fee snapshot');
    eq(await countPrivileged("select count(*)::int n from public.audit_logs where action='merchant_rider_assign_order'"),2,'one audit entry is written per order');
    eq(await countPrivileged("select count(*)::int n from public.notifications where user_id=$1 and type='order' and title='ร้านมอบหมายออเดอร์ให้คุณ'",[id(3)]),2,'Rider gets one assignment notification per order');

    const replay=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],true) result',
      [id(302),id(21),[id(31),id(32)]]
    )).rows[0].result;
    eq(replay.replayed,true,'same request id and normalized payload is idempotent');
    eq(await countPrivileged("select count(*)::int n from public.audit_logs where action='merchant_rider_assign_order'"),2,'retry does not duplicate per-order audit');
    eq(await countPrivileged("select count(*)::int n from public.notifications where user_id=$1 and type='order' and title='ร้านมอบหมายออเดอร์ให้คุณ'",[id(3)]),2,'retry does not duplicate notifications');

    const largeBatch=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],false) result',
      [id(700),id(21),batchOrderIds]
    )).rows[0].result;
    eq(largeBatch.assigned_count,25,'shop can assign a 25-order batch without a 20-order business cap');
    eq(await count(
      "select count(*)::int n from public.orders where id=any($1::uuid[]) and rider_id=$2 and delivery_assignment_source='merchant' and gp_rate=10 and gp_amount=10",
      [batchOrderIds,id(21)]
    ),25,'large batch preserves each order independent 10% GP snapshot');

    await db.exec('reset role');
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,rider_id,delivery_assignment_source,rider_assigned_at,pickup_address,delivery_address) values($1,'QT-SM-CENTRAL-AFTER-MODE',$2,$3,'shopping','food','rider_assigned','unpaid','QUEUEGO_DELIVERY',100,130,30,$4,'central',now(),'Shop One','Central Customer')",
      [id(8003),id(11),id(5),id(21)]
    );
    await db.query("insert into public.order_items(order_id,product_id) values($1,$2)",[id(8003),id(601)]);
    await db.query("insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,$2,'assigned',30)",[id(8003),id(21)]);
    await db.query(
      "insert into public.notifications(user_id,title,message,type,reference_id) values($1,'มีงานใหม่','มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที','order',$2)",
      [id(3),id(8003)]
    );
    await as(id(103));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(8003)]),0,
      'accepted merchant Rider cannot read a central QueueGo order assigned outside the shop');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(8003)]),0,
      'accepted merchant Rider cannot read central order items or customer product details');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(8003)]),0,
      'accepted merchant Rider cannot read central delivery address/details');
    eq(await count("select count(*)::int n from public.notifications where reference_id=$1 and title='มีงานใหม่'",[id(8003)]),0,
      'accepted merchant Rider cannot read central offer notifications');
    eq(await count("select count(*)::int n from public.notifications where reference_id=$1 and title='ร้านมอบหมายออเดอร์ให้คุณ'",[id(31)]),1,
      'merchant assignment notifications remain visible for the Rider own shop job');
    await rejects(db.query("select public.qg_rider_mark_arrival($1,'shop',null,null)",[id(8003)]),/order unavailable/,
      'arrival RPC refuses a central order for a merchant-mode Rider');
    await rejects(db.query("select public.qg_complete_with_photo($1,'evidence.jpg',null,null)",[id(8003)]),/order unavailable/,
      'completion RPC refuses a central order for a merchant-mode Rider before proof writes');
    await rejects(db.query("select public.qg_pickup_with_photo($1,'evidence.jpg',null,null)",[id(8003)]),/order unavailable/,
      'pickup RPC refuses a central order for a merchant-mode Rider before proof writes');
    await db.exec('reset role');
    const merchantWorkAllowed=(await db.query('select qg_private.rider_work_allows($1,$2) allowed',[id(21),id(31)])).rows[0].allowed;
    const centralWorkBlocked=(await db.query('select qg_private.rider_work_allows($1,$2) allowed',[id(21),id(8003)])).rows[0].allowed;
    const centralWorkPreserved=(await db.query('select qg_private.rider_work_allows($1,$2) allowed',[id(25),id(33)])).rows[0].allowed;
    eq(merchantWorkAllowed,true,'accepted Rider can still process the matching merchant-assigned order');
    eq(centralWorkBlocked,false,'central dispatch predicate excludes an accepted merchant Rider');
    eq(centralWorkPreserved,true,'central dispatch remains available to Riders without merchant membership');
    await db.query('delete from public.notifications where reference_id=$1',[id(8003)]);
    await db.query('delete from public.order_items where order_id=$1',[id(8003)]);
    await db.query('delete from public.deliveries where order_id=$1',[id(8003)]);
    await db.query('delete from public.orders where id=$1',[id(8003)]);

    await as(id(101));
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(9002),id(21),[id(9001)]]),
      /per-order 10 percent GP snapshot/,
      'shop-managed assignment rejects an order without its own 10% GP snapshot'
    );
    eq((await db.query(
      'select status,rider_id,gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=$1',[id(9001)]
    )).rows[0],{
      status:'searching_rider',rider_id:null,gp_rate:15,gp_amount:26.08
    },'rejected non-10% order remains unassigned with its original GP snapshot');
    await rejects(
      db.query('select public.qg_shop_assign_orders($1,$2,$3::uuid[],false)',[id(302),id(21),[id(31),id(32)]]),
      /request id already in use/,
      'same request id cannot change the free-delivery decision'
    );

    await as(id(103));
    eq(await count('select count(*)::int n from public.orders'),27,'Rider RLS exposes only this Rider two original plus 25 batched shop orders');
    eq(await count('select count(*)::int n from public.shop_rider_memberships'),2,'Rider can read both accepted shop memberships and no other Rider memberships');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(31)]),1,
      'matching shop assignment remains visible while a second shop membership is accepted');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(34)]),0,
      'a second accepted membership does not expose an unassigned order from that shop');

    await as(id(104));
    eq(await count('select count(*)::int n from public.orders'),0,'unassigned Rider cannot read another Rider orders');
    eq(await count('select count(*)::int n from public.shop_rider_memberships'),1,'second Rider can read only its own membership');

    await as(id(102));
    eq(await count('select count(*)::int n from public.shop_rider_memberships'),2,'second shop sees only its two own Rider membership rows');
    eq(await count('select count(*)::int n from public.shop_rider_memberships where shop_id=$1',[id(11)]),0,'second shop cannot read the first shop membership row');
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

     // Dispatch preferences gate new work, not an already accepted assignment.
     await db.exec('reset role');
     await db.query(
       "insert into qg_private.rider_dispatch_preferences(rider_id,services) values($1,array['grocery']) on conflict(rider_id) do update set services=excluded.services",
       [id(21)]
     );
     await as(id(103));
     await db.exec('reset role');
     eq((await db.query('select qg_private.rider_work_allows($1,$2) allowed',[id(21),id(31)])).rows[0].allowed,false,
       'dispatch eligibility still honors the Rider changing its selected service');
     await as(id(103));
     eq((await db.query("select public.qg_rider_mark_arrival($1,'shop',null,null) result",[id(31)])).rows[0].result,'shop',
       'an already assigned order remains actionable after the Rider changes service preferences');
     await db.exec('reset role');
     await db.query('delete from qg_private.rider_dispatch_preferences where rider_id=$1',[id(21)]);
     await db.query('delete from public.notifications where reference_id=$1',[secondShopInvite.membership_id]);
     await db.query('delete from public.shop_rider_memberships where id=$1',[secondShopInvite.membership_id]);
     await as(id(101));
    const revoked=(await db.query('select public.qg_shop_revoke_rider($1) result',[id(21)])).rows[0].result;
    eq(revoked.status,'revoked','shop can revoke Rider access');

    // Revocation restores the existing central offer visibility path.
    await db.exec('reset role');
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,delivery_assignment_source) values($1,'QT-SM-CENTRAL-RESTORED',$2,$3,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,130,30,'central')",
      [id(8004),id(12),id(5)]
    );
    await db.query(
      "insert into public.qg_rider_order_offers(order_id,rider_id,offered_at,expires_at,attempt) values($1,$2,now(),now()+interval '30 minutes',1)",
      [id(8004),id(21)]
    );
    eq(await countPrivileged('select count(*)::int n from public.qg_rider_order_offers where order_id=$1 and rider_id=$2',[id(8004),id(21)]),1,
      'synthetic central offer row exists before testing post-revocation visibility');
    await as(id(103));
    eq((await db.query('select public.qg_has_live_rider_offer($1) allowed',[id(8004)])).rows[0].allowed,true,
      'central live-offer visibility is restored after merchant membership revocation');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(8004)]),1,
      'Rider can read a central offer again after merchant membership revocation');
    await db.exec('reset role');
    await db.query('delete from public.qg_rider_order_offers where order_id=$1',[id(8004)]);
    await db.query('delete from public.orders where id=$1',[id(8004)]);

    // The capacity RPC is shop-owner scoped; restore the shop JWT after the
    // preceding Rider RLS probe before asserting revoked-membership denial.
    await as(id(101));
    await rejects(
      db.query('select public.qg_shop_rider_capacity($1)',[id(21)]),
      /accepted shop Rider membership required/,
      'revoked Rider capacity is no longer visible to the shop'
    );
    await as(id(103));
    const revokedRoster=(await db.query('select public.qg_rider_shop_memberships() result')).rows[0].result;
    eq(revokedRoster[0].status,'revoked','Rider roster retains the revoked membership state');
    ok(Boolean(revokedRoster[0].last_revoked_at),'Rider roster preserves the revocation boundary for existing assigned work');
    eq(revoked.existing_assignments_retained,true,'already assigned work remains visible for safe completion');
     eq((await db.query("select public.qg_rider_mark_arrival($1,'shop',null,null) result",[id(31)])).rows[0].result,'shop',
       'pre-revocation merchant work remains actionable after membership revocation');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(31)]),1,'Rider retains item details for its pre-revocation assigned order');
    eq(await count('select count(*)::int n from public.payments where order_id=$1',[id(31)]),0,'Rider cannot read customer payment details for its assigned order');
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
    await db.query('insert into public.order_items(order_id,product_id) values($1,$2)',[id(9002),id(601)]);
    await as(id(103));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(9002)]),0,'Rider cannot read a merchant assignment created after the shop membership was revoked');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(9002)]),0,'Rider cannot read delivery address/details when the parent merchant order is hidden after revocation');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(9002)]),0,'Rider cannot read item details when the parent merchant order is hidden after revocation');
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
     await rejects(
       db.query("select public.qg_rider_mark_arrival($1,'shop',null,null)",[id(9002)]),
       /order unavailable/,
       'Rider action RPC rejects a revoked-gap assignment after re-acceptance'
     );
     eq((await db.query("select public.qg_rider_mark_arrival($1,'shop',null,null) result",[id(31)])).rows[0].result,'shop',
       'pre-revocation assignment remains actionable after re-acceptance');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(31)]),1,'pre-revocation assignments remain visible after re-acceptance');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(9002)]),0,'revoked-gap item details remain hidden after re-acceptance');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(9002)]),0,'revoked-gap delivery details remain hidden after re-acceptance');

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
    await rejects(
      db.query('select public.qg_shop_rider_capacity($1)',[id(21)]),
      /permission denied/,
      'anonymous capacity inspection is denied'
    );
    await rejects(
      db.query('select public.qg_shop_rider_memberships()'),
      /permission denied/,
      'anonymous users cannot read merchant Rider capacity or roster data'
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
    const batchRoster=(await db.query('select public.qg_shop_rider_memberships() result')).rows[0].result;
    eq(batchRoster.length,1,'shop capacity roster remains limited to the current shop');
    eq(Number(batchRoster[0].active_order_count),25,'shop roster counts all twenty-five active assignments for its own Rider');
    eq(Number(batchRoster[0].max_active_orders),30,'shop roster reports the configured thirty-order capacity');
    eq(Number(batchRoster[0].remaining_active_capacity),5,'shop roster reports five remaining slots after the batch');
    await db.exec('reset role');
    await db.query("update public.queuego_platform_rules set value='30'::jsonb where rule_key='merchant_rider.max_batch_orders'");
    await as(id(102));
    const capacityPreview=(await db.query(
      'select public.qg_shop_rider_capacity($1) result',[id(22)]
    )).rows[0].result;
    eq({
      active_order_count:Number(capacityPreview.active_order_count),
      max_active_orders:Number(capacityPreview.max_active_orders),
      remaining_capacity:Number(capacityPreview.remaining_capacity),
      has_active_other_work:capacityPreview.has_active_other_work,
      max_batch_orders:Number(capacityPreview.max_batch_orders),
      can_accept_more:capacityPreview.can_accept_more
    },{
      active_order_count:25,
      max_active_orders:30,
      remaining_capacity:5,
      has_active_other_work:false,
      max_batch_orders:30,
      can_accept_more:true
    },'owner-scoped capacity preview matches the authoritative active and transport limits');
    await as(id(101));
    await rejects(
      db.query('select public.qg_shop_rider_capacity($1)',[id(22)]),
      /accepted shop Rider membership required/,
      'another shop cannot inspect a Rider capacity preview without its own accepted membership'
    );
    await as(id(102));
    await db.exec('reset role');
    await db.query("update public.queuego_platform_rules set value='500'::jsonb where rule_key='merchant_rider.max_batch_orders'");
    await db.query(
      "insert into public.shop_rider_memberships(id,shop_id,rider_id,status) values($1,$2,$3,'pending')",
      [id(903),id(11),id(22)]
    );
    await as(id(101));
    const isolatedRoster=(await db.query('select public.qg_shop_rider_memberships() result')).rows[0].result;
    const otherShopRider=isolatedRoster.find(m=>m.rider_id===id(22));
    ok(Boolean(otherShopRider),'current shop can see only its own invitation for the existing Rider');
    eq(Number(otherShopRider.active_order_count),0,'current shop roster does not reveal the Rider twenty-five active orders at another shop');
    eq(Number(otherShopRider.remaining_active_capacity),30,'other-shop active work is not included in this shop capacity read model');
    await db.exec('reset role');
    await db.query('delete from public.shop_rider_memberships where id=$1',[id(903)]);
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
    await as(id(102));
    const blockedCapacity=(await db.query(
      'select public.qg_shop_rider_capacity($1) result',[id(22)]
    )).rows[0].result;
    eq(blockedCapacity.has_active_other_work,true,'central or other-shop active work blocks additional shop-managed assignments');
    eq(Number(blockedCapacity.remaining_capacity),0,'other active work reports no assignable shop capacity');
    eq(blockedCapacity.can_accept_more,false,'capacity preview mirrors the server other-work guard');
    await as(id(104));
    eq(await count('select count(*)::int n from public.orders'),25,'merchant-mode Rider RLS exposes only the 25 orders assigned by the accepted shop');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(38)]),0,'merchant-mode Rider cannot read central delivery details');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(37)]),0,'Rider cannot read a merchant order from a shop where the membership is revoked');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(38)]),0,'central assignment is hidden while the Rider has an accepted merchant membership');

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


    // Authoritative checkout integration: quote and order creation use the same saved shop policy.
    await as(id(101));
    await db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[true,100,30]);
    const checkoutPolicy=(await db.query(
      'select merchant_free_delivery_enabled enabled,merchant_free_delivery_minimum::float8 minimum,merchant_free_delivery_max_subsidy::float8 cap from public.shop_profiles where id=$1',
      [id(11)]
    )).rows[0];
    eq(checkoutPolicy,{enabled:true,minimum:100,cap:30},'checkout shop policy is enabled with the exact minimum and cap');
    const checkoutInvite=(await db.query('select public.qg_shop_invite_rider($1) result',['0810000004'])).rows[0].result;
    eq(checkoutInvite.status,'pending','shop invites an existing synthetic Queue Rider');
    await as(id(109));
    const checkoutAccepted=(await db.query('select public.qg_rider_shop_invitation_action($1,true) result',[checkoutInvite.membership_id])).rows[0].result;
    eq(checkoutAccepted.status,'accepted','existing Queue Rider accepts shop membership');

    await as(id(108));
    const checkoutQuote=(await db.query(
      'select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4) result',
      [id(11),JSON.stringify([{product_id:id(601),qty:1}]),15.01,103.01]
    )).rows[0].result;
    eq(Number(checkoutQuote.customer_delivery_fee),0,'eligible quote shows zero customer delivery fee');
    eq(Number(checkoutQuote.store_subsidy_amount),30,'eligible quote reserves full base Rider payout');
    eq(Number(checkoutQuote.rider_delivery_payout),30,'eligible quote preserves Rider payout');
    eq(checkoutQuote.free_delivery_eligible,true,'checkout quote marks the full subsidy eligible');
    eq(checkoutQuote.free_delivery_applied,true,'checkout quote applies the full subsidy to the customer total');

    const checkoutOrder=(await db.query(
      'select public.queuego_place_cash_order($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9) result',
      [id(7777),id(11),JSON.stringify([{product_id:id(601),qty:1}]),15.01,103.01,'Synthetic checkout address',100,0,'Checkout-funded synthetic test']
    )).rows[0].result;
    console.log('CHECKOUT_DIAGNOSTIC '+JSON.stringify({checkoutPolicy,checkoutQuote,checkoutOrder}));
    eq(checkoutOrder.id,id(7777),'existing cash-order wrapper creates checkout-funded order');
    eq(checkoutOrder.status,'searching_rider','checkout retains existing Central Rider search state');
    eq(Number(checkoutOrder.delivery_fee),0,'checkout charges zero customer delivery fee');
    eq(Number(checkoutOrder.total_amount),100,'checkout total contains merchandise subtotal only');
    eq(Number(checkoutOrder.gp_amount),10,'checkout preserves fixed 10% per-order GP');
    eq(checkoutOrder.free_delivery_applied,true,'checkout snapshots store funding');
    eq(Number(checkoutOrder.store_subsidy_amount),30,'checkout snapshots per-order subsidy');
    eq(Number(checkoutOrder.rider_delivery_payout),30,'checkout preserves original Rider payout');
    const checkoutSnapshot=await rowPrivileged(
      'select delivery_fee::float8 delivery_fee,total_amount::float8 total_amount,rider_delivery_payout::float8 rider_delivery_payout,merchant_delivery_funded,merchant_delivery_subsidy_amount::float8 subsidy,gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=$1',
      [id(7777)]
    );
    eq(checkoutSnapshot,{delivery_fee:0,total_amount:100,rider_delivery_payout:30,merchant_delivery_funded:true,subsidy:30,gp_rate:10,gp_amount:10},
      'checkout persists customer fee, store subsidy, Rider payout and GP snapshots together');
    eq(await rowPrivileged('select status,amount::float8 amount from public.payments where order_id=$1',[id(7777)]),
      {status:'pending',amount:100},'pending cash payment uses post-subsidy customer total');
    eq(await rowPrivileged('select status,delivery_fee::float8 delivery_fee from public.deliveries where order_id=$1',[id(7777)]),
      {status:'pending',delivery_fee:0},'delivery row stores customer fee while order preserves Rider payout');
    eq(await countPrivileged('select count(*)::int n from public.order_items where order_id=$1',[id(7777)]),1,
      'existing checkout creates exactly one order item');

    const checkoutReplay=(await db.query(
      'select public.queuego_place_cash_order($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9) result',
      [id(7777),id(11),JSON.stringify([{product_id:id(601),qty:1}]),15.01,103.01,'Synthetic checkout address',100,0,'Checkout-funded synthetic test']
    )).rows[0].result;
    eq(checkoutReplay.replayed,true,'cash-order retry returns committed subsidy snapshot');
    eq(await countPrivileged('select count(*)::int n from public.orders where id=$1',[id(7777)]),1,'retry does not duplicate order');
    eq(await countPrivileged('select count(*)::int n from public.payments where order_id=$1',[id(7777)]),1,'retry does not duplicate payment');
    eq(await countPrivileged('select count(*)::int n from public.deliveries where order_id=$1',[id(7777)]),1,'retry does not duplicate delivery');

    // A later policy disable cannot rewrite a subsidy already promised at checkout.
    await as(id(101));
    await db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[false,0,null]);
    const beforeAssignNotifications=await countPrivileged('select count(*)::int n from public.notifications where user_id=$1',[id(9)]);
    const checkoutAssignment=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],false) result',
      [id(7800),id(24),[id(7777)]]
    )).rows[0].result;
    eq(checkoutAssignment.assigned_count,1,'shop assigns checkout-funded order to accepted existing Rider');
    eq(checkoutAssignment.store_funded_free_delivery,true,'assignment reports preserved checkout subsidy');
    eq(Number(checkoutAssignment.store_funded_order_count),1,'assignment reports one funded order');
    const assignedCheckout=(await db.query(
      'select status,delivery_assignment_source,delivery_fee::float8 delivery_fee,total_amount::float8 total_amount,rider_delivery_payout::float8 rider_delivery_payout,merchant_delivery_funded,merchant_delivery_subsidy_amount::float8 subsidy from public.orders where id=$1',
      [id(7777)]
    )).rows[0];
    eq(assignedCheckout,{status:'rider_assigned',delivery_assignment_source:'merchant',delivery_fee:0,total_amount:100,rider_delivery_payout:30,merchant_delivery_funded:true,subsidy:30},
      'assignment preserves checkout snapshot without deducting subsidy twice');
    eq((await db.query('select amount::float8 amount,status from public.payments where order_id=$1',[id(7777)])).rows[0],
      {amount:100,status:'pending'},'assignment leaves adjusted pending payment unchanged');
    eq((await db.query('select delivery_fee::float8 delivery_fee,status from public.deliveries where order_id=$1',[id(7777)])).rows[0],
      {delivery_fee:0,status:'assigned'},'assignment preserves zero customer fee');
    const checkoutAssignReplay=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],false) result',
      [id(7800),id(24),[id(7777)]]
    )).rows[0].result;
    eq(checkoutAssignReplay.replayed,true,'assignment receipt makes checkout-funded assignment idempotent');
    eq(await countPrivileged('select count(*)::int n from public.notifications where user_id=$1',[id(9)]),
      beforeAssignNotifications+1,'assignment replay does not duplicate Rider notification');
    await db.exec('reset role');
    await db.exec('grant select on public.order_items to authenticated,service_role');
    await as(id(109));
    const orderItemPrivilegeDiag=(await db.query("select current_user,session_user,has_table_privilege(current_user,'public.order_items','SELECT') granted")).rows[0];
    if(orderItemPrivilegeDiag.granted!==true) throw new Error('authenticated order_items SELECT grant missing: '+JSON.stringify(orderItemPrivilegeDiag));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(7777)]),1,'assigned Rider sees own order');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(7777)]),1,'assigned Rider sees own order item under RLS');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(7777)]),1,'assigned Rider sees own delivery under RLS');
    await as(id(103));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(7777)]),0,'another Rider cannot read this merchant assignment');

    await as(id(101));
    await db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[true,100,20]);
    await as(id(110));
    const checkoutCappedQuote=(await db.query(
      'select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4) result',
      [id(11),JSON.stringify([{product_id:id(601),qty:1}]),15.01,103.01]
    )).rows[0].result;
    eq(Number(checkoutCappedQuote.customer_delivery_fee),30,'insufficient cap quotes normal fee');
    eq(checkoutCappedQuote.free_delivery_applied,false,'insufficient cap will not be applied');
    await rejects(
      db.query('select public.queuego_place_cash_order($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9)',
        [id(7778),id(11),JSON.stringify([{product_id:id(601),qty:1}]),15.01,103.01,'Synthetic stale quote address',100,0,'Stale quote test']),
      /price or delivery fee changed/,'stale zero-fee client quote cannot bypass a lower subsidy cap'
    );
    eq(await countPrivileged('select count(*)::int n from public.orders where id=$1',[id(7778)]),0,'rejected stale quote creates no order');
    const cappedOrder=(await db.query(
      'select public.queuego_place_cash_order($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9) result',
      [id(7778),id(11),JSON.stringify([{product_id:id(601),qty:1}]),15.01,103.01,'Synthetic capped quote address',100,30,'Capped policy test']
    )).rows[0].result;
    eq(Number(cappedOrder.delivery_fee),30,'cap-ineligible checkout retains standard delivery fee');
    eq(Number(cappedOrder.total_amount),130,'cap-ineligible checkout retains standard total');
    eq(cappedOrder.free_delivery_applied,false,'cap-ineligible checkout has no subsidy snapshot');
    eq(Number(cappedOrder.store_subsidy_amount),0,'cap-ineligible checkout subsidy is zero');
    eq(cappedOrder.rider_delivery_payout,null,'ordinary checkout does not invent a Rider payout snapshot');

    await as(id(101));
    await db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[true,200,30]);
    await as(id(111));
    const minimumQuote=(await db.query(
      'select public.queuego_quote_cash_order($1,$2::jsonb,$3,$4) result',
      [id(11),JSON.stringify([{product_id:id(601),qty:1}]),15.01,103.01]
    )).rows[0].result;
    eq(Number(minimumQuote.customer_delivery_fee),30,'below-minimum checkout quote keeps normal fee');
    eq(minimumQuote.free_delivery_reason,'minimum_order_not_met','below-minimum checkout has explicit reason');
    const minimumOrder=(await db.query(
      'select public.queuego_place_cash_order($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9) result',
      [id(7779),id(11),JSON.stringify([{product_id:id(601),qty:1}]),15.01,103.01,'Synthetic minimum address',100,30,'Below minimum test']
    )).rows[0].result;
    eq(Number(minimumOrder.delivery_fee),30,'below-minimum order creation retains standard fee');
    eq(minimumOrder.free_delivery_applied,false,'below-minimum order has no store-funded snapshot');
    eq(Number(minimumOrder.store_subsidy_amount),0,'below-minimum order subsidy is zero');


    // Multi-profile owner regression: Native loadShop and all seven backend RPCs
    // must resolve the same newest active shop, including equal-created_at ties.
    await db.exec('reset role');
    const tiedShopCreatedAt='2026-12-02T00:00:00Z';
    await db.query(
      "insert into public.shop_profiles(id,user_id,shop_name,phone,public_category,status,delivery_enabled,created_at,updated_at) values($1,$3,'Shop One Profile A','0810000013','food','active',true,$4,$4),($2,$3,'Shop One Profile B','0810000014','food','active',true,$4,$4)",
      [id(13),id(14),id(1),tiedShopCreatedAt]
    );
    await db.query(
      "insert into public.users(id,auth_user_id,name,phone,role,status) values($1,$2,'Multi-profile Rider','0810000120','rider','active')",
      [id(120),id(1120)]
    );
    await db.query(
      "insert into public.rider_profiles(id,user_id,status,rider_name) values($1,$2,'active','Multi-profile Rider')",
      [id(121),id(120)]
    );
    await as(id(101));
    const multiProfileSettings=(await db.query('select public.qg_shop_delivery_settings() result')).rows[0].result;
    eq(multiProfileSettings.shop_id,id(14),'shop settings RPC selects the same newest profile as Native loadShop, with UUID tie-break');
    eq((await db.query('select public.qg_shop_rider_memberships() result')).rows[0].result.length,0,
      'newest profile roster does not leak memberships from the older profile');
    const multiProfileInvite=(await db.query(
      'select public.qg_shop_invite_rider($1) result',['0810000120']
    )).rows[0].result;
    eq(multiProfileInvite.shop_id,id(14),'Rider invitation is created under the newest active shop');
    await db.exec('reset role');
    eq(await count(
      'select count(*)::int n from public.shop_rider_memberships where shop_id=$1 and rider_id=$2',
      [id(13),id(121)]
    ),0,'invitation does not create a membership on the tied older profile');
    await as(id(101));

    await as(id(1120));
    const multiProfileAccepted=(await db.query(
      'select public.qg_rider_shop_invitation_action($1,true) result',[multiProfileInvite.membership_id]
    )).rows[0].result;
    eq(multiProfileAccepted.status,'accepted','existing Queue Rider accepts the newest-profile invitation');
    await as(id(101));
    const multiProfileRoster=(await db.query('select public.qg_shop_rider_memberships() result')).rows[0].result;
    eq(multiProfileRoster.length,1,'shop roster reads only the newest active profile');
    eq(multiProfileRoster[0].rider_id,id(121),'newest-profile roster contains the invited existing Rider');
    const multiProfileCapacity=(await db.query(
      'select public.qg_shop_rider_capacity($1) result',[id(121)]
    )).rows[0].result;
    eq(multiProfileCapacity.shop_id,id(14),'capacity preview resolves the same newest active shop');

    await db.query('select public.qg_shop_update_delivery_settings($1,$2,$3)',[true,0,null]);
    await db.exec('reset role');
    const newestProfilePolicy=(await db.query(
      'select merchant_free_delivery_enabled enabled,merchant_free_delivery_minimum::float8 minimum,merchant_free_delivery_max_subsidy::float8 cap from public.shop_profiles where id=$1',
      [id(14)]
    )).rows[0];
    eq(newestProfilePolicy,{enabled:true,minimum:0,cap:null},
      'free-delivery policy updates the same newest profile selected by Native');
    const originalProfilePolicy=(await db.query(
      'select merchant_free_delivery_enabled enabled,merchant_free_delivery_minimum::float8 minimum,merchant_free_delivery_max_subsidy::float8 cap from public.shop_profiles where id=$1',
      [id(11)]
    )).rows[0];
    eq(originalProfilePolicy,{enabled:true,minimum:200,cap:30},
      'updating the newest profile does not mutate the older active shop profile');
    await as(id(101));

    await db.exec('reset role');
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,rider_delivery_payout,pickup_address,delivery_address) values($1,'QT-SM-MULTI-PROFILE',$2,$3,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,130,30,30,'Shop One Profile B','Multi-profile Customer')",
      [id(9903),id(14),id(5)]
    );
    await db.query(
      "insert into public.payments(order_id,status,amount,payment_method) values($1,'pending',130,'cash')",
      [id(9903)]
    );
    await db.query(
      "insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',30)",
      [id(9903)]
    );
    await db.query("insert into public.queuego_cash_order_locks(order_id) values($1)",[id(9903)]);
    await as(id(101));
    const multiProfileAssignment=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],false) result',
      [id(9904),id(121),[id(9903)]]
    )).rows[0].result;
    eq(multiProfileAssignment.assigned_count,1,'assignment RPC assigns an order from the same newest active shop');
    const assignedMultiProfileOrder=(await db.query(
      'select shop_id,rider_id,status,delivery_assignment_source,gp_rate::float8 gp_rate,gp_amount::float8 gp_amount from public.orders where id=$1',
      [id(9903)]
    )).rows[0];
    eq(assignedMultiProfileOrder,{
      shop_id:id(14),rider_id:id(121),status:'rider_assigned',
      delivery_assignment_source:'merchant',gp_rate:10,gp_amount:10
    },'newest-profile assignment preserves per-order GP and merchant-only assignment');

    const multiProfileRevoked=(await db.query(
      'select public.qg_shop_revoke_rider($1) result',[id(121)]
    )).rows[0].result;
    eq(multiProfileRevoked.status,'revoked','revoke RPC revokes membership on the same newest active shop');
    const multiProfileRevokedRoster=(await db.query('select public.qg_shop_rider_memberships() result')).rows[0].result;
    eq(multiProfileRevokedRoster.length,1,'newest shop roster retains its revoked membership audit row');
    eq(multiProfileRevokedRoster[0].status,'revoked','newest shop roster reports the revoked membership');
    await rejects(
      db.query('select public.qg_shop_rider_capacity($1)',[id(121)]),
      /accepted shop Rider membership required/,
      'revoked membership cannot obtain new shop delivery capacity'
    );
    await db.exec('reset role');
    eq(await count(
      'select count(*)::int n from public.shop_rider_memberships where shop_id=$1 and rider_id=$2',
      [id(11),id(21)]
    ),1,'multi-profile invitation and revocation leave the original shop membership untouched');
    await as(id(1120));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(9903)]),1,
      'Rider retains pre-revocation assignment for safe completion');
    await db.exec('reset role');
    await db.exec('reset role');
    await db.query(
      "insert into public.users(id,auth_user_id,name,phone,role,status) values($1,$2,'Multi-shop Rider','0810000125','rider','active')",
      [id(125),id(1125)]
    );
    await db.query(
      "insert into public.rider_profiles(id,user_id,status,rider_name) values($1,$2,'active','Multi-shop Rider')",
      [id(126),id(125)]
    );
    await as(id(101));
    const multiShopOneInvite=(await db.query('select public.qg_shop_invite_rider($1) result',['0810000125'])).rows[0].result;
    await as(id(1125));
    const multiShopOneAccepted=(await db.query(
      'select public.qg_rider_shop_invitation_action($1,true) result',[multiShopOneInvite.membership_id]
    )).rows[0].result;
    eq(multiShopOneAccepted.status,'accepted','new existing-app Rider accepts the first shop invitation');
    await as(id(102));
    const multiShopTwoInvite=(await db.query('select public.qg_shop_invite_rider($1) result',['0810000125'])).rows[0].result;
    await as(id(1125));
    const multiShopTwoAccepted=(await db.query(
      'select public.qg_rider_shop_invitation_action($1,true) result',[multiShopTwoInvite.membership_id]
    )).rows[0].result;
    eq(multiShopTwoAccepted.status,'accepted','same existing Queue Rider accepts a second shop invitation');
    const twoShopRoster=(await db.query('select public.qg_rider_shop_memberships() result')).rows[0].result;
    eq(twoShopRoster.map(row=>row.shop_id).sort(),[id(12),id(14)].sort(),
      'existing Queue Rider account retains both accepted shop memberships');

    await db.exec('reset role');
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,rider_delivery_payout,pickup_address,delivery_address) values($1,'QT-SM-MULTI-SHOP-RLS',$2,$3,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,130,30,30,'Shop Two','Multi-shop Customer')",
      [id(9905),id(12),id(5)]
    );
    await db.query(
      "insert into public.order_items(order_id,product_id,item_type,item_name,description,quantity,unit_price,total_price) values($1,$2,'product','Other Shop Food','Multi-shop RLS fixture',1,100,100)",
      [id(9905),id(604)]
    );
    await db.query(
      "insert into public.payments(order_id,status,amount,payment_method) values($1,'pending',130,'cash')",
      [id(9905)]
    );
    await db.query(
      "insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',30)",
      [id(9905)]
    );
    await db.query("insert into public.queuego_cash_order_locks(order_id) values($1)",[id(9905)]);
    await db.query(
      "insert into public.orders(id,order_number,shop_id,customer_id,order_type,fulfillment_vertical,status,payment_status,sales_channel,subtotal,total_amount,delivery_fee,pickup_address,delivery_address) values($1,'QT-SM-CROSS-SHOP-UNASSIGNED',$2,$3,'shopping','food','searching_rider','unpaid','QUEUEGO_DELIVERY',100,130,30,'Shop One','Cross-shop Customer')",
      [id(9907),id(14),id(5)]
    );
    await db.query(
      "insert into public.order_items(order_id,product_id,item_type,item_name,description,quantity,unit_price,total_price) values($1,$2,'product','Unassigned Other Shop Item','Cross-shop isolation fixture',1,100,100)",
      [id(9907),id(605)]
    );
    await db.query(
      "insert into public.deliveries(order_id,rider_id,status,delivery_fee) values($1,null,'pending',30)",
      [id(9907)]
    );
    await db.query(
      "insert into public.payments(order_id,status,amount,payment_method) values($1,'pending',130,'cash')",
      [id(9907)]
    );
    await as(id(102));
    const multiShopSecondAssignment=(await db.query(
      'select public.qg_shop_assign_orders($1,$2,$3::uuid[],false) result',
      [id(9906),id(126),[id(9905)]]
    )).rows[0].result;
    eq(multiShopSecondAssignment.assigned_count,1,
      'second shop can assign its order to the same Rider who has both accepted memberships');
    await as(id(1125));
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(9905)]),1,
      'a Rider with two accepted shops can read the matching second-shop assignment');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(9905)]),1,
      'matching second-shop order items remain visible to the assigned Rider');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(9905)]),1,
      'matching second-shop delivery details remain visible to the assigned Rider');
    eq(await count('select count(*)::int n from public.payments where order_id=$1',[id(9905)]),0,
      'multiple shop membership never grants Rider access to payment rows');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(9907)]),0,
      'two accepted shop memberships do not expose an unassigned order');
    eq(await count('select count(*)::int n from public.order_items where order_id=$1',[id(9907)]),0,
      'two accepted shop memberships do not expose unassigned order items');
    eq(await count('select count(*)::int n from public.deliveries where order_id=$1',[id(9907)]),0,
      'two accepted shop memberships do not expose unassigned delivery details');
    eq(await count('select count(*)::int n from public.payments where order_id=$1',[id(9907)]),0,
      'two accepted shop memberships do not expose unassigned payment rows');
    eq(await count('select count(*)::int n from public.orders where id=$1',[id(9903)]),0,
      'the same Rider cannot read another Rider assignment within an accepted shop');
    await db.exec('reset role');

    const pendingShopCreatedAt='2026-12-03T00:00:00Z';
    await db.query(
      "insert into public.shop_profiles(id,user_id,shop_name,phone,public_category,status,delivery_enabled,created_at,updated_at) values($1,$2,'Newest Pending Shop','0810000015','food','pending',true,$3,$3)",
      [id(15),id(1),pendingShopCreatedAt]
    );
    await as(id(101));
    await rejects(
      db.query('select public.qg_shop_delivery_settings()'),
      /active shop login required/,
      'newest non-archived pending profile blocks fallback to an older active shop'
    );
    await rejects(
      db.query('select public.qg_shop_invite_rider($1)',['0810000120']),
      /active shop login required/,
      'invitation cannot silently target an older active profile than the Native Merchant loader selected'
    );

    console.log(JSON.stringify({
      checks,
      failures:0,
      scope:'isolated shop/rider membership and detail-row RLS, invite/accept/revoke, 25-order configurable batch and active capacity, authoritative cash-checkout subsidy integration, immutable Rider payout, stale-quote rejection, central-flow preservation, per-order GP and receipt idempotency'
    }));
  }finally{
    await db.close();
  }
})().catch(error=>{
  console.error(error);
  process.exitCode=1;
});
