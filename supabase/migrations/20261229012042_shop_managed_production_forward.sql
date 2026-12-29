-- Production forward composition. Preserve live timeout/Express guards; no historical ledger rewrites.
begin;
-- QueueGo shop-managed delivery, additive backend extension.
-- Reuses public.users/public.rider_profiles and the existing Queue Rider account/app.
-- One membership row carries invitation + accepted/rejected/revoked state.
-- No new rider recruitment flow, dispatch app, payment ledger or settlement path.

do $preflight$
begin
  if to_regclass('public.users') is null
     or to_regclass('public.shop_profiles') is null
     or to_regclass('public.rider_profiles') is null
     or to_regclass('public.orders') is null
     or to_regclass('public.order_items') is null
     or to_regclass('public.deliveries') is null
     or to_regclass('public.payments') is null
     or to_regclass('public.notifications') is null
     or to_regclass('public.audit_logs') is null
     or to_regclass('public.qg_merchant_action_receipts') is null then
    raise exception 'shop-managed delivery prerequisites are missing';
  end if;
  if to_regprocedure('public.get_my_user_id()') is null
     or to_regprocedure('public.get_my_role()') is null
     or to_regprocedure('public.is_active_admin()') is null then
    raise exception 'QueueGo identity/admin helpers are missing';
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='order_items' and policyname='order_items_shop_select')
     or not exists (select 1 from pg_policies where schemaname='public' and tablename='deliveries' and policyname='deliveries_shop_select')
     or not exists (select 1 from pg_policies where schemaname='public' and tablename='payments' and policyname='payments_shop_select')
     or not exists (select 1 from pg_policies where schemaname='public' and tablename='orders' and policyname='orders_rider_select') then
    raise exception 'existing shop order-detail RLS policies are required';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='rider_delivery_payout'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='gp_rate'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='gp_amount'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='shop_profiles' and column_name='delivery_enabled'
  ) then
    raise exception 'existing per-order Rider payout / GP snapshots and shop Delivery opt-in are required';
  end if;
end
$preflight$;

-- The live cash guards are source-locked: fail closed if Production has drifted
-- from the reviewed 2026-11-21 snapshots. Payment guard retains its existing
-- pending-payment merchant_order_edit path; delivery guard is extended narrowly.
do $cash_guard_preflight$
begin
  if to_regprocedure('public.queuego_guard_cash_order()') is null
     or to_regprocedure('public.queuego_guard_cash_payment()') is null
     or to_regprocedure('public.queuego_guard_cash_delivery()') is null then
    raise exception 'QueueGo cash order/payment/delivery guards are required';
  end if;
  if md5(pg_get_functiondef('public.queuego_guard_cash_order()'::regprocedure))
       <> '508ecc452964a37e3404d1f3ee0d1691'
     or md5(pg_get_functiondef('public.queuego_guard_cash_payment()'::regprocedure))
       <> 'bed1963f5bcad80964100f1424376250'
     or md5(pg_get_functiondef('public.queuego_guard_cash_delivery()'::regprocedure))
       <> '79cb1e100b088c1fef1f0b3c83f1eb0e' then
    raise exception 'QueueGo cash guard source drift; reconcile before shop-managed delivery';
  end if;
  if to_regprocedure('public.queuego_rule_numeric(text,numeric,timestamptz)') is null then
    raise exception 'QueueGo platform numeric rule helper is required';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='orders' and policyname='orders_rider_select'
  ) then
    raise exception 'existing Rider order RLS policy is required';
  end if;
end
$cash_guard_preflight$;



create table if not exists qg_private.shop_managed_rollout_backup (
 signature text primary key, definition text not null, captured_at timestamptz not null default now()
);
alter table qg_private.shop_managed_rollout_backup enable row level security;
revoke all on qg_private.shop_managed_rollout_backup from public,anon,authenticated;
insert into qg_private.shop_managed_rollout_backup(signature,definition)
select p.oid::regprocedure::text,pg_get_functiondef(p.oid) from pg_proc p
where p.oid in ('public.queuego_guard_cash_order()'::regprocedure,'public.queuego_guard_cash_delivery()'::regprocedure,'public.queuego_guard_cash_payment()'::regprocedure)
on conflict(signature) do nothing;

alter table public.orders
  add column if not exists delivery_assignment_source text not null default 'central',
  add column if not exists merchant_delivery_funded boolean not null default false,
  add column if not exists merchant_delivery_subsidy_amount numeric not null default 0;

