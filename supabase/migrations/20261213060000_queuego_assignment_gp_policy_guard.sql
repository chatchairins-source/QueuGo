-- Forward-only QueueGo Delivery assignment reconciliation.
-- Keeps the canonical RPC identity and existing SECURITY DEFINER/search_path.
-- Per-order GP validation now matches the fixed gross-subtotal snapshot (10/100).
-- Store-funded free delivery is revalidated against the persisted shop policy
-- for every order; any failure aborts the entire batch transaction.
-- No data rewrite, settlement, or Production application is performed here.

do $preflight$
begin
  if to_regprocedure('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)') is null then
    raise exception 'qg_shop_assign_orders canonical function missing; refusing replacement';
  end if;
  if to_regclass('public.shop_profiles') is null
     or not exists (
       select 1 from information_schema.columns
       where table_schema='public' and table_name='shop_profiles'
         and column_name='merchant_free_delivery_enabled'
     )
     or not exists (
       select 1 from information_schema.columns
       where table_schema='public' and table_name='shop_profiles'
         and column_name='merchant_free_delivery_minimum'
     )
     or not exists (
       select 1 from information_schema.columns
       where table_schema='public' and table_name='shop_profiles'
         and column_name='merchant_free_delivery_max_subsidy'
     ) then
    raise exception 'persistent shop free-delivery policy schema missing; refusing replacement';
  end if;
end
$preflight$;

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
  v_policy_enabled boolean;
  v_policy_minimum numeric;
  v_policy_max_subsidy numeric;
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
      -- Re-read the persistent shop-owned policy for every order in this RPC.
      -- This is intentionally server-side; client flags/settings are never authoritative.
      select sp.merchant_free_delivery_enabled,
             sp.merchant_free_delivery_minimum,
             sp.merchant_free_delivery_max_subsidy
        into v_policy_enabled,v_policy_minimum,v_policy_max_subsidy
      from public.shop_profiles sp
      where sp.id=v_shop_id
        and sp.status='active'
        and sp.archived_at is null
      for share;

      if not found or v_policy_enabled is distinct from true then
        raise exception 'merchant free delivery is disabled for this shop';
      end if;
      if coalesce(v_order.subtotal,0)<coalesce(v_policy_minimum,0) then
        raise exception 'order subtotal is below the shop free-delivery minimum';
      end if;
      if v_policy_max_subsidy is not null
         and greatest(coalesce(v_order.rider_delivery_payout,v_order.delivery_fee),0)>v_policy_max_subsidy then
        raise exception 'rider subsidy exceeds the shop free-delivery cap';
      end if;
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
grant execute on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean) to authenticated;
