-- Canonicalize all shop-owned RPCs to Native Merchant's current profile.
-- UUID DESC is a deterministic tie-break when profile timestamps are equal.
begin;
do $preflight$
declare v_expected record; v_oid regprocedure;
begin
 for v_expected in select * from (values
  ('qg_shop_invite_rider(text)'::text,'f6c0aeefb35f759adaeae0f39c8213ee'::text),
  ('qg_shop_rider_memberships()'::text,'7bf4a55eda0bda7377fab00d910b6245'::text),
  ('qg_shop_revoke_rider(uuid)'::text,'6509069ead1e0cf99290b5a925269838'::text),
  ('qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::text,'7bd30ce3edcb570f0e2592f3fac8c73c'::text),
  ('qg_shop_delivery_settings()'::text,'43e17d6f94ef814c204a6e00328781ec'::text),
  ('qg_shop_update_delivery_settings(boolean,numeric,numeric)'::text,'4a18d99cb83167d6f6114d5ef0645a38'::text),
  ('qg_shop_rider_capacity(uuid)'::text,'4e53a4e7edb574831de4cfd16a644dda'::text)
 ) as expected(signature,definition_md5)
 loop
  v_oid:=to_regprocedure('public.'||v_expected.signature);
  if v_oid is null then raise exception 'required shop RPC is missing: %',v_expected.signature; end if;
  if md5(pg_get_functiondef(v_oid)) is distinct from v_expected.definition_md5 then raise exception 'shop RPC source drifted: %',v_expected.signature; end if;
  if not exists(select 1 from pg_proc p where p.oid=v_oid and p.prosecdef and p.proconfig @> array['search_path=public, pg_temp']) then
   raise exception 'shop RPC security/search_path drifted: %',v_expected.signature;
  end if;
  if has_function_privilege('anon',v_oid,'EXECUTE') or not has_function_privilege('authenticated',v_oid,'EXECUTE') or not has_function_privilege('service_role',v_oid,'EXECUTE') then
   raise exception 'shop RPC ACL drifted: %',v_expected.signature;
  end if;
 end loop;
end
$preflight$;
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
  order by sp.created_at desc,sp.id desc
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
  v_active_limit integer;
begin
  select u.id,sp.id into v_user,v_shop_id
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at desc,sp.id desc
  limit 1;

  if v_user is null then
    raise exception 'active shop login required';
  end if;

  v_active_limit:=greatest(
    1,
    coalesce(public.queuego_rule_numeric('merchant_rider.max_active_orders',500,now()),500)::integer
  );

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
        'updated_at',m.updated_at,
        'active_order_count',coalesce(active.active_order_count,0),
        'max_active_orders',v_active_limit,
        'remaining_active_capacity',greatest(v_active_limit-coalesce(active.active_order_count,0),0)
      ) order by m.updated_at desc,m.id
    )
    from public.shop_rider_memberships m
    join public.rider_profiles rp on rp.id=m.rider_id
    join public.users u on u.id=rp.user_id
    left join lateral (
      select count(*)::integer as active_order_count
      from public.orders o
      where o.rider_id=m.rider_id
        and o.shop_id=m.shop_id
        and o.delivery_assignment_source='merchant'
        and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
    ) active on true
    where m.shop_id=v_shop_id
  ),'[]'::jsonb);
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
  order by sp.created_at desc,sp.id desc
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
  v_store_funded boolean:=false;
  v_funded_count integer:=0;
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
  order by sp.created_at desc,sp.id desc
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
    v_store_funded:=coalesce(v_order.merchant_delivery_funded,false);

    if v_store_funded then
      if coalesce(v_order.delivery_fee,0)<>0
         or coalesce(v_order.rider_delivery_payout,0)<=0
         or v_order.merchant_delivery_subsidy_amount is distinct from v_order.rider_delivery_payout
         or coalesce(v_order.total_amount,0) is distinct from coalesce(v_order.subtotal,0) then
        raise exception 'pre-funded delivery snapshot is invalid';
      end if;
      v_rider_payout:=v_order.rider_delivery_payout;
      v_subsidy:=v_order.merchant_delivery_subsidy_amount;
      v_new_fee:=0;
      v_new_total:=coalesce(v_order.total_amount,0);
    elsif p_store_funded_free_delivery then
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
      v_store_funded:=true;
    else
      v_store_funded:=false;
    end if;
    if v_store_funded then v_funded_count:=v_funded_count+1; end if;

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
        rider_delivery_payout=case when v_store_funded then v_rider_payout else rider_delivery_payout end,
        delivery_fee=v_new_fee,
        total_amount=v_new_total,
        merchant_delivery_funded=v_store_funded,
        merchant_delivery_subsidy_amount=v_subsidy,
        note=v_note,
        updated_at=now()
    where id=v_order.id;

    if p_store_funded_free_delivery and not coalesce(v_order.merchant_delivery_funded,false) then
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
        'store_funded_free_delivery',v_store_funded,
        'customer_delivery_fee',v_new_fee,
        'rider_delivery_payout',case when v_store_funded then v_rider_payout else coalesce(v_order.rider_delivery_payout,v_order.delivery_fee) end,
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
    'store_funded_free_delivery',v_funded_count=v_seen,
    'store_funded_order_count',v_funded_count,
    'store_funded_free_delivery_requested',p_store_funded_free_delivery,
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
  order by sp.created_at desc,sp.id desc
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
  order by sp.created_at desc,sp.id desc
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