do $constraints$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.orders'::regclass
      and conname='orders_delivery_assignment_source_check'
  ) then
    alter table public.orders
      add constraint orders_delivery_assignment_source_check
      check (delivery_assignment_source in ('central','merchant'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.orders'::regclass
      and conname='orders_merchant_delivery_subsidy_nonnegative'
  ) then
    alter table public.orders
      add constraint orders_merchant_delivery_subsidy_nonnegative
      check (merchant_delivery_subsidy_amount >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.orders'::regclass
      and conname='orders_merchant_delivery_funding_consistent'
  ) then
    alter table public.orders
      add constraint orders_merchant_delivery_funding_consistent
      check (merchant_delivery_funded or merchant_delivery_subsidy_amount = 0);
  end if;
end
$constraints$;

create table if not exists public.shop_rider_memberships (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shop_profiles(id) on delete cascade,
  rider_id uuid not null references public.rider_profiles(id) on delete restrict,
  status text not null default 'pending'
    check (status in ('pending','accepted','rejected','revoked')),
  invited_by uuid references public.users(id) on delete set null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  last_revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(shop_id,rider_id),
  check (accepted_at is null or status in ('accepted','revoked')),
  check (revoked_at is null or status='revoked')
);


-- Extend the exact reviewed cash guards without weakening their other paths.
-- The new branch is callable only from the ownership-checked shop RPC.
CREATE OR REPLACE FUNCTION public.queuego_guard_cash_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_role text;v_own_rider uuid;
begin
  if old.fulfillment_vertical='ride' and current_setting('queuego.ride_action',true)='rpc' then return new; end if;
  if not exists(select 1 from public.queuego_cash_order_locks where order_id=old.id) then
    return new;
  end if;

  if current_setting('queuego.market_recalc',true)='on'
     and old.market_order_id is not null
     and new.market_order_id=old.market_order_id then
    return new;
  end if;

  -- P0: trusted cron-only order terminalization; preserve all other cash guards.
  IF session_user='postgres' AND current_setting('queuego.timeout_cancel',true)='600s-v1' AND old.status='searching_rider' AND new.status='cancelled'
  AND ((old.sales_channel='QUEUEGO_DELIVERY' AND old.order_type='shopping')
    OR (old.fulfillment_vertical='express' AND old.order_type='service'
        AND old.sales_channel IS NULL AND old.shop_id IS NULL))
  AND old.market_order_id IS NULL AND old.rider_id IS NULL AND new.rider_id IS NULL
  AND old.rider_assigned_at IS NULL AND new.rider_assigned_at IS NULL
  AND old.paid_at IS NULL AND new.paid_at IS NULL AND new.cancelled_at IS NOT NULL
  AND old.created_at IS NOT NULL AND old.rider_search_started_at IS NOT NULL
 AND isfinite(old.created_at) AND isfinite(old.rider_search_started_at)
 AND old.rider_search_started_at>=old.created_at AND old.rider_search_started_at<=clock_timestamp()
 AND (old.merchant_accepted_at IS NULL OR old.rider_search_started_at>=old.merchant_accepted_at)
 AND clock_timestamp()>=old.rider_search_started_at+interval '600 seconds'
  AND (to_jsonb(new)-ARRAY['status','cancelled_at','updated_at']::text[])
     =(to_jsonb(old)-ARRAY['status','cancelled_at','updated_at']::text[])
  THEN RETURN NEW; END IF;
  v_role:=public.get_my_role();

  if current_setting('queuego.merchant_order_edit',true)='on'
     and v_role='shop'
     and new.id=old.id
     and new.status=old.status
     and new.rider_id is not distinct from old.rider_id
     and new.customer_id is not distinct from old.customer_id
     and new.shop_id is not distinct from old.shop_id
     and new.delivery_fee is not distinct from old.delivery_fee
     and new.market_order_id is null
     and old.market_order_id is null then
    return new;
  end if;

  if current_setting('queuego.shop_managed_delivery',true)='rpc'
     and v_role='shop' then
    if old.market_order_id is null
       and new.market_order_id is null
       and old.route_bundle_id is null
       and new.route_bundle_id is null
       and old.delivery_assignment_source='central'
       and new.delivery_assignment_source='merchant'
       and old.merchant_delivery_funded=false
       and coalesce(old.merchant_delivery_subsidy_amount,0)=0
       and old.rider_id is null
       and new.rider_id is not null
       and old.status='searching_rider'
       and new.status='rider_assigned'
       and lower(coalesce(old.order_type,''))='shopping'
       and lower(coalesce(old.fulfillment_vertical,'')) in ('food','grocery')
       and old.sales_channel='QUEUEGO_DELIVERY'
       and new.order_number is not distinct from old.order_number
       and new.customer_id is not distinct from old.customer_id
       and new.shop_id is not distinct from old.shop_id
       and new.order_type is not distinct from old.order_type
       and new.fulfillment_vertical is not distinct from old.fulfillment_vertical
       and new.sales_channel is not distinct from old.sales_channel
       and new.subtotal is not distinct from old.subtotal
       and new.gp_rate is not distinct from old.gp_rate
       and new.gp_amount is not distinct from old.gp_amount
       and new.pickup_address is not distinct from old.pickup_address
       and new.pickup_latitude is not distinct from old.pickup_latitude
       and new.pickup_longitude is not distinct from old.pickup_longitude
       and new.delivery_address is not distinct from old.delivery_address
       and new.delivery_latitude is not distinct from old.delivery_latitude
       and new.delivery_longitude is not distinct from old.delivery_longitude
       and new.created_by is not distinct from old.created_by
       and new.payment_status is not distinct from old.payment_status
       and new.route_bundle_sequence is not distinct from old.route_bundle_sequence
       and new.bundle_original_delivery_fee is not distinct from old.bundle_original_delivery_fee
       and new.bundle_customer_savings is not distinct from old.bundle_customer_savings
       and new.bundle_rider_extra_fee is not distinct from old.bundle_rider_extra_fee
       and new.bundle_detour_km is not distinct from old.bundle_detour_km
       and new.bundle_added_minutes is not distinct from old.bundle_added_minutes
       and new.bundle_route_sequence is not distinct from old.bundle_route_sequence
       and new.rider_assigned_at is not null
       and new.merchant_accepted_at is not null
       and new.note is not distinct from (
         '__QT_ORDER_STATUS__=rider_assigned'||E'\n'||
         regexp_replace(coalesce(old.note,''),E'^__QT_ORDER_STATUS__=[^\n]*\n?','','g')
       )
       and exists (
         select 1
         from public.shop_profiles sp
         join public.users su on su.id=sp.user_id
         where sp.id=old.shop_id
           and sp.user_id=public.get_my_user_id()
           and sp.status='active' and sp.archived_at is null
           and su.role='shop' and su.status='active'
       )
       and exists (
         select 1
         from public.rider_profiles rp
         join public.users ru on ru.id=rp.user_id
         where rp.id=new.rider_id
           and rp.status='active'
           and ru.role='rider' and ru.status='active'
       )
       and exists (
         select 1 from public.shop_rider_memberships m
         where m.shop_id=old.shop_id
           and m.rider_id=new.rider_id
           and m.status='accepted'
       )
       and (
         (
           new.merchant_delivery_funded=false
           and new.merchant_delivery_subsidy_amount=0
           and new.delivery_fee is not distinct from old.delivery_fee
           and new.total_amount is not distinct from old.total_amount
           and new.rider_delivery_payout is not distinct from old.rider_delivery_payout
         )
         or
         (
           new.merchant_delivery_funded=true
           and lower(coalesce(old.payment_status,'')) in ('','unpaid','pending','created','awaiting_payment')
           and new.delivery_fee=0
           and new.total_amount=greatest(coalesce(old.total_amount,0)-coalesce(old.delivery_fee,0),0)
           and new.rider_delivery_payout=greatest(coalesce(old.rider_delivery_payout,old.delivery_fee,0),0)
           and new.merchant_delivery_subsidy_amount=greatest(coalesce(old.rider_delivery_payout,old.delivery_fee,0),0)
           and not exists (
             select 1 from public.payments p
             where p.order_id=old.id
               and lower(coalesce(p.status,''))<>'pending'
           )
         )
       ) then
      return new;
    end if;
    raise exception 'shop-managed delivery order assignment rejected';
  end if;

  if v_role='admin' then return new; end if;

  if current_setting('queuego.route_bundle_reprice',true)='on'
     and v_role='rider'
     and old.market_order_id is null
     and new.market_order_id is null then
    select id into v_own_rider
    from public.rider_profiles
    where user_id=public.get_my_user_id();

    if v_own_rider is not null
       and new.order_number is not distinct from old.order_number
       and new.customer_id is not distinct from old.customer_id
       and new.shop_id is not distinct from old.shop_id
       and new.order_type is not distinct from old.order_type
       and new.subtotal is not distinct from old.subtotal
       and new.gp_rate is not distinct from old.gp_rate
       and new.gp_amount is not distinct from old.gp_amount
       and new.pickup_address is not distinct from old.pickup_address
       and new.pickup_latitude is not distinct from old.pickup_latitude
       and new.pickup_longitude is not distinct from old.pickup_longitude
       and new.delivery_address is not distinct from old.delivery_address
       and new.delivery_latitude is not distinct from old.delivery_latitude
       and new.delivery_longitude is not distinct from old.delivery_longitude
       and new.created_by is not distinct from old.created_by
       and (
         (
           old.status='searching_rider' and old.rider_id is null
           and new.status='rider_assigned' and new.rider_id=v_own_rider
           and new.delivery_fee<=old.delivery_fee
           and new.total_amount=old.total_amount-old.delivery_fee+new.delivery_fee
           and new.route_bundle_id is not null
           and new.route_bundle_sequence>1
           and new.bundle_original_delivery_fee=old.delivery_fee
           and new.bundle_customer_savings=old.delivery_fee-new.delivery_fee
           and new.bundle_rider_extra_fee=new.delivery_fee
         )
         or
         (
           old.rider_id=v_own_rider and new.rider_id=old.rider_id
           and new.status=old.status
           and new.delivery_fee=old.delivery_fee
           and new.total_amount=old.total_amount
           and old.route_bundle_id is null
           and new.route_bundle_id is not null
           and new.route_bundle_sequence=1
           and new.bundle_customer_savings=0
           and new.bundle_rider_extra_fee=0
         )
       ) then
      return new;
    end if;
  end if;

  if new.order_number is distinct from old.order_number
     or new.customer_id is distinct from old.customer_id
     or new.shop_id is distinct from old.shop_id
     or new.order_type is distinct from old.order_type
     or new.subtotal is distinct from old.subtotal
     or new.delivery_fee is distinct from old.delivery_fee
     or new.total_amount is distinct from old.total_amount
     or new.gp_rate is distinct from old.gp_rate
     or new.gp_amount is distinct from old.gp_amount
     or new.pickup_address is distinct from old.pickup_address
     or new.pickup_latitude is distinct from old.pickup_latitude
     or new.pickup_longitude is distinct from old.pickup_longitude
     or new.delivery_address is distinct from old.delivery_address
     or new.delivery_latitude is distinct from old.delivery_latitude
     or new.delivery_longitude is distinct from old.delivery_longitude
     or new.created_by is distinct from old.created_by
     or new.route_bundle_id is distinct from old.route_bundle_id
     or new.route_bundle_sequence is distinct from old.route_bundle_sequence
     or new.bundle_original_delivery_fee is distinct from old.bundle_original_delivery_fee
     or new.bundle_customer_savings is distinct from old.bundle_customer_savings
     or new.bundle_rider_extra_fee is distinct from old.bundle_rider_extra_fee
     or new.bundle_detour_km is distinct from old.bundle_detour_km
     or new.bundle_added_minutes is distinct from old.bundle_added_minutes
     or new.bundle_route_sequence is distinct from old.bundle_route_sequence then
    raise exception 'order financial details are locked';
  end if;

  if new.rider_id is distinct from old.rider_id
     and not (
       v_role='rider'
       and old.rider_id is null
       and (
         (old.status='searching_rider' and new.status='rider_assigned')
         or (old.status='ready' and new.status='assigned')
       )
       and new.rider_id in(
         select id from public.rider_profiles
         where user_id=public.get_my_user_id()
       )
     ) then
    raise exception 'rider assignment is locked';
  end if;

  if new.status is distinct from old.status then
    if v_role='customer' then
      if not (
        old.status in('pending','searching_rider')
        and new.status='cancelled'
        and old.rider_id is null
      ) then
        raise exception 'customer cannot change order status';
      end if;
    elsif v_role='shop' then
      if not (
        (old.status,new.status) in(
          ('pending','searching_rider'),
          ('rider_assigned','preparing'),
          ('preparing','ready'),
          ('pending','accepted'),
          ('accepted','preparing')
        )
        or (
          new.status='cancelled'
          and old.status in(
            'pending','accepted','searching_rider',
            'rider_assigned','preparing','ready','assigned'
          )
        )
      ) then
        raise exception 'invalid shop order transition';
      end if;
    elsif v_role='rider' then
      if not (
        (old.status,new.status) in(
          ('searching_rider','rider_assigned'),
          ('ready','picked_up'),
          ('rider_assigned','picked_up'),
          ('picked_up','in_progress'),
          ('in_progress','completed'),
          ('ready','assigned'),
          ('assigned','picked_up')
        )
        and ((old.status,new.status) <> ('rider_assigned','picked_up')
          or (old.fulfillment_vertical='express' and old.rider_arrived_shop_at is not null
            and exists(select 1 from public.qg_pickup_proofs p
              where p.order_id=old.id and p.rider_id=old.rider_id and p.photo_path is not null)))
        and (
          old.rider_id=new.rider_id
          or (old.rider_id is null and new.rider_id is not null)
        )
      ) then
        raise exception 'invalid rider order transition';
      end if;
    else
      raise exception 'order status change forbidden';
    end if;
  end if;

  return new;
end
$function$;

CREATE OR REPLACE FUNCTION public.queuego_guard_cash_delivery()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_order uuid;v_src public.orders%rowtype;v_role text;
begin
 v_order:=case when tg_op='DELETE' then old.order_id else new.order_id end;

 if current_setting('queuego.ride_reprice',true)='on'
   and tg_op='UPDATE'
   and new.order_id is not distinct from old.order_id
   and new.rider_id is not distinct from old.rider_id
   and new.status is not distinct from old.status
   and new.distance_km is not distinct from old.distance_km
   and new.pickup_address is not distinct from old.pickup_address
   and new.pickup_latitude is not distinct from old.pickup_latitude
   and new.pickup_longitude is not distinct from old.pickup_longitude
   and new.delivery_address is not distinct from old.delivery_address
   and new.delivery_latitude is not distinct from old.delivery_latitude
   and new.delivery_longitude is not distinct from old.delivery_longitude
   and new.delivery_fee=round(old.delivery_fee,0)
   and exists(
     select 1 from public.orders o
     where o.id=old.order_id
       and o.fulfillment_vertical='ride'
       and o.delivery_fee=new.delivery_fee
   )
 then return new; end if;

  -- Only pending unassigned delivery may be closed by trusted cron.
  IF tg_op='UPDATE' AND session_user='postgres' AND current_setting('queuego.timeout_cancel',true)='600s-v1' AND old.status='pending' AND new.status='cancelled'
  AND old.rider_id IS NULL AND new.rider_id IS NULL
  AND (to_jsonb(new)-ARRAY['status','updated_at']::text[])
     =(to_jsonb(old)-ARRAY['status','updated_at']::text[])
  AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id=old.order_id
    AND o.status='cancelled' AND o.cancelled_at IS NOT NULL AND o.rider_id IS NULL)
  THEN RETURN NEW; END IF;
 v_role:=public.get_my_role();
 if v_role='admin' then return case when tg_op='DELETE' then old else new end; end if;
 if not exists(select 1 from public.queuego_cash_order_locks where order_id=v_order) then
   return case when tg_op='DELETE' then old else new end;
 end if;

 if tg_op='INSERT' then
   if current_setting('queuego.v22_transition',true) is distinct from 'rpc' then raise exception 'cash delivery is locked'; end if;
   select * into v_src from public.orders where id=new.order_id;
   if not found or new.rider_id is not null or new.status<>'pending'
      or new.delivery_fee is distinct from v_src.delivery_fee
      or new.pickup_address is distinct from v_src.pickup_address
      or new.pickup_latitude is distinct from v_src.pickup_latitude
      or new.pickup_longitude is distinct from v_src.pickup_longitude
      or new.delivery_address is distinct from v_src.delivery_address
      or new.delivery_latitude is distinct from v_src.delivery_latitude
      or new.delivery_longitude is distinct from v_src.delivery_longitude
   then raise exception 'invalid server delivery insert'; end if;
   return new;
 end if;

 if tg_op='DELETE' then raise exception 'cash delivery is locked'; end if;

 if current_setting('queuego.route_bundle_reprice',true)='on' and v_role='rider'
   and new.order_id is not distinct from old.order_id
   and new.distance_km is not distinct from old.distance_km
   and new.pickup_address is not distinct from old.pickup_address
   and new.pickup_latitude is not distinct from old.pickup_latitude
   and new.pickup_longitude is not distinct from old.pickup_longitude
   and new.delivery_address is not distinct from old.delivery_address
   and new.delivery_latitude is not distinct from old.delivery_latitude
   and new.delivery_longitude is not distinct from old.delivery_longitude
   and new.delivery_fee<=old.delivery_fee
   and exists(
     select 1 from public.orders o
     join public.rider_profiles r on r.id=o.rider_id
     where o.id=old.order_id and o.route_bundle_id is not null
       and r.user_id=public.get_my_user_id()
       and new.rider_id=o.rider_id
       and new.delivery_fee=o.delivery_fee
   )
 then return new; end if;

 if current_setting('queuego.shop_managed_delivery',true)='rpc'
   and v_role='shop'
   and tg_op='UPDATE'
   and old.status='pending'
   and old.rider_id is null
   and new.status='assigned'
   and new.rider_id is not null
   and new.order_id is not distinct from old.order_id
   and new.distance_km is not distinct from old.distance_km
   and new.pickup_address is not distinct from old.pickup_address
   and new.pickup_latitude is not distinct from old.pickup_latitude
   and new.pickup_longitude is not distinct from old.pickup_longitude
   and new.delivery_address is not distinct from old.delivery_address
   and new.delivery_latitude is not distinct from old.delivery_latitude
   and new.delivery_longitude is not distinct from old.delivery_longitude
   and new.note is not distinct from old.note
   and exists (
     select 1
     from public.orders o
     join public.shop_profiles sp on sp.id=o.shop_id
     join public.users su on su.id=sp.user_id
     join public.rider_profiles rp on rp.id=o.rider_id
     join public.users ru on ru.id=rp.user_id
     join public.shop_rider_memberships m on m.shop_id=o.shop_id and m.rider_id=o.rider_id
     where o.id=new.order_id
       and o.delivery_assignment_source='merchant'
       and o.status='rider_assigned'
       and o.rider_id=new.rider_id
       and o.delivery_fee=new.delivery_fee
       and sp.user_id=public.get_my_user_id()
       and sp.status='active' and sp.archived_at is null
       and su.role='shop' and su.status='active'
       and rp.status='active'
       and ru.role='rider' and ru.status='active'
       and m.status='accepted'
   )
 then return new; end if;

 if new.order_id is distinct from old.order_id
 or new.delivery_fee is distinct from old.delivery_fee
 or new.distance_km is distinct from old.distance_km
 or new.pickup_address is distinct from old.pickup_address
 or new.pickup_latitude is distinct from old.pickup_latitude
 or new.pickup_longitude is distinct from old.pickup_longitude
 or new.delivery_address is distinct from old.delivery_address
 or new.delivery_latitude is distinct from old.delivery_latitude
 or new.delivery_longitude is distinct from old.delivery_longitude
 then raise exception 'cash delivery amount and location are locked'; end if;

 return new;
