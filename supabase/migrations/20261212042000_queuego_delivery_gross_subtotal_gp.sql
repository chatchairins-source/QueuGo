-- Forward-only QueueGo Delivery GP basis correction.
-- Existing applied migrations remain immutable. This migration aligns the canonical
-- GP trigger and the shop assignment guard to the owner-approved 10% of gross
-- merchandise subtotal (THB 150 -> THB 15), per order and never per batch.
-- It preserves all non-QueueGo channels, historical GP snapshots, the single
-- canonical trigger, existing assignment semantics, and function ACLs.
begin;

do $preflight$
declare
  v_trigger_count integer;
begin
  if to_regprocedure('public.orders_set_gp()') is null
     or to_regprocedure('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)') is null
     or to_regprocedure('public.effective_gp_rate_at(uuid,timestamptz)') is null then
    raise exception 'canonical GP and shop assignment functions are required';
  end if;

  if md5(pg_get_functiondef('public.orders_set_gp()'::regprocedure))
     <> '38a122f7703552847a46f47b8d525ac2' then
    raise exception 'orders_set_gp source drifted; review the current canonical trigger before gross-subtotal correction';
  end if;
  if md5(pg_get_functiondef('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::regprocedure))
     <> '2e23f5c053df31907d00c29d477aead3' then
    raise exception 'qg_shop_assign_orders source drifted; review the current assignment guard before gross-subtotal correction';
  end if;
  if md5(pg_get_functiondef('public.effective_gp_rate_at(uuid,timestamptz)'::regprocedure))
     <> 'a394bccf0b423d1840dd2b7f97616ba7' then
    raise exception 'effective_gp_rate_at source drifted; review the canonical GP dependency before correction';
  end if;

  select count(*)::integer into v_trigger_count
  from pg_trigger t
  where t.tgrelid='public.orders'::regclass
    and not t.tgisinternal
    and t.tgfoid='public.orders_set_gp()'::regprocedure
    and t.tgenabled in ('O','A');
  if v_trigger_count<>1 then
    raise exception 'exactly one enabled canonical orders_set_gp trigger is required';
  end if;
  if (select count(*) from pg_trigger t where t.tgrelid='public.orders'::regclass and not t.tgisinternal and t.tgname='qg_queuego_delivery_gp_snapshot' and t.tgenabled in ('O','A')) <> 1 then
    raise exception 'exactly one legacy QueueGo Delivery snapshot trigger is required for safe replacement';
  end if;

  if has_function_privilege('anon','public.orders_set_gp()','EXECUTE')
     or has_function_privilege('authenticated','public.orders_set_gp()','EXECUTE')
     or not has_function_privilege('service_role','public.orders_set_gp()','EXECUTE') then
    raise exception 'canonical GP trigger ACL drifted; review before correction';
  end if;
  if has_function_privilege('anon','public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)','EXECUTE')
     or not has_function_privilege('authenticated','public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)','EXECUTE')
     or not has_function_privilege('service_role','public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)','EXECUTE') then
    raise exception 'shop assignment RPC ACL drifted; review before correction';
  end if;

  if not exists (
    select 1 from pg_proc p
    where p.oid='public.orders_set_gp()'::regprocedure
      and p.prosecdef
      and 'search_path=public, pg_temp'=any(p.proconfig)
  ) or not exists (
    select 1 from pg_proc p
    where p.oid='public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::regprocedure
      and p.prosecdef
      and 'search_path=public, pg_temp'=any(p.proconfig)
  ) then
    raise exception 'canonical functions must retain SECURITY DEFINER and fixed search_path';
  end if;
end
$preflight$;

-- Replace the legacy delivery-only trigger with the existing canonical GP trigger.
drop trigger if exists qg_queuego_delivery_gp_snapshot on public.orders;

create or replace function public.orders_set_gp()
returns trigger
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_rate numeric;
begin
  if new.fulfillment_vertical='ride' then
    new.gp_rate:=0;
    new.gp_amount:=0;
    return new;
  end if;

  if new.order_type in ('DINE_IN','TAKEAWAY') then
    new.gp_rate:=0;
    new.gp_amount:=0;
  elsif tg_op='INSERT' then
    if new.sales_channel='QUEUEGO_DELIVERY' then
      -- Owner-authorized QueueGo Delivery GP is 10% on each order,
      -- independent of shop-specific overrides or the global effective-rate switch.
      v_rate:=10::numeric;
    else
      v_rate:=coalesce(public.effective_gp_rate_at(new.shop_id,now()),0);
    end if;
    if v_rate<0 or v_rate>100 then
      raise exception 'invalid effective GP rate';
    end if;
    new.gp_rate:=v_rate;
    new.gp_amount:=case
      when v_rate=0 then 0
      when new.sales_channel='QUEUEGO_DELIVERY' then round(coalesce(new.subtotal,0)*v_rate/100,2)
      else round(coalesce(new.subtotal,0)*v_rate/(100+v_rate),2)
    end;
  elsif old.sales_channel is distinct from 'QUEUEGO_DELIVERY'
        and new.sales_channel='QUEUEGO_DELIVERY' then
    -- A row entering QueueGo Delivery receives the owner-approved gross-subtotal
    -- snapshot on this transition as well as on INSERT. Checkout/import flows may
    -- create the row before assigning its sales channel.
    v_rate:=10::numeric;
    new.gp_rate:=v_rate;
    new.gp_amount:=round(coalesce(new.subtotal,0)*v_rate/100,2);
  else
    -- Never rewrite an existing order's GP rate. Preserve its historical snapshot.
    new.gp_rate:=old.gp_rate;
    if new.subtotal is distinct from old.subtotal then
      if coalesce(old.subtotal,0)>0 and old.gp_amount is not null then
        new.gp_amount:=round(coalesce(new.subtotal,0)*old.gp_amount/old.subtotal,2);
      else
        v_rate:=coalesce(old.gp_rate,0);
        new.gp_amount:=case
          when v_rate=0 then 0
          else round(coalesce(new.subtotal,0)*v_rate/(100+v_rate),2)
        end;
      end if;
    else
      new.gp_amount:=old.gp_amount;
    end if;
  end if;
  return new;
end
$function$;

revoke all on function public.orders_set_gp() from public,anon,authenticated;
grant execute on function public.orders_set_gp() to service_role;
comment on function public.orders_set_gp() is
  'Canonical per-order GP trigger: passenger rides and DINE_IN/TAKEAWAY are zero; new QUEUEGO_DELIVERY orders use fixed 10% of gross merchandise subtotal; other channels use effective_gp_rate_at; updates preserve each existing order historical GP snapshot.';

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

    -- The owner contract is 10% of each gross merchandise subtotal, never a batch total.
    -- Example: THB 150 merchandise subtotal -> THB 15 GP on that order.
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

revoke all on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean) from public,anon;
grant execute on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean) to authenticated,service_role;

commit;
