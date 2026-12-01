-- Forward-only QueueGo Delivery checkout integration.
-- Existing Customer cash checkout remains the sole order/payment creation path.
-- This connects its authoritative quote to the saved shop policy, commits the
-- per-order store subsidy snapshot, and preserves central Rider dispatch/POS pricing.
begin;
do $preflight$
declare v_count integer;
begin
  if md5(pg_get_functiondef('public.queuego_quote_cash_order(uuid,jsonb,double precision,double precision)'::regprocedure))<>'a6f3e8ed50c8557f26e2cf4c2bb25db3'
     or md5(pg_get_functiondef('public.queuego_place_cash_order_core(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)'::regprocedure))<>'bc93d44b90ffd55589e36a1e45f498d9'
     or md5(pg_get_functiondef('public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)'::regprocedure))<>'a5729388564a186e9784d7e21df444f8'
     or md5(pg_get_functiondef('qg_private.guard_shop_free_delivery_policy()'::regprocedure))<>'c8126cc00f7ee983fccdd7c9851a069e'
     or md5(pg_get_functiondef('qg_private.guard_shop_managed_delivery_snapshot()'::regprocedure))<>'b8029eada20034e64ad4bdfb06f87b1e' then
    raise exception 'QueueGo checkout or shop-managed function source drifted; inspect before integration';
  end if;
  if to_regprocedure('public.queuego_place_cash_order(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)') is null
     or to_regprocedure('qg_private.queuego_store_delivery_policy_quote(uuid,numeric,numeric)') is not null then
    raise exception 'checkout wrapper missing or delivery policy helper already exists';
  end if;
  if not has_function_privilege('authenticated','public.queuego_place_cash_order(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)','EXECUTE')
     or has_function_privilege('anon','public.queuego_place_cash_order(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)','EXECUTE')
     or has_function_privilege('authenticated','public.queuego_place_cash_order_core(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)','EXECUTE')
     or has_function_privilege('anon','public.queuego_place_cash_order_core(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)','EXECUTE')
     or not has_function_privilege('authenticated','public.queuego_quote_cash_order(uuid,jsonb,double precision,double precision)','EXECUTE')
     or has_function_privilege('anon','public.queuego_quote_cash_order(uuid,jsonb,double precision,double precision)','EXECUTE')
     or not has_function_privilege('authenticated','public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)','EXECUTE')
     or has_function_privilege('anon','public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)','EXECUTE') then
    raise exception 'QueueGo checkout, quote, or assignment ACL drifted';
  end if;
  if to_regclass('public.shop_profiles') is null or to_regclass('public.orders') is null
     or to_regclass('public.deliveries') is null or to_regclass('public.payments') is null
     or to_regclass('public.queuego_cash_order_locks') is null or to_regclass('public.qg_rider_order_offers') is null then
    raise exception 'QueueGo checkout or central dispatch dependency missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='shop_profiles' and column_name='merchant_free_delivery_enabled')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='shop_profiles' and column_name='merchant_free_delivery_minimum')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='shop_profiles' and column_name='merchant_free_delivery_max_subsidy')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='orders' and column_name='merchant_delivery_funded')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='orders' and column_name='merchant_delivery_subsidy_amount')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='orders' and column_name='rider_delivery_payout') then
    raise exception 'store-funded delivery snapshot columns missing';
  end if;
  select count(*) into v_count from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal
    and tgname='orders_set_gp_trg' and tgfoid='public.orders_set_gp()'::regprocedure;
  if v_count<>1 then raise exception 'exactly one canonical GP trigger is required'; end if;
  select count(*) into v_count from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal
    and tgname='orders_shop_free_delivery_policy_guard' and tgfoid='qg_private.guard_shop_free_delivery_policy()'::regprocedure;
  if v_count<>1 then raise exception 'canonical free-delivery update guard is required'; end if;
  select count(*) into v_count from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal
    and tgname='orders_shop_managed_delivery_snapshot_guard' and tgfoid='qg_private.guard_shop_managed_delivery_snapshot()'::regprocedure;
  if v_count<>1 then raise exception 'canonical shop-managed snapshot guard is required'; end if;
  select count(*) into v_count from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal
    and tgname='orders_shop_rider_membership_epoch_insert_guard';
  if v_count<>1 then raise exception 'Rider membership epoch capture is required'; end if;
  select count(*) into v_count from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal
    and tgname='orders_clear_central_offers_after_merchant_assignment';
  if v_count<>1 then raise exception 'atomic central-offer cleanup is required'; end if;
  select count(*) into v_count from pg_trigger where tgrelid='public.orders'::regclass and not tgisinternal
    and tgname='orders_shop_free_delivery_policy_insert_guard';
  if v_count<>0 then raise exception 'checkout insert guard already exists'; end if;