end
$function$;

CREATE OR REPLACE FUNCTION public.queuego_guard_cash_payment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_order uuid;v_role text;
begin
  v_order:=case when tg_op='DELETE' then old.order_id else new.order_id end;
  if not exists(select 1 from public.queuego_cash_order_locks where order_id=v_order) then
    return case when tg_op='DELETE' then old else new end;
  end if;

  if current_setting('queuego.ride_reprice',true)='on'
     and tg_op='UPDATE'
     and new.order_id is not distinct from old.order_id
     and new.payer_id is not distinct from old.payer_id
     and new.payment_method is not distinct from old.payment_method
     and new.status is not distinct from old.status
     and old.status='pending'
     and new.amount=round(old.amount,0)
     and exists(
       select 1 from public.orders o
       where o.id=old.order_id
         and o.fulfillment_vertical='ride'
         and o.total_amount=new.amount
     )
  then return new; end if;

  -- Only pending non-captured cash may be marked cancelled by trusted cron.
  IF tg_op='UPDATE' AND session_user='postgres' AND current_setting('queuego.timeout_cancel',true)='600s-v1' AND old.status='pending' AND new.status='cancelled'
  AND old.payment_method='cash' AND old.paid_at IS NULL
  AND nullif(btrim(old.transaction_reference),'') IS NULL
  AND (to_jsonb(new)-ARRAY['status','updated_at']::text[])
     =(to_jsonb(old)-ARRAY['status','updated_at']::text[])
  AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id=old.order_id
    AND o.status='cancelled' AND o.cancelled_at IS NOT NULL
    AND o.rider_id IS NULL AND o.total_amount=old.amount)
  THEN RETURN NEW; END IF;
  v_role:=public.get_my_role();

  if current_setting('queuego.merchant_order_edit',true)='on'
     and v_role='shop'
     and tg_op='UPDATE'
     and new.order_id is not distinct from old.order_id
     and new.payer_id is not distinct from old.payer_id
     and new.payment_method is not distinct from old.payment_method
     and new.status is not distinct from old.status
     and old.status='pending' then
    return new;
  end if;

  if v_role='admin' then
    return case when tg_op='DELETE' then old else new end;
  end if;

  if current_setting('queuego.route_bundle_reprice',true)='on'
     and v_role='rider' and tg_op='UPDATE'
     and new.order_id is not distinct from old.order_id
     and new.payer_id is not distinct from old.payer_id
     and new.payment_method is not distinct from old.payment_method
     and new.status is not distinct from old.status
     and old.status='pending'
     and new.amount<=old.amount
     and exists(
       select 1 from public.orders o
       join public.rider_profiles r on r.id=o.rider_id
       where o.id=old.order_id and o.route_bundle_id is not null
         and r.user_id=public.get_my_user_id()
         and new.amount=o.total_amount
     ) then
    return new;
  end if;

  if tg_op<>'UPDATE' then raise exception 'cash payment is locked'; end if;

  if new.order_id is distinct from old.order_id
     or new.payer_id is distinct from old.payer_id
     or new.amount is distinct from old.amount
     or new.payment_method is distinct from old.payment_method then
    raise exception 'cash payment amount is locked';
  end if;

  if not (
    (v_role='rider' and old.status='pending' and new.status='paid'
      and exists(
        select 1 from public.orders o
        join public.rider_profiles r on r.id=o.rider_id
        where o.id=old.order_id and o.status='completed'
          and r.user_id=public.get_my_user_id()
      ))
    or
    (old.status='pending' and new.status='cancelled' and exists(
      select 1 from public.orders o
      left join public.shop_profiles s on s.id=o.shop_id
      where o.id=old.order_id and o.status='cancelled'
        and (
          (v_role='customer' and o.customer_id=public.get_my_user_id())
          or
          (v_role='shop' and s.user_id=public.get_my_user_id())
        )
    ))
  ) then
    raise exception 'cash payment status change forbidden';
  end if;

  return new;
end
$function$;

create index if not exists shop_rider_memberships_rider_status_idx
  on public.shop_rider_memberships(rider_id,status,updated_at desc);
create index if not exists shop_rider_memberships_shop_status_idx
  on public.shop_rider_memberships(shop_id,status,updated_at desc);

alter table public.shop_rider_memberships enable row level security;
drop policy if exists shop_rider_memberships_participant_read on public.shop_rider_memberships;
create policy shop_rider_memberships_participant_read
  on public.shop_rider_memberships
  for select to authenticated
  using (
    exists (
      select 1 from public.shop_profiles sp
      where sp.id=shop_rider_memberships.shop_id
        and sp.user_id=public.get_my_user_id()
    )
    or exists (
      select 1 from public.rider_profiles rp
      where rp.id=shop_rider_memberships.rider_id
        and rp.user_id=public.get_my_user_id()
        and rp.status='active'
    )
    or public.is_active_admin()
  );

revoke all on public.shop_rider_memberships from public,anon,authenticated;
grant select on public.shop_rider_memberships to authenticated;

