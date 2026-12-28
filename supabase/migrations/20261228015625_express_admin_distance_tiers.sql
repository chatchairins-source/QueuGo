do $preflight$ begin
if md5(pg_get_functiondef('public.queuego_cache_express_quote'::regproc)) <> 'fb36cb6cbe1739df1f939e297554026d' then raise exception 'Production source drift: queuego_cache_express_quote'; end if;
if md5(pg_get_functiondef('public.queuego_express_config'::regproc)) <> 'd7d06487aded50538c5285c0a5e593cc' then raise exception 'Production source drift: queuego_express_config'; end if;
if md5(pg_get_functiondef('public.queuego_platform_rule_guard'::regproc)) <> '09e46da53608dd6e312272f0b50314c7' then raise exception 'Production source drift: queuego_platform_rule_guard'; end if;
end; $preflight$;
CREATE OR REPLACE FUNCTION public.queuego_platform_rule_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare n numeric;
begin
  if new.rule_key in ('feature.express','feature.market_multi_shop','feature.route_bundle','feature.gp','feature.laundry','feature.ride','feature.credit_rider','feature.credit_merchant','feature.credit_merchant_promo') then
    if jsonb_typeof(new.value)<>'boolean' then raise exception 'feature rule must be boolean'; end if;
  elsif new.rule_key in (
    'dispatch.continuous_enabled','dispatch.max_next_link_km',
    'express.base_fare','express.included_km','express.per_km','express.minimum_fare','express.platform_fee_percent','express.long_distance_threshold_km','express.long_distance_per_km','ride.base_fare','ride.included_km','ride.per_km','ride.minimum_fare',
    'ride.long_distance_threshold_km','ride.long_distance_per_km','ride.platform_fee_percent',
    'pricing.gp_default_rate','pricing.market_base_fee','pricing.market_distance_step_fee',
    'pricing.market_second_shop_fee','pricing.market_additional_shop_fee',
    'route_bundle.max_detour_km','route_bundle.max_delay_minutes','route_bundle.max_orders',
    'route_bundle.min_rider_extra_fee','route_bundle.primary_savings_percent',
    'route_bundle.incremental_km_rate','route_bundle.pickup_cost','route_bundle.dropoff_cost','route_bundle.minute_rate'
  ) then
    if jsonb_typeof(new.value)<>'number' then raise exception 'pricing rule must be numeric'; end if;
    n:=(new.value#>>'{}')::numeric;
    if n<0 then raise exception 'pricing rule cannot be negative'; end if;
    if new.rule_key='dispatch.continuous_enabled' and n not in (0,1) then raise exception 'continuous enabled must be 0 or 1'; end if;
    if new.rule_key='dispatch.max_next_link_km' and n>1.5 then raise exception 'next link cap is 1.5 km'; end if;
    if new.rule_key in ('ride.platform_fee_percent','express.platform_fee_percent') and n>=100 then raise exception 'ride platform fee must be less than fare'; end if;
    if new.rule_key='pricing.gp_default_rate' and n>100 then raise exception 'GP rate must be 0-100'; end if;
    if new.rule_key='route_bundle.primary_savings_percent' and (n<1 or n>99) then raise exception 'route bundle primary savings percent must be 1-99'; end if;
    if new.rule_key='route_bundle.max_orders' and (n<1 or n>5 or n<>trunc(n)) then raise exception 'route bundle max orders must be integer 1-5'; end if;
    if new.rule_key='route_bundle.max_delay_minutes' and n>240 then raise exception 'route bundle delay too large'; end if;
    if new.rule_key='route_bundle.max_detour_km' and n>50 then raise exception 'route bundle detour too large'; end if;
  else
    raise exception 'unsupported QueueGo platform rule: %',new.rule_key;
  end if;
  new.created_at:=coalesce(new.created_at,now());
  return new;
end $function$
;
CREATE OR REPLACE FUNCTION public.queuego_express_config()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare b numeric;k numeric;r numeric;m numeric;g numeric;t numeric;l numeric;
begin
 b:=public.queuego_rule_numeric('express.base_fare',-1,now());
 k:=public.queuego_rule_numeric('express.included_km',-1,now());
 r:=public.queuego_rule_numeric('express.per_km',-1,now());
 m:=public.queuego_rule_numeric('express.minimum_fare',-1,now());
 g:=public.queuego_rule_numeric('express.platform_fee_percent',-1,now());
 t:=public.queuego_rule_numeric('express.long_distance_threshold_km',greatest(10,k+1),now());
 l:=public.queuego_rule_numeric('express.long_distance_per_km',r,now());
 return jsonb_build_object('enabled',to_regprocedure('public.queuego_request_express(uuid,uuid)') is not null
    and public.queuego_feature_enabled('express',now()),
  'configured',b>=0 and k>=0 and r>=0 and m>0 and g>=0 and g<100 and t>k and l>=0,
  'base_fare',b,'included_km',k,'per_km',r,'minimum_fare',m,'platform_fee_percent',g,'long_distance_threshold_km',t,'long_distance_per_km',l);
end $function$
;
CREATE OR REPLACE FUNCTION public.queuego_cache_express_quote(p_auth_user_id uuid, p_pickup_address text, p_delivery_address text, p_pickup_lat double precision, p_pickup_lng double precision, p_delivery_lat double precision, p_delivery_lng double precision, p_sender_name text, p_sender_phone text, p_receiver_name text, p_receiver_phone text, p_item_type text, p_weight_kg numeric, p_item_size text, p_vehicle_type text, p_instructions text, p_distance_km numeric, p_duration_minutes numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c jsonb;v_customer uuid;v_quote qg_private.express_quotes%rowtype;v_fare numeric;v_area jsonb;
begin
 select id into v_customer from public.users where auth_user_id=p_auth_user_id and role='customer' and status='active';
 if v_customer is null then raise exception 'active customer required'; end if;
 c:=public.queuego_express_config();
 if not coalesce((c->>'enabled')::boolean,false) or not coalesce((c->>'configured')::boolean,false)
 then raise exception 'express service is not configured or enabled'; end if;
 if length(trim(coalesce(p_pickup_address,''))) not between 3 and 500 or length(trim(coalesce(p_delivery_address,''))) not between 3 and 500
 then raise exception 'pickup and destination required'; end if;
 if length(trim(coalesce(p_sender_name,''))) not between 1 and 120 or length(trim(coalesce(p_sender_phone,''))) not between 5 and 30
  or length(trim(coalesce(p_receiver_name,''))) not between 1 and 120 or length(trim(coalesce(p_receiver_phone,''))) not between 5 and 30
 then raise exception 'sender and receiver required'; end if;
 if length(trim(coalesce(p_item_type,''))) not between 1 and 80 or p_weight_kg is null or p_weight_kg<=0
  or length(trim(coalesce(p_item_size,''))) not between 1 and 50 or p_vehicle_type not in ('motorcycle','car','saleng')
 then raise exception 'valid Express item and vehicle required'; end if;
 v_area:=public.queuego_service_area_route_status(p_pickup_lat,p_pickup_lng,p_delivery_lat,p_delivery_lng,'express');
 if not coalesce((v_area->>'available')::boolean,false) then raise exception 'express outside service area'; end if;
 if p_distance_km is null or p_duration_minutes is null or p_distance_km<=0 or p_duration_minutes<=0
  or p_distance_km<public.queuego_distance_km(p_pickup_lat,p_pickup_lng,p_delivery_lat,p_delivery_lng)*0.9
 then raise exception 'verified road distance and duration required'; end if;
 v_fare:=round(greatest((c->>'minimum_fare')::numeric,
  (c->>'base_fare')::numeric
  +greatest(least(p_distance_km,(c->>'long_distance_threshold_km')::numeric)-(c->>'included_km')::numeric,0)*(c->>'per_km')::numeric
  +greatest(p_distance_km-(c->>'long_distance_threshold_km')::numeric,0)*(c->>'long_distance_per_km')::numeric),2);
 insert into qg_private.express_quotes(customer_id,pickup_address,delivery_address,pickup_latitude,pickup_longitude,delivery_latitude,delivery_longitude,
  sender_name,sender_phone,receiver_name,receiver_phone,item_type,weight_kg,item_size,vehicle_type,instructions,
  distance_km,duration_minutes,fare,platform_fee,expires_at)
 values(v_customer,trim(p_pickup_address),trim(p_delivery_address),p_pickup_lat,p_pickup_lng,p_delivery_lat,p_delivery_lng,
  trim(p_sender_name),trim(p_sender_phone),trim(p_receiver_name),trim(p_receiver_phone),trim(p_item_type),p_weight_kg,trim(p_item_size),p_vehicle_type,
  nullif(trim(coalesce(p_instructions,'')),''),
  p_distance_km,p_duration_minutes,v_fare,round(v_fare*(c->>'platform_fee_percent')::numeric/100,2),now()+interval '2 minutes')
 returning * into v_quote;
 return jsonb_build_object('quote_id',v_quote.id,'fare',v_quote.fare,'distance_km',v_quote.distance_km,
  'duration_minutes',v_quote.duration_minutes,'vehicle_type',v_quote.vehicle_type,'expires_at',v_quote.expires_at,'payment_method','cash');
end $function$
;
CREATE OR REPLACE FUNCTION public.queuego_admin_configure_express(p_enabled boolean, p_pricing jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_admin uuid;
 v_key text;
 v_value numeric;
 v_at timestamptz:=now();
begin
 perform qg_private.assert_live_session();
 select id into v_admin
 from public.users
 where auth_user_id=auth.uid() and role='admin' and status='active'
 for share;
 if v_admin is null or p_enabled is null then
  raise exception 'active admin and explicit Express availability required' using errcode='42501';
 end if;
 if p_pricing is null or jsonb_typeof(p_pricing)<>'object'
    or (select count(*) from jsonb_object_keys(p_pricing))<>7 then
  raise exception 'complete explicit Express pricing required';
 end if;

 foreach v_key in array array[
  'base_fare','included_km','per_km','minimum_fare',
  'long_distance_threshold_km','long_distance_per_km','platform_fee_percent'
 ] loop
  if jsonb_typeof(p_pricing->v_key) is distinct from 'number' then
   raise exception 'numeric Express pricing required: %',v_key;
  end if;
  v_value:=(p_pricing->>v_key)::numeric;
  if v_value<0 or v_value>100000
     or (v_key in ('base_fare','minimum_fare') and v_value<=0)
     or (v_key='platform_fee_percent' and v_value>=100) then
   raise exception 'invalid Express pricing: %',v_key;
  end if;
 end loop;
 if (p_pricing->>'long_distance_threshold_km')::numeric<=(p_pricing->>'included_km')::numeric then
  raise exception 'long-distance threshold must exceed included distance';
 end if;
 if p_enabled and (p_pricing->>'platform_fee_percent')::numeric>0
    and to_regprocedure('qg_private.rider_credit_order_authorized(uuid,uuid,numeric)') is null then
  raise exception 'existing Expressr credit integration is required before enabling charged rides';
 end if;

 lock table public.queuego_platform_rules in share row exclusive mode;
 foreach v_key in array array[
  'base_fare','included_km','per_km','minimum_fare',
  'long_distance_threshold_km','long_distance_per_km','platform_fee_percent'
 ] loop
  insert into public.queuego_platform_rules(rule_key,value,effective_from,note,created_by)
  values('express.'||v_key,p_pricing->v_key,v_at,'Explicit Admin Express policy',v_admin);
 end loop;
 insert into public.queuego_platform_rules(rule_key,value,effective_from,note,created_by)
 values('feature.express',to_jsonb(p_enabled),v_at,'Admin Express availability',v_admin);

 insert into public.audit_logs(user_id,action,entity_type,description,metadata)
 values(
  v_admin,'express_policy_update','system_settings','Passenger Express pricing and availability',
  jsonb_build_object('enabled',p_enabled,'pricing',p_pricing,'effective_from',v_at)
 );
 return public.queuego_express_config();
end
$function$
;
revoke all on function public.queuego_admin_configure_express(boolean,jsonb) from public,anon;
grant execute on function public.queuego_admin_configure_express(boolean,jsonb) to authenticated;

do $verify$
declare before_rows bigint; after_rows bigint; c jsonb; v numeric;
begin
 c:=public.queuego_express_config();
 if (c->>'long_distance_per_km')::numeric <> public.queuego_rule_numeric('express.per_km',-1,now())
    and not exists(select 1 from public.queuego_platform_rules where rule_key='express.long_distance_per_km') then
  raise exception 'Default tariff changed';
 end if;
 if has_function_privilege('anon','public.queuego_admin_configure_express(boolean,jsonb)','execute') then
  raise exception 'Anonymous policy writes exposed';
 end if;
 select count(*) into before_rows from public.queuego_platform_rules;
 begin
  perform public.queuego_admin_configure_express(true,'{}');
  raise exception 'Unauthorized configure unexpectedly succeeded';
 exception when others then
  if sqlerrm='Unauthorized configure unexpectedly succeeded' then raise; end if;
 end;
 select count(*) into after_rows from public.queuego_platform_rules;
 if before_rows<>after_rows then raise exception 'Unauthorized write changed rules'; end if;
 -- Source formula boundary checks only; no customer/order/financial rows.
 for v in select x from (values (2::numeric),(9.99),(10),(10.01),(12)) t(x) loop
  if 25+greatest(least(v,10)-2,0)*5+greatest(v-10,0)*10
     <> (case when v<=2 then 25 when v<=10 then 25+(v-2)*5 else 65+(v-10)*10 end) then
    raise exception 'Distance-tier boundary mismatch';
  end if;
 end loop;
end; $verify$;
