-- Read-only, customer-scoped QueueGo Delivery checkout quote preview.
-- This does not create or mutate an order. The existing cash-order core remains
-- authoritative until a separately reviewed forward migration consumes this quote.
begin;

do $preflight$
begin
  if to_regclass('public.users') is null
     or to_regclass('public.shop_profiles') is null
     or to_regclass('public.products') is null
     or to_regclass('public.shop_open_states') is null then
    raise exception 'QueueGo customer checkout quote prerequisites are missing';
  end if;
  if to_regprocedure('public.queuego_assert_service_route(double precision,double precision,double precision,double precision,text)') is null then
    raise exception 'authoritative QueueGo service-area route validator is required';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='shop_profiles'
      and column_name='merchant_free_delivery_enabled'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='shop_profiles'
      and column_name='merchant_free_delivery_minimum'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='shop_profiles'
      and column_name='merchant_free_delivery_max_subsidy'
  ) then
    raise exception 'existing shop-owned free-delivery policy columns are required';
  end if;
end
$preflight$;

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

  v_customer_fee:=v_base_fee;
  if coalesce(v_shop.merchant_free_delivery_enabled,false) is distinct from true then
    v_reason:='policy_disabled';
  elsif v_subtotal<coalesce(v_shop.merchant_free_delivery_minimum,0) then
    v_reason:='minimum_order_not_met';
  elsif v_shop.merchant_free_delivery_max_subsidy is not null
        and v_shop.merchant_free_delivery_max_subsidy<v_base_fee then
    -- This policy promises fully free delivery, not a partial discount.
    v_reason:='subsidy_cap_below_base_fee';
  else
    v_eligible:=true;
    v_customer_fee:=0;
    v_store_subsidy:=v_base_fee;
    v_reason:=null;
  end if;

  return jsonb_build_object(
    'quote_kind','queuego_delivery_checkout_preview_v1',
    'quote_mode','preview_only',
    'checkout_integrated',false,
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

revoke all on function public.queuego_quote_cash_order(uuid,jsonb,double precision,double precision) from public,anon,authenticated;
grant execute on function public.queuego_quote_cash_order(uuid,jsonb,double precision,double precision) to authenticated;

comment on function public.queuego_quote_cash_order(uuid,jsonb,double precision,double precision)
is 'Read-only authenticated Customer preview for existing QueueGo cash checkout. Does not create orders; place-order core remains authoritative.';

commit;