-- The existing central offer/read policies remain intact. This additive policy
-- exposes only merchant-assigned orders linked to the authenticated Rider's own
-- profile and an existing shop membership row (including revoked rows so an
-- already-assigned delivery can be completed safely).
alter table public.orders enable row level security;
alter policy orders_rider_select on public.orders
  using (
    rider_id in (
      select rp.id from public.rider_profiles rp
      where rp.user_id=public.get_my_user_id()
    )
    and (
      delivery_assignment_source is distinct from 'merchant'
      or exists (
        select 1 from public.shop_rider_memberships m
        where m.shop_id=orders.shop_id
          and m.rider_id=orders.rider_id
          and (
            m.status='accepted'
            or (
              m.last_revoked_at is not null
              and orders.rider_assigned_at is not null
              and orders.rider_assigned_at<=m.last_revoked_at
            )
          )
      )
    )
  );

create or replace function qg_private.shop_can_view_unassigned_delivery(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1
    from public.orders o
    join public.shop_profiles sp on sp.id=o.shop_id
    join public.users u on u.id=sp.user_id
    where o.id=p_order_id
      and sp.user_id=public.get_my_user_id()
      and u.role='shop' and u.status='active'
      and sp.status='active' and sp.archived_at is null
      and sp.delivery_enabled is true
      and o.order_type='shopping'
      and o.sales_channel='QUEUEGO_DELIVERY'
      and o.fulfillment_vertical in ('food','grocery')
      and o.delivery_assignment_source='central'
      and o.market_order_id is null
      and o.route_bundle_id is null
      and o.status='searching_rider'
      and o.rider_id is null
      and exists (
        select 1
        from public.shop_rider_memberships m
        join public.rider_profiles rp on rp.id=m.rider_id
        join public.users ru on ru.id=rp.user_id
        where m.shop_id=o.shop_id
          and m.status='accepted'
          and rp.status='active'
          and ru.role='rider' and ru.status='active'
      )
  );
$function$;

revoke all on function qg_private.shop_can_view_unassigned_delivery(uuid) from public,anon;
grant usage on schema qg_private to authenticated;
grant execute on function qg_private.shop_can_view_unassigned_delivery(uuid) to authenticated;

-- Enrolled shops can see only their own unassigned QueueGo food orders and
-- the related detail rows needed to dispatch them. The existing Rider order
-- policy is narrowed only for merchant-source orders; central assignments remain visible.
alter table public.orders enable row level security;
drop policy if exists shop_managed_unassigned_delivery_orders_select on public.orders;
create policy shop_managed_unassigned_delivery_orders_select
  on public.orders for select to authenticated
  using (qg_private.shop_can_view_unassigned_delivery(id));


-- Detail rows follow the same narrowly-scoped unassigned order predicate.
-- Existing shop/Rider/central policies remain additive and unchanged.
alter table public.order_items enable row level security;
drop policy if exists shop_managed_unassigned_delivery_items_select on public.order_items;
create policy shop_managed_unassigned_delivery_items_select
  on public.order_items for select to authenticated
  using (qg_private.shop_can_view_unassigned_delivery(order_id));

alter table public.deliveries enable row level security;
drop policy if exists shop_managed_unassigned_delivery_deliveries_select on public.deliveries;
create policy shop_managed_unassigned_delivery_deliveries_select
  on public.deliveries for select to authenticated
  using (qg_private.shop_can_view_unassigned_delivery(order_id));

alter table public.payments enable row level security;
drop policy if exists shop_managed_unassigned_delivery_payments_select on public.payments;
create policy shop_managed_unassigned_delivery_payments_select
  on public.payments for select to authenticated
  using (qg_private.shop_can_view_unassigned_delivery(order_id));

comment on column public.shop_rider_memberships.last_revoked_at is
  'Latest revocation boundary retained across reinvites so only pre-revocation assignments remain readable until the Rider accepts again.';
comment on table public.shop_rider_memberships is
  'One shop/rider relationship. Pending is an invitation; accepted grants future merchant assignment; revoked blocks future assignment but does not strand already assigned orders.';
comment on column public.orders.delivery_assignment_source is
  'central preserves the existing platform dispatch path; merchant marks an order assigned by its owning shop.';
comment on column public.orders.merchant_delivery_funded is
  'True only when the shop has funded the customer-facing zero delivery fee before payment settlement.';
comment on column public.orders.merchant_delivery_subsidy_amount is
  'Per-order store-funded delivery subsidy snapshot; informational accounting only, not a settlement ledger.';

create or replace function public.qg_normalize_phone(p_phone text)
returns text
language sql
immutable
set search_path to 'public','pg_temp'
as $function$
  with digits as (
    select regexp_replace(coalesce(p_phone,''),'[^0-9]','','g') as value
  )
  select case
    when length(value)=11 and left(value,2)='66' then '0'||substr(value,3)
    when length(value)=9 and left(value,1)<>'0' then '0'||value
    else value
  end
  from digits;
$function$;
revoke all on function public.qg_normalize_phone(text) from public,anon,authenticated;

create or replace function public.qg_shop_invite_rider(p_phone text)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_shop_id uuid;
  v_shop_name text;
  v_phone text:=public.qg_normalize_phone(p_phone);
  v_match_count integer;
  v_rider_id uuid;
  v_rider_user uuid;
  v_rider_name text;
  v_membership public.shop_rider_memberships%rowtype;
  v_was_existing boolean:=false;
begin
  select u.id,sp.id,sp.shop_name
    into v_user,v_shop_id,v_shop_name
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_user is null then raise exception 'active shop login required'; end if;
  if length(v_phone)<9 or length(v_phone)>15 then raise exception 'valid Rider phone required'; end if;

  select count(*) into v_match_count
  from public.rider_profiles rp
  join public.users ru on ru.id=rp.user_id
  where public.qg_normalize_phone(ru.phone)=v_phone
    and ru.role='rider' and ru.status='active'
    and rp.status='active';

  if v_match_count<>1 then
    raise exception 'active Rider not found or phone is ambiguous';
  end if;

  select rp.id,ru.id,ru.name
    into v_rider_id,v_rider_user,v_rider_name
  from public.rider_profiles rp
  join public.users ru on ru.id=rp.user_id
  where public.qg_normalize_phone(ru.phone)=v_phone
    and ru.role='rider' and ru.status='active'
    and rp.status='active'
  limit 1;

  perform pg_advisory_xact_lock(hashtextextended(v_shop_id::text||':'||v_rider_id::text,731));

  select * into v_membership
  from public.shop_rider_memberships
  where shop_id=v_shop_id and rider_id=v_rider_id
  for update;

  if found then
    v_was_existing:=true;
    if v_membership.status='accepted' then
      return jsonb_build_object(
        'membership_id',v_membership.id,'shop_id',v_shop_id,
        'rider_id',v_rider_id,'rider_name',v_rider_name,
        'status','accepted','replayed',true
      );
    elsif v_membership.status='pending' then
      return jsonb_build_object(
        'membership_id',v_membership.id,'shop_id',v_shop_id,
        'rider_id',v_rider_id,'rider_name',v_rider_name,
        'status','pending','replayed',true
      );
    end if;

    update public.shop_rider_memberships
    set status='pending',
        invited_by=v_user,
        accepted_at=null,
        revoked_at=null,
        created_at=now(),
        updated_at=now()
    where id=v_membership.id
    returning * into v_membership;
  else
    insert into public.shop_rider_memberships(shop_id,rider_id,status,invited_by)
    values(v_shop_id,v_rider_id,'pending',v_user)
    returning * into v_membership;
  end if;

  insert into public.notifications(user_id,title,message,type,reference_id)
  values(
    v_rider_user,
    'ร้านค้าเชิญคุณร่วมจัดส่ง QueueGo',
    'ร้าน '||coalesce(v_shop_name,'QueueGo')||' เชิญคุณเป็นไรเดอร์ประจำร้าน เปิด Queue Rider เพื่อยอมรับหรือปฏิเสธคำเชิญ',
    'system',
    v_membership.id
  );

  return jsonb_build_object(
    'membership_id',v_membership.id,
    'shop_id',v_shop_id,
    'rider_id',v_rider_id,
    'rider_name',v_rider_name,
    'status',v_membership.status,
    'replayed',false,
    'reinvited',v_was_existing
  );
end
$function$;

create or replace function public.qg_shop_rider_memberships()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_shop_id uuid;
begin
  select u.id,sp.id into v_user,v_shop_id
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_user is null then raise exception 'active shop login required'; end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'membership_id',m.id,
        'rider_id',m.rider_id,
        'rider_name',u.name,
        'phone',u.phone,
        'status',m.status,
        'invited_at',m.created_at,
        'accepted_at',m.accepted_at,
        'revoked_at',m.revoked_at,
        'updated_at',m.updated_at
      ) order by m.updated_at desc,m.id
    )
    from public.shop_rider_memberships m
    join public.rider_profiles rp on rp.id=m.rider_id
    join public.users u on u.id=rp.user_id
    where m.shop_id=v_shop_id
  ),'[]'::jsonb);
end
$function$;

create or replace function public.qg_rider_shop_invitations()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_rider_id uuid;
begin
  select u.id,rp.id into v_user,v_rider_id
  from public.users u
  join public.rider_profiles rp on rp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='rider' and u.status='active'
    and rp.status='active'
  order by rp.updated_at desc nulls last,rp.id
  limit 1;

  if v_user is null then raise exception 'active Rider required'; end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'membership_id',m.id,
        'shop_id',m.shop_id,
        'shop_name',sp.shop_name,
        'shop_phone',sp.phone,
        'status',m.status,
        'invited_at',m.created_at
      ) order by m.created_at desc,m.id
    )
    from public.shop_rider_memberships m
    join public.shop_profiles sp on sp.id=m.shop_id
    where m.rider_id=v_rider_id and m.status='pending'
  ),'[]'::jsonb);
end
$function$;