end
$preflight$;
create or replace function qg_private.queuego_store_delivery_policy_quote(
  p_shop_id uuid,p_subtotal numeric,p_base_delivery_fee numeric
) returns jsonb language plpgsql security invoker set search_path to '' as $function$
declare
  v_enabled boolean; v_minimum numeric; v_max_subsidy numeric;
  v_base_fee numeric; v_customer_fee numeric; v_store_subsidy numeric:=0;
  v_eligible boolean:=false; v_reason text;
begin
  if p_shop_id is null or p_subtotal is null or p_subtotal<=0
     or p_base_delivery_fee is null or p_base_delivery_fee<0 then
    raise exception 'invalid delivery quote inputs';
  end if;
  select sp.merchant_free_delivery_enabled,sp.merchant_free_delivery_minimum,
         sp.merchant_free_delivery_max_subsidy
    into v_enabled,v_minimum,v_max_subsidy
  from public.shop_profiles sp
  where sp.id=p_shop_id and sp.status='active'
    and sp.archived_at is null and sp.delivery_enabled is true
  for share;
  if not found then raise exception 'shop Delivery must be enabled'; end if;
  v_base_fee:=round(greatest(p_base_delivery_fee,0),2);
  v_customer_fee:=v_base_fee;
  if v_enabled is distinct from true then
    v_reason:='policy_disabled';
  elsif p_subtotal<coalesce(v_minimum,0) then
    v_reason:='minimum_order_not_met';
  elsif v_max_subsidy is not null and v_max_subsidy<v_base_fee then
    v_reason:='subsidy_cap_below_base_fee';
  else
    v_eligible:=true; v_customer_fee:=0; v_store_subsidy:=v_base_fee; v_reason:=null;
  end if;
  return jsonb_build_object(
    'base_delivery_fee',v_base_fee,'customer_delivery_fee',v_customer_fee,
    'store_subsidy_amount',v_store_subsidy,'rider_delivery_payout',v_base_fee,
    'free_delivery_enabled',coalesce(v_enabled,false),'free_delivery_eligible',v_eligible,
    'free_delivery_applied',v_eligible,'free_delivery_reason',v_reason,
    'minimum_order_amount',coalesce(v_minimum,0),'max_subsidy_amount',v_max_subsidy
  );
end
$function$;
revoke all on function qg_private.queuego_store_delivery_policy_quote(uuid,numeric,numeric) from public,anon,authenticated,service_role;
comment on function qg_private.queuego_store_delivery_policy_quote(uuid,numeric,numeric)
  is 'Canonical server-side QueueGo Delivery full-free-delivery policy quote shared by Customer quote and cash checkout.';
create or replace function public.queuego_quote_cash_order(
  p_shop_id uuid,
  p_items jsonb,
  p_delivery_lat double precision,
  p_delivery_lng double precision
)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_customer uuid;
  v_shop public.shop_profiles%rowtype;
  v_product public.products%rowtype;
  v_item jsonb;
  v_product_id uuid;
  v_qty integer;
  v_seen uuid[]:=array[]::uuid[];
  v_count integer:=0;
  v_subtotal numeric:=0;
  v_unit_price numeric;
  v_distance double precision;
  v_base_fee numeric;
  v_customer_fee numeric;
  v_store_subsidy numeric:=0;
  v_eligible boolean:=false;
  v_reason text;
  v_policy_quote jsonb;