create or replace function public.qg_shop_rider_capacity(p_rider_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_shop_id uuid;
  v_rider_user_id uuid;
  v_active_order_count integer:=0;
  v_has_active_other_work boolean:=false;
  v_max_active_orders integer;
  v_max_batch_orders integer;
  v_remaining_capacity integer;
begin
  if p_rider_id is null then
    raise exception 'Rider id required';
  end if;

  select sp.id into v_shop_id
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at desc,sp.id desc
  limit 1;

  if v_shop_id is null then
    raise exception 'active shop login required';
  end if;

  select rp.user_id into v_rider_user_id
  from public.rider_profiles rp
  join public.users u on u.id=rp.user_id
  where rp.id=p_rider_id
    and rp.status='active'
    and u.role='rider' and u.status='active';

  if v_rider_user_id is null then
    raise exception 'active Rider required';
  end if;

  if not exists (
    select 1
    from public.shop_rider_memberships m
    where m.shop_id=v_shop_id
      and m.rider_id=p_rider_id
      and m.status='accepted'
  ) then
    raise exception 'accepted shop Rider membership required';
  end if;

  v_max_active_orders:=greatest(
    1,
    coalesce(public.queuego_rule_numeric('merchant_rider.max_active_orders',500,now()),500)::integer
  );
  v_max_batch_orders:=greatest(
    1,
    least(500,coalesce(public.queuego_rule_numeric('merchant_rider.max_batch_orders',500,now()),500)::integer)
  );

  -- Expose only this shop's active merchant assignments as a count.
  -- Work from Central Dispatch or another shop is represented only as a boolean,
  -- avoiding disclosure of another shop's order count or order details.
  select
    count(*) filter (
      where o.shop_id=v_shop_id
        and o.delivery_assignment_source='merchant'
    )::integer,
    coalesce(bool_or(
      o.shop_id is distinct from v_shop_id
      or o.delivery_assignment_source is distinct from 'merchant'
    ),false)
  into v_active_order_count,v_has_active_other_work
  from public.orders o
  where o.rider_id=p_rider_id
    and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress');

  v_remaining_capacity:=case
    when v_has_active_other_work then 0
    else greatest(0,v_max_active_orders-v_active_order_count)
  end;

  return jsonb_build_object(
    'shop_id',v_shop_id,
    'rider_id',p_rider_id,
    'active_order_count',v_active_order_count,
    'max_active_orders',v_max_active_orders,
    'remaining_capacity',v_remaining_capacity,
    'has_active_other_work',v_has_active_other_work,
    'max_batch_orders',v_max_batch_orders,
    'can_accept_more',not v_has_active_other_work and v_active_order_count<v_max_active_orders
  );
end
$function$;
revoke all on function public.qg_shop_invite_rider(text) from public,anon;
grant execute on function public.qg_shop_invite_rider(text) to authenticated,service_role;
revoke all on function public.qg_shop_rider_memberships() from public,anon;
grant execute on function public.qg_shop_rider_memberships() to authenticated,service_role;
revoke all on function public.qg_shop_revoke_rider(uuid) from public,anon;
grant execute on function public.qg_shop_revoke_rider(uuid) to authenticated,service_role;
revoke all on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean) from public,anon;
grant execute on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean) to authenticated,service_role;
revoke all on function public.qg_shop_delivery_settings() from public,anon;
grant execute on function public.qg_shop_delivery_settings() to authenticated,service_role;
revoke all on function public.qg_shop_update_delivery_settings(boolean,numeric,numeric) from public,anon;
grant execute on function public.qg_shop_update_delivery_settings(boolean,numeric,numeric) to authenticated,service_role;
revoke all on function public.qg_shop_rider_capacity(uuid) from public,anon;
grant execute on function public.qg_shop_rider_capacity(uuid) to authenticated,service_role;
comment on function public.qg_shop_rider_memberships() is
 'Returns the authenticated latest active non-archived shop own Rider roster and shop-scoped capacity.';
comment on function public.qg_shop_rider_capacity(uuid) is
 'Returns the authenticated latest active non-archived shop Rider capacity without exposing other-shop or central order counts.';
commit;