create or replace function public.qg_rider_shop_invitation_action(
  p_membership_id uuid,
  p_accept boolean
)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_rider_id uuid;
  v_membership public.shop_rider_memberships%rowtype;
  v_shop_user uuid;
  v_shop_name text;
  v_status text;
begin
  if p_membership_id is null or p_accept is null then
    raise exception 'valid invitation decision required';
  end if;

  select u.id,rp.id into v_user,v_rider_id
  from public.users u
  join public.rider_profiles rp on rp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='rider' and u.status='active'
    and rp.status='active'
  order by rp.updated_at desc nulls last,rp.id
  limit 1;

  if v_user is null then raise exception 'active Rider required'; end if;

  select * into v_membership
  from public.shop_rider_memberships
  where id=p_membership_id
    and rider_id=v_rider_id
  for update;

  if not found then raise exception 'shop Rider invitation unavailable'; end if;
  if v_membership.status='accepted' and p_accept then
    return jsonb_build_object('membership_id',v_membership.id,'shop_id',v_membership.shop_id,'status','accepted','replayed',true);
  elsif v_membership.status='rejected' and not p_accept then
    return jsonb_build_object('membership_id',v_membership.id,'shop_id',v_membership.shop_id,'status','rejected','replayed',true);
  elsif v_membership.status<>'pending' then
    raise exception 'shop Rider invitation unavailable';
  end if;

  v_status:=case when p_accept then 'accepted' else 'rejected' end;

  update public.shop_rider_memberships
  set status=v_status,
      accepted_at=case when p_accept then now() else null end,
      revoked_at=null,
      updated_at=now()
  where id=v_membership.id
  returning * into v_membership;

  select sp.user_id,sp.shop_name into v_shop_user,v_shop_name
  from public.shop_profiles sp where sp.id=v_membership.shop_id;

  if v_shop_user is not null then
    insert into public.notifications(user_id,title,message,type,reference_id)
    values(
      v_shop_user,
      case when p_accept then 'ไรเดอร์ตอบรับคำเชิญแล้ว' else 'ไรเดอร์ปฏิเสธคำเชิญ' end,
      coalesce(v_shop_name,'ร้านค้า')||case when p_accept then ' มีไรเดอร์ประจำร้านแล้ว' else ' ยังไม่มีไรเดอร์ประจำร้านจากคำเชิญนี้' end,
      'system',
      v_membership.id
    );
  end if;

  return jsonb_build_object(
    'membership_id',v_membership.id,
    'shop_id',v_membership.shop_id,
    'status',v_membership.status,
    'accepted_at',v_membership.accepted_at,
    'replayed',false
  );
end
$function$;

create or replace function public.qg_shop_revoke_rider(p_rider_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_shop_id uuid;
  v_membership public.shop_rider_memberships%rowtype;
  v_rider_user uuid;
begin
  select u.id,sp.id into v_user,v_shop_id
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_user is null then raise exception 'active shop login required'; end if;
  if p_rider_id is null then raise exception 'Rider required'; end if;

  select * into v_membership
  from public.shop_rider_memberships
  where shop_id=v_shop_id and rider_id=p_rider_id
  for update;

  if not found then raise exception 'shop Rider membership unavailable'; end if;
  if v_membership.status='revoked' then
    return jsonb_build_object(
      'membership_id',v_membership.id,'rider_id',p_rider_id,
      'status','revoked','replayed',true,
      'existing_assignments_retained',true
    );
  end if;

  update public.shop_rider_memberships
  set status='revoked',revoked_at=now(),last_revoked_at=now(),updated_at=now()
  where id=v_membership.id
  returning * into v_membership;

  select user_id into v_rider_user from public.rider_profiles where id=p_rider_id;
  if v_rider_user is not null then
    insert into public.notifications(user_id,title,message,type,reference_id)
    values(
      v_rider_user,
      'สิทธิ์ไรเดอร์ประจำร้านถูกยกเลิก',
      'ร้านยกเลิกสิทธิ์รับงานใหม่แล้ว งานที่ได้รับมอบหมายก่อนหน้านี้ยังคงอยู่ในคิวเพื่อให้ส่งมอบอย่างปลอดภัย',
      'system',
      v_membership.id
    );
  end if;

  return jsonb_build_object(
    'membership_id',v_membership.id,'rider_id',p_rider_id,
    'status','revoked','replayed',false,
    'existing_assignments_retained',true
  );
end
$function$;

create or replace function qg_private.guard_shop_managed_delivery_snapshot()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
begin
  if new.delivery_assignment_source is distinct from old.delivery_assignment_source
     or new.merchant_delivery_funded is distinct from old.merchant_delivery_funded
     or new.merchant_delivery_subsidy_amount is distinct from old.merchant_delivery_subsidy_amount then
    if current_setting('queuego.shop_managed_delivery',true) is distinct from 'rpc' then
      raise exception 'shop-managed delivery snapshot requires authoritative RPC';
    end if;
    if old.delivery_assignment_source<>'central'
       or old.rider_id is not null
       or old.status<>'searching_rider'
       or old.merchant_delivery_funded then
      raise exception 'shop-managed delivery snapshot is immutable after assignment';
    end if;
  end if;
  return new;
end
$function$;

revoke all on function qg_private.guard_shop_managed_delivery_snapshot() from public,anon,authenticated;
drop trigger if exists orders_shop_managed_delivery_snapshot_guard on public.orders;
create trigger orders_shop_managed_delivery_snapshot_guard
before update of delivery_assignment_source,merchant_delivery_funded,merchant_delivery_subsidy_amount
on public.orders
for each row execute function qg_private.guard_shop_managed_delivery_snapshot();

create or replace function public.qg_shop_assign_orders(
  p_request_id uuid,
  p_rider_id uuid,
  p_order_ids uuid[],
  p_store_funded_free_delivery boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_shop_id uuid;
  v_shop_name text;
  v_delivery_enabled boolean;
  v_rider_user uuid;
  v_rider_status text;
  v_membership public.shop_rider_memberships%rowtype;
  v_existing public.qg_merchant_action_receipts%rowtype;
  v_order public.orders%rowtype;
  v_order_ids uuid[];
  v_payload jsonb;
  v_result jsonb;
  v_seen integer:=0;
  v_active_count integer:=0;
  v_active_other boolean:=false;
  v_original_fee numeric;
  v_new_fee numeric;
  v_rider_payout numeric;
  v_new_total numeric;
  v_subsidy numeric;
  v_note text;
  v_batch_limit integer;
  v_active_limit integer;
begin
  select u.id,sp.id,sp.shop_name,sp.delivery_enabled into v_user,v_shop_id,v_shop_name,v_delivery_enabled
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_user is null then raise exception 'active shop login required'; end if;
  if p_request_id is null or p_rider_id is null or p_order_ids is null then
    raise exception 'complete batch assignment request required';
  end if;
  if coalesce(p_store_funded_free_delivery,false) is distinct from p_store_funded_free_delivery then
    raise exception 'invalid store-funded delivery flag';
  end if;
  v_batch_limit:=greatest(1,least(500,coalesce(public.queuego_rule_numeric('merchant_rider.max_batch_orders',500,now()),500)::integer));
  -- 500 is a per-RPC transport chunk, not a business active-order ceiling.
  -- The owner-controlled active capacity may be configured above 500.
  v_active_limit:=greatest(1,coalesce(public.queuego_rule_numeric('merchant_rider.max_active_orders',500,now()),500)::integer);

  if cardinality(p_order_ids)<1 or cardinality(p_order_ids)>v_batch_limit then
    raise exception 'batch exceeds configured limit';
  end if;

  select array_agg(x order by x)
    into v_order_ids
  from (
    select distinct order_id as x
    from unnest(p_order_ids) as ids(order_id)
    where order_id is not null
  ) normalized;

  if coalesce(cardinality(v_order_ids),0)<>cardinality(p_order_ids) then
    raise exception 'order ids must be unique and non-null';
  end if;

  v_payload:=jsonb_build_object(
    'p_rider_id',p_rider_id,
    'p_order_ids',to_jsonb(v_order_ids),
    'p_store_funded_free_delivery',p_store_funded_free_delivery
  );

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));

  select * into v_existing
  from public.qg_merchant_action_receipts
  where request_id=p_request_id
  for update;

  if found then
    if v_existing.user_id<>v_user
       or v_existing.kind<>'rider_batch_assign'
       or v_existing.payload<>v_payload then
      raise exception 'request id already in use';
    end if;
    return v_existing.result||jsonb_build_object('replayed',true);
  end if;

  if v_delivery_enabled is distinct from true then
    raise exception 'shop Delivery must be enabled';
  end if;

  select rp.user_id,u.status into v_rider_user,v_rider_status
  from public.rider_profiles rp
  join public.users u on u.id=rp.user_id
  where rp.id=p_rider_id
    and rp.status='active'
    and u.role='rider' and u.status='active'
  for update of rp;

  if v_rider_user is null or v_rider_status<>'active' then
    raise exception 'active Rider required';
  end if;

  select * into v_membership
  from public.shop_rider_memberships
  where shop_id=v_shop_id and rider_id=p_rider_id and status='accepted'
  for update;

  if not found then raise exception 'accepted shop Rider membership required'; end if;

  select count(*)::integer,
         coalesce(bool_or(
           o.shop_id is distinct from v_shop_id
           or o.delivery_assignment_source is distinct from 'merchant'
         ),false)
    into v_active_count,v_active_other
  from public.orders o
  where o.rider_id=p_rider_id
    and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress');

  if v_active_other then
    raise exception 'Rider has active work outside this shop-managed queue';
  end if;
  if v_active_count+cardinality(v_order_ids)>v_active_limit then
    raise exception 'Rider shop-managed queue exceeds configured active-order limit';
  end if;

  perform set_config('queuego.v22_transition','rpc',true);
  perform set_config('queuego.shop_managed_delivery','rpc',true);
  perform set_config('queuego.merchant_order_edit','on',true);

  for v_order in
    select o.*
    from public.orders o
    where o.id=any(v_order_ids)
    order by o.id
    for update of o
  loop
    v_seen:=v_seen+1;

    if v_order.shop_id is distinct from v_shop_id then
      raise exception 'order unavailable';
    end if;
    if lower(coalesce(v_order.order_type,''))<>'shopping'
       or lower(coalesce(v_order.fulfillment_vertical,'')) not in ('food','grocery')
       or v_order.market_order_id is not null
       or v_order.route_bundle_id is not null
       or v_order.sales_channel is distinct from 'QUEUEGO_DELIVERY'
       or v_order.status<>'searching_rider'
       or v_order.rider_id is not null then
      raise exception 'order is not eligible for shop-managed assignment';
    end if;
    if not exists(
      select 1 from public.deliveries d
      where d.order_id=v_order.id
        and d.status='pending'
        and d.rider_id is null
    ) then
      raise exception 'pending delivery row required';
    end if;

    -- The owner contract is a 10% GP snapshot on every order, never a batch total.
    -- Match the existing orders_set_gp() inclusive-price formula (10 / 110).
    if v_order.gp_rate is distinct from 10::numeric
       or v_order.gp_amount is distinct from round(
         coalesce(v_order.subtotal,0)*10::numeric/100::numeric,2
       ) then
      raise exception 'shop-managed delivery requires per-order 10 percent GP snapshot';
    end if;

    v_original_fee:=greatest(coalesce(v_order.delivery_fee,0),0);
    v_new_fee:=v_original_fee;
    v_rider_payout:=v_order.rider_delivery_payout;
    v_subsidy:=0;
    v_new_total:=coalesce(v_order.total_amount,0);

    if p_store_funded_free_delivery then
      if v_order.merchant_delivery_funded then
        raise exception 'store-funded free delivery is already recorded';
      end if;
      if lower(coalesce(v_order.payment_status,'')) not in
         ('','unpaid','pending','created','awaiting_payment') then
        raise exception 'free delivery must be applied before payment is settled';
      end if;
      if exists(
        select 1 from public.payments p
        where p.order_id=v_order.id
          and lower(coalesce(p.status,''))<>'pending'
      ) then
        raise exception 'free delivery requires a pending payment row';
      end if;

      v_rider_payout:=greatest(coalesce(v_order.rider_delivery_payout,v_original_fee),0);
      v_subsidy:=v_rider_payout;
      v_new_fee:=0;
      v_new_total:=greatest(v_new_total-v_original_fee,0);
    end if;

    v_note:='__QT_ORDER_STATUS__=rider_assigned'||E'\n'||
      regexp_replace(
        coalesce(v_order.note,''),
        E'^__QT_ORDER_STATUS__=[^\n]*\n?',
        '',
        'g'
      );

    update public.orders
    set rider_id=p_rider_id,
        status='rider_assigned',
        delivery_assignment_source='merchant',
        rider_assigned_at=now(),
        merchant_accepted_at=coalesce(merchant_accepted_at,now()),
        rider_delivery_payout=case when p_store_funded_free_delivery then v_rider_payout else rider_delivery_payout end,
        delivery_fee=v_new_fee,
        total_amount=v_new_total,
        merchant_delivery_funded=p_store_funded_free_delivery,
        merchant_delivery_subsidy_amount=v_subsidy,
        note=v_note,
        updated_at=now()
    where id=v_order.id;

    if p_store_funded_free_delivery then
      update public.payments
      set amount=v_new_total,updated_at=now()
      where order_id=v_order.id
        and lower(coalesce(status,''))='pending';
    end if;

    update public.deliveries
    set rider_id=p_rider_id,
        status='assigned',
        delivery_fee=v_new_fee,
        updated_at=now()
    where order_id=v_order.id
      and rider_id is null
      and status='pending';
    if not found then
      raise exception 'pending delivery row required';
    end if;

    insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
    values(
      v_user,'merchant_rider_assign_order','order',v_order.id,
      'shop assigned existing QueueGo Rider',
      jsonb_build_object(
        'shop_id',v_shop_id,
        'rider_id',p_rider_id,
        'assignment_source','merchant',
        'store_funded_free_delivery',p_store_funded_free_delivery,
        'customer_delivery_fee',v_new_fee,
        'rider_delivery_payout',case when p_store_funded_free_delivery then v_rider_payout else coalesce(v_order.rider_delivery_payout,v_order.delivery_fee) end,
        'merchant_delivery_subsidy_amount',v_subsidy,
        'gp_rate',v_order.gp_rate,
        'gp_amount',v_order.gp_amount
      )
    );

    insert into public.notifications(user_id,title,message,type,reference_id)
    values(
      v_rider_user,'ร้านมอบหมายออเดอร์ให้คุณ',
      'ร้าน '||coalesce(v_shop_name,'QueueGo')||' มอบหมายออเดอร์ '||coalesce(v_order.order_number,v_order.id::text)||' ให้คุณ',
      'order',v_order.id
    );

    if v_order.customer_id is not null then
      insert into public.notifications(user_id,title,message,type,reference_id)
      values(
        v_order.customer_id,'ร้านกำหนดไรเดอร์จัดส่งแล้ว',
        'ร้าน '||coalesce(v_shop_name,'ร้านค้า')||' มอบหมายไรเดอร์ประจำร้านสำหรับออเดอร์ของคุณแล้ว',
        'order',v_order.id
      );
    end if;
  end loop;

  if v_seen<>cardinality(v_order_ids) then
    raise exception 'order unavailable';
  end if;

  v_result:=jsonb_build_object(
    'shop_id',v_shop_id,
    'rider_id',p_rider_id,
    'order_ids',to_jsonb(v_order_ids),
    'assigned_count',v_seen,
    'assignment_source','merchant',
    'store_funded_free_delivery',p_store_funded_free_delivery,
    'gp_accounting','per_order_snapshot',
    'replayed',false
  );

  insert into public.qg_merchant_action_receipts(request_id,user_id,kind,payload,result)
  values(p_request_id,v_user,'rider_batch_assign',v_payload,v_result);

  -- Do not leave trusted transition context active for later statements in a pooled session.
  perform set_config('queuego.v22_transition','',false);
  perform set_config('queuego.shop_managed_delivery','',false);
  perform set_config('queuego.merchant_order_edit','',false);
  return v_result;