begin
  if auth.uid() is null then raise exception 'customer login required'; end if;

  select u.id into v_customer
  from public.users u
  where u.auth_user_id=auth.uid()
    and u.role='customer'
    and u.status='active';
  if v_customer is null then raise exception 'active customer required'; end if;

  if p_shop_id is null
     or p_items is null
     or jsonb_typeof(p_items)<>'array'
     or jsonb_array_length(p_items) not between 1 and 30 then
    raise exception 'invalid cart';
  end if;

  if p_delivery_lat is null
     or p_delivery_lng is null
     or abs(p_delivery_lat)>90
     or abs(p_delivery_lng)>180
     or (p_delivery_lat=0 and p_delivery_lng=0) then
    raise exception 'delivery location required';
  end if;

  select s.* into v_shop
  from public.shop_profiles s
  join public.users u on u.id=s.user_id
  where s.id=p_shop_id
    and s.status='active'
    and s.archived_at is null
    and s.delivery_enabled=true
    and u.role='shop'
    and u.status='active'
  for share of s;

  if not found then raise exception 'shop unavailable'; end if;
  if v_shop.latitude is null
     or v_shop.longitude is null
     or (v_shop.latitude=0 and v_shop.longitude=0) then
    raise exception 'shop pickup location required';
  end if;

  if exists(
    select 1 from public.shop_open_states x
    where x.shop_id=p_shop_id
      and x.is_open=false
      and (x.resume_at is null or x.resume_at>now())
  ) then
    raise exception 'shop closed';
  end if;

  v_distance:=public.queuego_assert_service_route(
    v_shop.latitude,v_shop.longitude,p_delivery_lat,p_delivery_lng,
    coalesce(v_shop.public_category,'delivery')
  )::double precision;

  if v_distance is null or v_distance<0 then
    raise exception 'invalid service-area route distance';
  end if;

  v_base_fee:=case
    when v_distance<=5 then 30
    when v_distance<=6 then 40
    when v_distance<=7 then 50
    else 50+ceil(v_distance-7)*10
  end;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_count:=v_count+1;
    if jsonb_typeof(v_item)<>'object'
       or nullif(trim(v_item->>'product_id'),'') is null
       or (v_item->>'qty') !~ '^[1-9][0-9]?$' then
      raise exception 'invalid cart item';
    end if;

    v_product_id:=(v_item->>'product_id')::uuid;
    v_qty:=(v_item->>'qty')::integer;
    if v_product_id=any(v_seen) then
      raise exception 'duplicate product in cart';
    end if;
    v_seen:=array_append(v_seen,v_product_id);

    select p.* into v_product
    from public.products p
    where p.id=v_product_id
      and p.shop_id=p_shop_id
      and p.available=true
      and p.delivery_available=true
    for share;

    if not found then raise exception 'product unavailable'; end if;
    v_unit_price:=coalesce(v_product.delivery_price,v_product.price);
    if v_unit_price is null or v_unit_price<0 then
      raise exception 'invalid product price';
    end if;
    v_subtotal:=v_subtotal+(v_unit_price*v_qty);
  end loop;

  if v_count<>jsonb_array_length(p_items) then
    raise exception 'invalid cart';
  end if;
  v_subtotal:=round(v_subtotal,2);
  if v_subtotal<=0 then raise exception 'empty order total'; end if;

  v_policy_quote:=qg_private.queuego_store_delivery_policy_quote(p_shop_id,v_subtotal,v_base_fee);
  v_customer_fee:=(v_policy_quote->>'customer_delivery_fee')::numeric;
  v_store_subsidy:=(v_policy_quote->>'store_subsidy_amount')::numeric;
  v_eligible:=coalesce((v_policy_quote->>'free_delivery_eligible')::boolean,false);
  v_reason:=v_policy_quote->>'free_delivery_reason';

  return jsonb_build_object(
    'quote_kind','queuego_delivery_checkout_quote_v1',
    'quote_mode','checkout_authoritative',
    'checkout_integrated',true,
    'shop_id',p_shop_id,
    'subtotal',v_subtotal,
    'distance_km',round(v_distance::numeric,2),
    'base_delivery_fee',v_base_fee,
    'customer_delivery_fee',v_customer_fee,
    'delivery_fee',v_customer_fee,
    'store_subsidy_amount',v_store_subsidy,
    'rider_delivery_payout',v_base_fee,
    'total_amount',v_subtotal+v_customer_fee,
    'free_delivery_enabled',coalesce(v_shop.merchant_free_delivery_enabled,false),
    'free_delivery_eligible',v_eligible,
    'free_delivery_applied',v_eligible,
    'free_delivery_reason',v_reason,
    'minimum_order_amount',coalesce(v_shop.merchant_free_delivery_minimum,0),
    'max_subsidy_amount',v_shop.merchant_free_delivery_max_subsidy
  );