end
$function$;

revoke all on function public.qg_shop_invite_rider(text) from public,anon;
revoke all on function public.qg_shop_rider_memberships() from public,anon;
revoke all on function public.qg_rider_shop_invitations() from public,anon;
revoke all on function public.qg_rider_shop_invitation_action(uuid,boolean) from public,anon;
revoke all on function public.qg_shop_revoke_rider(uuid) from public,anon;
revoke all on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean) from public,anon;

grant execute on function public.qg_shop_invite_rider(text) to authenticated;
grant execute on function public.qg_shop_rider_memberships() to authenticated;
grant execute on function public.qg_rider_shop_invitations() to authenticated;
grant execute on function public.qg_rider_shop_invitation_action(uuid,boolean) to authenticated;
grant execute on function public.qg_shop_revoke_rider(uuid) to authenticated;
grant execute on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean) to authenticated;


-- Persistent, shop-owned store-funded free-delivery policy.
-- Settings live on the existing shop_profiles row; no parallel settings table.
alter table public.shop_profiles
  add column if not exists merchant_free_delivery_enabled boolean not null default false,
  add column if not exists merchant_free_delivery_minimum numeric(12,2) not null default 0,
  add column if not exists merchant_free_delivery_max_subsidy numeric(12,2);

do $free_delivery_constraints$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.shop_profiles'::regclass
      and conname='shop_profiles_merchant_free_delivery_minimum_nonnegative'
  ) then
    alter table public.shop_profiles
      add constraint shop_profiles_merchant_free_delivery_minimum_nonnegative
      check (merchant_free_delivery_minimum >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.shop_profiles'::regclass
      and conname='shop_profiles_merchant_free_delivery_max_subsidy_nonnegative'
  ) then
    alter table public.shop_profiles
      add constraint shop_profiles_merchant_free_delivery_max_subsidy_nonnegative
      check (merchant_free_delivery_max_subsidy is null or merchant_free_delivery_max_subsidy >= 0);
  end if;
end
$free_delivery_constraints$;

create or replace function qg_private.guard_shop_delivery_settings()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
begin
  if new.merchant_free_delivery_enabled is distinct from old.merchant_free_delivery_enabled
     or new.merchant_free_delivery_minimum is distinct from old.merchant_free_delivery_minimum
     or new.merchant_free_delivery_max_subsidy is distinct from old.merchant_free_delivery_max_subsidy then
    if current_setting('queuego.shop_delivery_settings_rpc',true) is distinct from 'rpc' then
      raise exception 'merchant free-delivery settings require the owner RPC';
    end if;
  end if;
  return new;
end
$function$;

revoke all on function qg_private.guard_shop_delivery_settings() from public,anon,authenticated;
drop trigger if exists shop_profiles_merchant_free_delivery_settings_guard on public.shop_profiles;
create trigger shop_profiles_merchant_free_delivery_settings_guard
before update of merchant_free_delivery_enabled,merchant_free_delivery_minimum,merchant_free_delivery_max_subsidy
on public.shop_profiles
for each row execute function qg_private.guard_shop_delivery_settings();

create or replace function public.qg_shop_delivery_settings()
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_shop_id uuid;
  v_enabled boolean;
  v_minimum numeric;
  v_max_subsidy numeric;
begin
  select sp.id,sp.merchant_free_delivery_enabled,
         sp.merchant_free_delivery_minimum,sp.merchant_free_delivery_max_subsidy
    into v_shop_id,v_enabled,v_minimum,v_max_subsidy
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_shop_id is null then raise exception 'active shop login required'; end if;

  return jsonb_build_object(
    'shop_id',v_shop_id,
    'enabled',v_enabled,
    'minimum_order_amount',v_minimum,
    'max_subsidy_amount',v_max_subsidy
  );
end
$function$;

create or replace function public.qg_shop_update_delivery_settings(
  p_enabled boolean,
  p_minimum_order_amount numeric,
  p_max_subsidy_amount numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user_id uuid;
  v_shop_id uuid;
begin
  if p_enabled is null
     or p_minimum_order_amount is null
     or p_minimum_order_amount<0
     or p_minimum_order_amount>999999.99
     or (p_max_subsidy_amount is not null and
         (p_max_subsidy_amount<0 or p_max_subsidy_amount>999999.99)) then
    raise exception 'invalid merchant free-delivery settings';
  end if;

  select u.id,sp.id into v_user_id,v_shop_id
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1
  for update of sp;

  if v_shop_id is null then raise exception 'active shop login required'; end if;

  perform set_config('queuego.shop_delivery_settings_rpc','rpc',true);
  update public.shop_profiles
  set merchant_free_delivery_enabled=p_enabled,
      merchant_free_delivery_minimum=round(p_minimum_order_amount,2),
      merchant_free_delivery_max_subsidy=case
        when p_max_subsidy_amount is null then null
        else round(p_max_subsidy_amount,2)
      end,
      updated_at=now()
  where id=v_shop_id;

  insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
  values(
    v_user_id,'merchant_free_delivery_settings_update','shop',v_shop_id,
    'shop updated store-funded free-delivery policy',
    jsonb_build_object(
      'enabled',p_enabled,
      'minimum_order_amount',round(p_minimum_order_amount,2),
      'max_subsidy_amount',case when p_max_subsidy_amount is null then null else round(p_max_subsidy_amount,2) end
    )
  );

  perform set_config('queuego.shop_delivery_settings_rpc','',false);
  return public.qg_shop_delivery_settings()||jsonb_build_object('updated',true);
end
$function$;

create or replace function qg_private.guard_shop_free_delivery_policy()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_enabled boolean;
  v_minimum numeric;
  v_max_subsidy numeric;
begin
  if new.merchant_delivery_funded is distinct from true then return new; end if;

  if current_setting('queuego.shop_managed_delivery',true) is distinct from 'rpc' then
    raise exception 'store-funded free delivery requires the canonical shop assignment RPC';
  end if;

  select sp.merchant_free_delivery_enabled,
         sp.merchant_free_delivery_minimum,
         sp.merchant_free_delivery_max_subsidy
    into v_enabled,v_minimum,v_max_subsidy
  from public.shop_profiles sp
  where sp.id=new.shop_id
    and sp.status='active'
    and sp.archived_at is null
  for share;

  if not found or v_enabled is distinct from true then
    raise exception 'merchant free delivery is disabled for this shop';
  end if;
  if coalesce(new.subtotal,0)<coalesce(v_minimum,0) then
    raise exception 'order subtotal is below the shop free-delivery minimum';
  end if;
  if v_max_subsidy is not null
     and coalesce(new.merchant_delivery_subsidy_amount,0)>v_max_subsidy then
    raise exception 'rider subsidy exceeds the shop free-delivery cap';
  end if;
  if coalesce(new.merchant_delivery_subsidy_amount,0)
     is distinct from coalesce(new.rider_delivery_payout,new.delivery_fee,0) then
    raise exception 'store-funded subsidy must equal the preserved per-order Rider payout';
  end if;

  return new;
end
$function$;

revoke all on function qg_private.guard_shop_free_delivery_policy() from public,anon,authenticated;
drop trigger if exists orders_shop_free_delivery_policy_guard on public.orders;
create trigger orders_shop_free_delivery_policy_guard
before update of merchant_delivery_funded,merchant_delivery_subsidy_amount
on public.orders
for each row execute function qg_private.guard_shop_free_delivery_policy();

revoke all on function public.qg_shop_delivery_settings() from public,anon;
revoke all on function public.qg_shop_update_delivery_settings(boolean,numeric,numeric) from public,anon;
grant execute on function public.qg_shop_delivery_settings() to authenticated;
grant execute on function public.qg_shop_update_delivery_settings(boolean,numeric,numeric) to authenticated;


-- Composed from 20261130172314_shop_rider_membership_roster_rpc.sql
-- Read-only Rider-owned shop roster for the existing Queue Rider app.
-- Do not grant Rider access to shop_profiles columns; expose only the shop name
-- and the Rider's own membership state through this authenticated SECURITY DEFINER RPC.
create or replace function public.qg_rider_shop_memberships()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_rider_id uuid;
begin
  select rp.id into v_rider_id
  from public.users u
  join public.rider_profiles rp on rp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='rider' and u.status='active'
    and rp.status='active'
  order by rp.updated_at desc nulls last,rp.id
  limit 1;

  if v_rider_id is null then
    raise exception 'active Rider required';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'membership_id',m.id,
        'shop_id',m.shop_id,
        'shop_name',sp.shop_name,
        'status',m.status,
        'accepted_at',m.accepted_at,
        'last_revoked_at',m.last_revoked_at,
        'updated_at',m.updated_at
      ) order by m.updated_at desc,m.shop_id,m.id
    )
    from public.shop_rider_memberships m
    join public.shop_profiles sp on sp.id=m.shop_id
    where m.rider_id=v_rider_id
  ),'[]'::jsonb);
end
$function$;

revoke all on function public.qg_rider_shop_memberships() from public,anon;
grant execute on function public.qg_rider_shop_memberships() to authenticated;


-- Composed from 20261130172400_shop_managed_delivery_detail_rls.sql
-- Keep Rider delivery-detail visibility under the same order-level membership boundary.
-- Central assignments and merchant assignments made before revocation remain visible;
-- a hidden post-revocation merchant order must not leak its delivery address/details.
do $preflight$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname='public'
      and tablename='deliveries'
      and policyname='deliveries_rider_select'
      and cmd='SELECT'
  ) then
    raise exception 'deliveries_rider_select prerequisite policy is missing';
  end if;
end
$preflight$;

alter policy deliveries_rider_select on public.deliveries
  using (
    rider_id in (
      select rp.id
      from public.rider_profiles rp
      where rp.user_id=public.get_my_user_id()
    )
    and exists (
      select 1
      from public.orders o
      where o.id=deliveries.order_id
        and o.rider_id=deliveries.rider_id
    )
  );


-- Composed from 20261201005000_shop_rider_membership_epoch_rls.sql
-- Preserve the assignment membership epoch across revoke/re-invite cycles.
-- A timestamp boundary alone is insufficient: a stale/privileged write with a
-- future rider_assigned_at could otherwise become visible after re-acceptance.
do $preflight$
begin
  if to_regclass('public.shop_rider_memberships') is null then
    raise exception 'canonical shop Rider membership table is required';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='orders'
      and policyname='orders_rider_select' and cmd='SELECT'
  ) then
    raise exception 'existing Rider order SELECT policy is required';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders'
      and column_name='rider_assigned_at'
  ) then
    raise exception 'existing Rider assignment timestamp is required';
  end if;
end
$preflight$;

alter table public.orders
  add column if not exists merchant_rider_membership_accepted_at timestamptz;

-- Backfill only unrevoked accepted memberships. Ambiguous rows from a prior
-- revoke cycle remain governed by the immutable pre-revocation timestamp.
update public.orders o
set merchant_rider_membership_accepted_at=m.accepted_at
from public.shop_rider_memberships m
where o.shop_id=m.shop_id
  and o.rider_id=m.rider_id
  and o.delivery_assignment_source='merchant'
  and o.merchant_rider_membership_accepted_at is null
  and m.status='accepted'
  and m.last_revoked_at is null
  and m.accepted_at is not null;

create or replace function qg_private.capture_shop_rider_membership_epoch()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_accepted_at timestamptz;
  v_membership_status text;
begin
  if tg_op='UPDATE' and old.delivery_assignment_source='merchant' then
    -- Once assigned by a shop, the Rider, source, assignment timestamp and
    -- membership epoch are immutable. In particular, do not let a privileged
    -- stale-row repair retimestamp an assignment into the pre-revocation window
    -- or stamp it with a later accepted epoch after re-invitation.
    if new.rider_id is distinct from old.rider_id
       or new.delivery_assignment_source is distinct from old.delivery_assignment_source
       or new.rider_assigned_at is distinct from old.rider_assigned_at
       or new.merchant_rider_membership_accepted_at is distinct from old.merchant_rider_membership_accepted_at then
      raise exception 'merchant assignment fields are immutable after assignment';
    end if;
    return new;
  end if;

  if new.delivery_assignment_source is distinct from 'merchant' then
    if new.merchant_rider_membership_accepted_at is not null then
      raise exception 'merchant Rider membership epoch is valid only for merchant assignments';
    end if;
    return new;
  end if;

  if new.rider_id is null then
    raise exception 'merchant assignment requires an assigned Rider';
  end if;

  if current_setting('queuego.shop_managed_delivery',true) is distinct from 'rpc' then
    raise exception 'merchant Rider membership epoch requires the canonical assignment RPC';
  end if;

  -- Require the current accepted state at the row boundary as well as
  -- in the assignment RPC. The RPC locks the membership row; this trigger
  -- is a second server-side guard against stale writers during a revoked gap.
  select m.accepted_at,m.status into v_accepted_at,v_membership_status
  from public.shop_rider_memberships m
  where m.shop_id=new.shop_id
    and m.rider_id=new.rider_id;

  if v_accepted_at is null or v_membership_status is distinct from 'accepted' then
    raise exception 'shop Rider membership acceptance epoch is required';
  end if;

  new.merchant_rider_membership_accepted_at:=v_accepted_at;
  return new;
end
$function$;