end
$function$;
CREATE OR REPLACE FUNCTION public.queuego_place_cash_order_core(p_order_id uuid, p_shop_id uuid, p_items jsonb, p_delivery_lat double precision, p_delivery_lng double precision, p_delivery_address text, p_expected_subtotal numeric, p_expected_delivery_fee numeric, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_customer uuid; v_shop public.shop_profiles%rowtype; v_product public.products%rowtype; v_item jsonb;
  v_product_id uuid; v_qty integer; v_count integer:=0; v_subtotal numeric:=0; v_fee numeric; v_customer_fee numeric; v_total numeric;
  v_store_subsidy numeric:=0; v_policy_quote jsonb; v_free_delivery boolean:=false;
  v_distance double precision; v_a double precision; v_number text;
  v_old public.orders%rowtype; v_seen uuid[]:=array[]::uuid[];
begin
  if auth.uid() is null then raise exception 'customer login required'; end if;
  perform set_config('queuego.market_checkout','on',true);

  select u.id into v_customer
  from public.users u
  where u.auth_user_id=auth.uid() and u.role='customer' and u.status='active';

  if v_customer is null then raise exception 'active customer required'; end if;
  if p_order_id is null then raise exception 'order id required'; end if;

  perform pg_advisory_xact_lock(hashtextextended(v_customer::text,121));

  select * into v_old from public.orders where id=p_order_id;
  if found then
    if v_old.customer_id is distinct from v_customer then raise exception 'order id already in use'; end if;
    return jsonb_build_object(
      'id',v_old.id,'order_number',v_old.order_number,'status',v_old.status,
      'subtotal',v_old.subtotal,'delivery_fee',v_old.delivery_fee,
      'total_amount',v_old.total_amount,'gp_amount',v_old.gp_amount,
      'base_delivery_fee',greatest(coalesce(v_old.rider_delivery_payout,v_old.delivery_fee),0),
      'store_subsidy_amount',coalesce(v_old.merchant_delivery_subsidy_amount,0),
      'rider_delivery_payout',coalesce(v_old.rider_delivery_payout,v_old.delivery_fee),
      'free_delivery_applied',coalesce(v_old.merchant_delivery_funded,false),
      'checkout_integrated',true,'replayed',true
    );
  end if;

  if exists(
    select 1 from public.orders
    where customer_id=v_customer and order_type='shopping'
      and status in ('pending','accepted','searching_rider','rider_assigned','preparing','ready','assigned','picked_up','in_progress')
  ) then
    raise exception 'customer has an active order';
  end if;

  if p_shop_id is null or p_items is null or jsonb_typeof(p_items)<>'array'
     or jsonb_array_length(p_items) not between 1 and 30 then
    raise exception 'invalid cart';
  end if;

  if p_delivery_lat is null or p_delivery_lng is null
     or abs(p_delivery_lat)>90 or abs(p_delivery_lng)>180
     or (p_delivery_lat=0 and p_delivery_lng=0) then
    raise exception 'delivery location required';
  end if;

  if length(trim(coalesce(p_delivery_address,'')))<3 or length(p_delivery_address)>500 then
    raise exception 'delivery address required';
  end if;
  if length(coalesce(p_note,''))>500 then raise exception 'note too long'; end if;

  select s.* into v_shop
  from public.shop_profiles s
  join public.users u on u.id=s.user_id
  where s.id=p_shop_id and s.status='active' and u.role='shop' and u.status='active'
  for share of s;

  if not found then raise exception 'shop unavailable'; end if;
  if v_shop.delivery_enabled is distinct from true then raise exception 'shop Delivery must be enabled'; end if;
  if v_shop.latitude is null or v_shop.longitude is null or (v_shop.latitude=0 and v_shop.longitude=0) then
    raise exception 'shop pickup location required';
  end if;

  if exists(
    select 1 from public.shop_open_states x
    where x.shop_id=p_shop_id and x.is_open=false and (x.resume_at is null or x.resume_at>now())
  ) then
    raise exception 'shop closed';
  end if;

  v_distance:=public.queuego_assert_service_route(
    v_shop.latitude,v_shop.longitude,p_delivery_lat,p_delivery_lng,
    coalesce(v_shop.public_category,'delivery')
  )::double precision;

  v_fee:=case
    when v_distance<=5 then 30
    when v_distance<=6 then 40
    when v_distance<=7 then 50
    else 50+ceil(v_distance-7)*10
  end;

  for v_item in select value from jsonb_array_elements(p_items) order by (value->>'product_id')::uuid loop
    v_count:=v_count+1;
    if jsonb_typeof(v_item)<>'object'
       or (v_item->>'product_id') is null
       or (v_item->>'qty') !~ '^[1-9][0-9]?$' then
      raise exception 'invalid cart item';
    end if;

    v_product_id:=(v_item->>'product_id')::uuid;
    v_qty:=(v_item->>'qty')::integer;

    if v_product_id=any(v_seen) then raise exception 'duplicate product in cart'; end if;
    v_seen:=array_append(v_seen,v_product_id);

    select * into v_product
    from public.products
    where id=v_product_id and shop_id=p_shop_id and available=true and delivery_available=true
    for update;

    if not found then raise exception 'product unavailable'; end if;
    if coalesce(v_product.delivery_price,v_product.price)<0 then raise exception 'invalid product price'; end if;

    v_subtotal:=v_subtotal+coalesce(v_product.delivery_price,v_product.price)*v_qty;
  end loop;

  v_subtotal:=round(v_subtotal,2);
  if v_subtotal<=0 then raise exception 'empty order total'; end if;
  v_policy_quote:=qg_private.queuego_store_delivery_policy_quote(p_shop_id,v_subtotal,v_fee);
  v_customer_fee:=(v_policy_quote->>'customer_delivery_fee')::numeric;
  v_store_subsidy:=(v_policy_quote->>'store_subsidy_amount')::numeric;
  v_free_delivery:=coalesce((v_policy_quote->>'free_delivery_eligible')::boolean,false);
  -- Accept the legacy base fee or the new authoritative customer fee.
  -- The server always recomputes the policy and never trusts a client discount.
  if p_expected_subtotal is distinct from v_subtotal
     or (p_expected_delivery_fee is distinct from v_fee
         and p_expected_delivery_fee is distinct from v_customer_fee) then
    raise exception 'price or delivery fee changed; refresh checkout';
  end if;
  v_total:=v_subtotal+v_customer_fee;
  v_number:=public.qg_next_order_number();

  insert into public.orders(
    id,order_number,customer_id,shop_id,order_type,sales_channel,status,
    subtotal,delivery_fee,total_amount,rider_delivery_payout,
    merchant_delivery_funded,merchant_delivery_subsidy_amount,
    pickup_address,pickup_latitude,pickup_longitude,
    delivery_address,delivery_latitude,delivery_longitude,
    note,created_by,rider_search_started_at
  )
  values(
    p_order_id,v_number,v_customer,p_shop_id,'shopping','QUEUEGO_DELIVERY','searching_rider',
    v_subtotal,v_customer_fee,v_total,
    case when v_free_delivery then v_fee else null end,
    v_free_delivery,
    case when v_free_delivery then v_store_subsidy else 0 end,
    v_shop.address,v_shop.latitude,v_shop.longitude,
    trim(p_delivery_address),p_delivery_lat,p_delivery_lng,
    nullif(trim(p_note),''),v_customer,now()
  );

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_product_id:=(v_item->>'product_id')::uuid;
    v_qty:=(v_item->>'qty')::integer;
    select * into v_product from public.products where id=v_product_id;

    insert into public.order_items(
      order_id,product_id,item_type,item_name,description,quantity,unit_price,total_price
    )
    values(
      p_order_id,v_product_id,'product',v_product.name,v_product.description,v_qty,
      coalesce(v_product.delivery_price,v_product.price),
      round(coalesce(v_product.delivery_price,v_product.price)*v_qty,2)
    );
  end loop;

  insert into public.payments(order_id,payer_id,amount,payment_method,status,note)
  values(
    p_order_id,v_customer,v_total,'cash','pending',
    'ไรเดอร์สำรองจ่ายค่าสินค้าให้ร้าน แล้วเก็บเงินสดจากลูกค้า'
  );

  insert into public.deliveries(
    order_id,status,pickup_address,pickup_latitude,pickup_longitude,
    delivery_address,delivery_latitude,delivery_longitude,distance_km,delivery_fee,note
  )
  values(
    p_order_id,'pending',v_shop.address,v_shop.latitude,v_shop.longitude,
    trim(p_delivery_address),p_delivery_lat,p_delivery_lng,
    round(v_distance::numeric,2),v_customer_fee,'Rider-first search'
  );

  insert into public.queuego_cash_order_locks(order_id) values(p_order_id);

  -- Do not notify the merchant here. rider_claim_order() notifies the merchant
  -- only after a Rider has accepted the job.

  return (
    select jsonb_build_object(
      'id',o.id,'order_number',o.order_number,'status',o.status,
      'subtotal',o.subtotal,'delivery_fee',o.delivery_fee,
      'total_amount',o.total_amount,'gp_amount',o.gp_amount,
      'base_delivery_fee',v_fee,'store_subsidy_amount',v_store_subsidy,
      'rider_delivery_payout',case when v_free_delivery then v_fee else null end,
      'free_delivery_applied',v_free_delivery,'checkout_integrated',true,'replayed',false
    )
    from public.orders o where o.id=p_order_id
  );
end
$function$;
create or replace function qg_private.guard_shop_free_delivery_policy()
returns trigger language plpgsql security invoker set search_path to '' as $function$
declare v_enabled boolean; v_minimum numeric; v_max_subsidy numeric;
begin
  if new.merchant_delivery_funded is distinct from true then return new; end if;
  if tg_op='UPDATE'
     and old.merchant_delivery_funded is true
     and new.merchant_delivery_funded is true
     and new.merchant_delivery_subsidy_amount is not distinct from old.merchant_delivery_subsidy_amount
     and new.rider_delivery_payout is not distinct from old.rider_delivery_payout
     and new.delivery_fee is not distinct from old.delivery_fee then
    return new;
  end if;
  if current_setting('queuego.shop_managed_delivery',true) is distinct from 'rpc'
     and current_setting('queuego.market_checkout',true) is distinct from 'on' then
    raise exception 'store-funded free delivery requires canonical checkout or shop assignment RPC';
  end if;
  select sp.merchant_free_delivery_enabled,sp.merchant_free_delivery_minimum,
         sp.merchant_free_delivery_max_subsidy
    into v_enabled,v_minimum,v_max_subsidy
  from public.shop_profiles sp
  where sp.id=new.shop_id and sp.status='active'
    and sp.archived_at is null and sp.delivery_enabled is true
  for share;
  if not found or v_enabled is distinct from true then
    raise exception 'merchant free delivery is disabled for this shop';
  end if;
  if coalesce(new.subtotal,0)<coalesce(v_minimum,0) then
    raise exception 'order subtotal is below the shop free-delivery minimum';
  end if;
  if coalesce(new.delivery_fee,0)<>0 then
    raise exception 'store-funded free delivery must have zero customer delivery fee';
  end if;
  if v_max_subsidy is not null and coalesce(new.merchant_delivery_subsidy_amount,0)>v_max_subsidy then
    raise exception 'rider subsidy exceeds the shop free-delivery cap';
  end if;
  if coalesce(new.merchant_delivery_subsidy_amount,0)
     is distinct from coalesce(new.rider_delivery_payout,new.delivery_fee,0) then
    raise exception 'store-funded subsidy must equal the preserved per-order Rider payout';
  end if;
  return new;
end
$function$;
create or replace function qg_private.guard_shop_managed_delivery_snapshot()
returns trigger language plpgsql security invoker set search_path to '' as $function$
begin
  if new.delivery_assignment_source is distinct from old.delivery_assignment_source
     or new.merchant_delivery_funded is distinct from old.merchant_delivery_funded
     or new.merchant_delivery_subsidy_amount is distinct from old.merchant_delivery_subsidy_amount then
    if current_setting('queuego.shop_managed_delivery',true) is distinct from 'rpc' then
      raise exception 'shop-managed delivery snapshot requires authoritative RPC';
    end if;
    if old.delivery_assignment_source<>'central'
       or old.rider_id is not null or old.status<>'searching_rider' then
      raise exception 'shop-managed delivery snapshot is immutable after assignment';
    end if;
    if old.merchant_delivery_funded then
      if new.merchant_delivery_funded is distinct from true
         or new.merchant_delivery_subsidy_amount is distinct from old.merchant_delivery_subsidy_amount
         or new.rider_delivery_payout is distinct from old.rider_delivery_payout
         or coalesce(new.delivery_fee,0)<>0
         or new.delivery_assignment_source is distinct from 'merchant'
         or new.rider_id is null
         or new.status is distinct from 'rider_assigned' then
        raise exception 'store-funded checkout snapshot is immutable after checkout';
      end if;
    end if;
  end if;
  return new;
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
drop trigger orders_shop_free_delivery_policy_guard on public.orders;
create trigger orders_shop_free_delivery_policy_guard
before update of delivery_fee,rider_delivery_payout,merchant_delivery_funded,merchant_delivery_subsidy_amount
on public.orders for each row execute function qg_private.guard_shop_free_delivery_policy();
create trigger orders_shop_free_delivery_policy_insert_guard
before insert on public.orders for each row execute function qg_private.guard_shop_free_delivery_policy();
comment on function public.queuego_quote_cash_order(uuid,jsonb,double precision,double precision)
  is 'Read-only Customer quote using the same server-side shop subsidy policy applied by cash checkout.';
comment on function public.queuego_place_cash_order_core(uuid,uuid,jsonb,double precision,double precision,text,numeric,numeric,text)
  is 'Canonical QueueGo Delivery cash checkout; applies the authoritative store-funded free-delivery snapshot when eligible.';
comment on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean)
  is 'Idempotent shop Rider batch assignment; preserves checkout-committed store subsidy snapshots and per-order GP.';
commit;