revoke all on function qg_private.capture_shop_rider_membership_epoch() from public,anon,authenticated;

drop trigger if exists orders_shop_rider_membership_epoch_insert_guard on public.orders;
create trigger orders_shop_rider_membership_epoch_insert_guard
before insert on public.orders
for each row execute function qg_private.capture_shop_rider_membership_epoch();

drop trigger if exists orders_shop_rider_membership_epoch_update_guard on public.orders;
create trigger orders_shop_rider_membership_epoch_update_guard
before update of rider_id,delivery_assignment_source,rider_assigned_at,merchant_rider_membership_accepted_at
on public.orders
for each row execute function qg_private.capture_shop_rider_membership_epoch();

alter policy orders_rider_select on public.orders
using (
  rider_id in (
    select rp.id from public.rider_profiles rp
    where rp.user_id=public.get_my_user_id()
  )
  and (
    delivery_assignment_source is distinct from 'merchant'
    or exists (
      select 1
      from public.shop_rider_memberships m
      where m.shop_id=orders.shop_id
        and m.rider_id=orders.rider_id
        and (
          (
            m.status='accepted'
            and orders.merchant_rider_membership_accepted_at is not null
            and orders.merchant_rider_membership_accepted_at=m.accepted_at
          )
          or (
            m.last_revoked_at is not null
            and orders.rider_assigned_at is not null
            and orders.rider_assigned_at<=m.last_revoked_at
          )
        )
    )
  )
);


-- Composed from 20261201012000_shop_rider_assignment_identity_immutable.sql
-- Prevent reassignment of an existing merchant order across shop/customer boundaries.
-- This is additive after the membership-epoch migration and never changes central assignments.
do $preflight$
begin
  if to_regprocedure('qg_private.capture_shop_rider_membership_epoch()') is null
     or not exists (
       select 1 from pg_trigger
       where tgrelid='public.orders'::regclass
         and tgname='orders_shop_rider_membership_epoch_update_guard'
         and not tgisinternal
     ) then
    raise exception 'canonical merchant membership-epoch update guard is required';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='shop_id'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='customer_id'
  ) then
    raise exception 'order shop/customer identity columns are required';
  end if;
end
$preflight$;

create or replace function qg_private.capture_shop_rider_membership_epoch()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_accepted_at timestamptz;
  v_membership_status text;
begin
  if tg_op='UPDATE' and old.delivery_assignment_source='merchant' then
    -- Once assigned by a shop, shop/customer/Rider identity, source,
    -- assignment timestamp and membership epoch are immutable. In particular, do not let a privileged
    -- stale-row repair retimestamp an assignment into the pre-revocation window
    -- or stamp it with a later accepted epoch after re-invitation.
    if new.shop_id is distinct from old.shop_id
       or new.customer_id is distinct from old.customer_id
       or new.rider_id is distinct from old.rider_id
       or new.delivery_assignment_source is distinct from old.delivery_assignment_source
       or new.rider_assigned_at is distinct from old.rider_assigned_at
       or new.merchant_rider_membership_accepted_at is distinct from old.merchant_rider_membership_accepted_at then
      raise exception 'merchant assignment fields are immutable after assignment';
    end if;
    return new;
  end if;

  if new.delivery_assignment_source is distinct from 'merchant' then
    if new.merchant_rider_membership_accepted_at is not null then
      raise exception 'merchant Rider membership epoch is valid only for merchant assignments';
    end if;
    return new;
  end if;

  if new.rider_id is null then
    raise exception 'merchant assignment requires an assigned Rider';
  end if;

  if current_setting('queuego.shop_managed_delivery',true) is distinct from 'rpc' then
    raise exception 'merchant Rider membership epoch requires the canonical assignment RPC';
  end if;

  -- Require the current accepted state at the row boundary as well as
  -- in the assignment RPC. The RPC locks the membership row; this trigger
  -- is a second server-side guard against stale writers during a revoked gap.
  select m.accepted_at,m.status into v_accepted_at,v_membership_status
  from public.shop_rider_memberships m
  where m.shop_id=new.shop_id
    and m.rider_id=new.rider_id;

  if v_accepted_at is null or v_membership_status is distinct from 'accepted' then
    raise exception 'shop Rider membership acceptance epoch is required';
  end if;

  new.merchant_rider_membership_accepted_at:=v_accepted_at;
  return new;
end
$function$;

revoke all on function qg_private.capture_shop_rider_membership_epoch() from public,anon,authenticated;

drop trigger if exists orders_shop_rider_membership_epoch_update_guard on public.orders;
create trigger orders_shop_rider_membership_epoch_update_guard
before update of shop_id,customer_id,rider_id,delivery_assignment_source,rider_assigned_at,merchant_rider_membership_accepted_at
on public.orders
for each row execute function qg_private.capture_shop_rider_membership_epoch();


-- Composed from 20261201050000_shop_managed_assignment_clears_central_offers.sql
-- Remove stale platform-dispatch offers atomically when an order becomes shop-managed.
-- The central dispatcher and claim RPC remain unchanged for all central orders.
do $preflight$
begin
  if to_regclass('public.orders') is null
     or to_regclass('public.qg_rider_order_offers') is null then
    raise exception 'QueueGo orders and central Rider offer tables are required';
  end if;
  if not exists (
    select 1
    from information_schema.columns
    where table_schema='public'
      and table_name='orders'
      and column_name='delivery_assignment_source'
  ) or not exists (
    select 1
    from pg_trigger
    where tgrelid='public.orders'::regclass
      and tgname='orders_shop_managed_delivery_snapshot_guard'
      and not tgisinternal
      and tgenabled in ('O','A')
  ) then
    raise exception 'canonical shop-managed assignment guard is required';
  end if;
end
$preflight$;

create or replace function qg_private.clear_central_rider_offers_after_merchant_assignment()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if old.delivery_assignment_source is distinct from 'merchant'
     and new.delivery_assignment_source='merchant'
     and old.status='searching_rider'
     and new.status='rider_assigned'
     and old.rider_id is null
     and new.rider_id is not null then
    -- qg_dispatch_rider_offers() also removes non-searching orders on its next
    -- poll. Do it here in the assignment transaction so a live central offer
    -- cannot remain visible between the shop assignment and the next poll.
    delete from public.qg_rider_order_offers
    where order_id=new.id;
  end if;
  return new;
end
$function$;

revoke all on function qg_private.clear_central_rider_offers_after_merchant_assignment()
  from public,anon,authenticated;

drop trigger if exists orders_clear_central_offers_after_merchant_assignment
  on public.orders;
create trigger orders_clear_central_offers_after_merchant_assignment
after update of delivery_assignment_source,rider_id,status
on public.orders
for each row
execute function qg_private.clear_central_rider_offers_after_merchant_assignment();

comment on function qg_private.clear_central_rider_offers_after_merchant_assignment() is
  'Atomically removes outstanding central Rider offers only when an eligible order transitions into a shop-managed assignment; leaves unrelated central offers untouched.';


-- Composed from 20261221090000_shop_managed_current_profile_consistency.sql
-- Resolve the current non-archived profile before requiring it to be active.
-- Keep all six shop-managed RPCs consistent with Native Merchant.
-- Forward-only, source-locked patch; no data rewrite or Production apply is authorized here.
do $patch_shop_profile_order$
declare
  v_signature text;
  v_proc regprocedure;
  v_source text;
  v_old text := $old$and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1$old$;
  v_new text := $new$and sp.status='active' and sp.archived_at is null
    and sp.id = (
      select current_profile.id
      from public.shop_profiles current_profile
      where current_profile.user_id=u.id and current_profile.archived_at is null
      order by current_profile.created_at desc nulls last,current_profile.id desc
      limit 1
    )
  limit 1$new$;
  v_old_count integer;
  v_new_count integer;
  v_patched integer := 0;
  v_signatures text[] := array[
    'public.qg_shop_invite_rider(text)',
    'public.qg_shop_rider_memberships()',
    'public.qg_shop_revoke_rider(uuid)',
    'public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)',
    'public.qg_shop_delivery_settings()',
    'public.qg_shop_update_delivery_settings(boolean,numeric,numeric)'
  ];
begin
  foreach v_signature in array v_signatures loop
    v_proc := to_regprocedure(v_signature);
    if v_proc is null then
      raise exception 'required shop-managed RPC is missing: %', v_signature;
    end if;

    if not exists (
      select 1 from pg_proc p
      where p.oid=v_proc
        and p.prosecdef
        and 'search_path=public, pg_temp'=any(p.proconfig)
    ) then
      raise exception 'shop-managed RPC security configuration drifted: %', v_signature;
    end if;

    if has_function_privilege('anon',v_proc,'EXECUTE')
       or not has_function_privilege('authenticated',v_proc,'EXECUTE') then
      raise exception 'shop-managed RPC ACL drifted: %', v_signature;
    end if;

    v_source := pg_get_functiondef(v_proc);
    v_old_count := (length(v_source)-length(replace(v_source,v_old,'')))/length(v_old);
    v_new_count := (length(v_source)-length(replace(v_source,v_new,'')))/length(v_new);

    if v_old_count=1 and v_new_count=0 then
      execute replace(v_source,v_old,v_new);
      v_patched := v_patched+1;
    elsif v_old_count=0 and v_new_count=1 then
      null; -- Safe idempotent replay after the exact reviewed correction.
    else
      raise exception 'shop-managed RPC current-profile selector is not in the reviewed state: %', v_signature;
    end if;

    if position(v_new in pg_get_functiondef(v_proc))=0
       or position(v_old in pg_get_functiondef(v_proc))>0 then
      raise exception 'shop-managed RPC current-profile selector did not converge: %', v_signature;
    end if;
  end loop;

  if v_patched=0 then
    raise notice 'shop-managed current-profile selector already corrected';
  end if;
end
$patch_shop_profile_order$;


notify pgrst,'reload schema';
commit;
