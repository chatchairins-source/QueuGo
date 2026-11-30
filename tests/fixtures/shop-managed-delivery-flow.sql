do $$
declare
  v_invite uuid;
  v_state jsonb;
  v_result jsonb;
  v_order uuid:='40000000-0000-0000-0000-000000000001';
  v_second_order uuid:='40000000-0000-0000-0000-000000000003';
  v_shop uuid:='20000000-0000-0000-0000-000000000001';
  v_other_shop uuid:='20000000-0000-0000-0000-000000000002';
  v_rider uuid:='30000000-0000-0000-0000-000000000001';
  v_auth_shop uuid:='10000000-0000-0000-0000-000000000001';
  v_auth_rider uuid:='10000000-0000-0000-0000-000000000002';
  v_batch_ids uuid[];
  v_rejected boolean:=false;
begin
  insert into public.users(id,auth_user_id,role,status,name,phone) values
    ('00000000-0000-0000-0000-000000000001',v_auth_shop,'shop','active','Shop A','0811111111'),
    ('00000000-0000-0000-0000-000000000002',v_auth_rider,'rider','active','Rider A','0812345678'),
    ('00000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000003','shop','active','Shop B','0822222222');

  insert into public.shop_profiles(id,user_id,shop_name,status,onboarding_status,archived_at) values
    (v_shop,'00000000-0000-0000-0000-000000000001','Shop A','active','approved',null),
    (v_other_shop,'00000000-0000-0000-0000-000000000003','Shop B','active','approved',null);

  update public.shop_profiles
  set shop_delivery_free_enabled=true,shop_delivery_free_minimum_order=0,shop_delivery_free_max_subsidy=10000
  where id=v_shop;

  insert into public.rider_profiles(id,user_id,rider_name,phone,status,metadata,vehicle_type,vehicle_status,vehicle_verified_at,vehicle_capacity_kg)
  values(v_rider,'00000000-0000-0000-0000-000000000002','Rider A','0812345678','active',
    '{"online":true,"available":true}'::jsonb,'motorcycle','active',now(),25);

  insert into public.orders(id,order_number,order_type,fulfillment_vertical,market_order_id,shop_id,status,rider_id,subtotal,delivery_fee,rider_delivery_payout,delivery_address)
  values
    (v_order,'QT-SHOP-A-001','shopping','food',null,v_shop,'ready',null,500,0,40,'Buriram address'),
    ('40000000-0000-0000-0000-000000000002','QT-SHOP-B-001','shopping','food',null,v_other_shop,'ready',null,250,0,30,'Other shop address');

  insert into public.deliveries(order_id,status) values(v_order,'pending');

  perform set_config('request.jwt.claim.sub',v_auth_shop::text,true);
  v_state:=public.queuego_shop_delivery_state();
  if jsonb_array_length(v_state->'orders')<>1 then raise exception 'shop state leaked or missed ready orders'; end if;
  if v_state->'orders'->0->>'order_id'<>v_order::text then raise exception 'shop state returned another shop order'; end if;

  v_invite:=public.queuego_shop_delivery_invite('+66812345678');
  if v_invite is null then raise exception 'invite id missing'; end if;

  perform set_config('request.jwt.claim.sub',v_auth_rider::text,true);
  v_state:=public.queuego_shop_delivery_state();
  if jsonb_array_length(v_state->'invites')<>1 then raise exception 'rider did not receive scoped invite'; end if;
  if public.queuego_shop_delivery_invite_action(v_invite,true)<>'accepted' then raise exception 'rider acceptance failed'; end if;

  perform set_config('request.jwt.claim.sub',v_auth_shop::text,true);
  v_result:=public.queuego_shop_delivery_assign(v_invite,array[v_order]::uuid[]);
  if (v_result->>'assigned_count')::integer<>1 or (v_result->>'settled')::boolean then
    raise exception 'batch assignment result invalid';
  end if;
  if not exists(select 1 from public.orders where id=v_order and status='ready' and rider_id=v_rider and delivery_fee=0 and subtotal=500) then
    raise exception 'assignment must preserve READY status and POS storefront pricing';
  end if;
  if not exists(select 1 from public.deliveries where order_id=v_order and rider_id=v_rider and status='assigned') then
    raise exception 'delivery assignment row was not updated';
  end if;
  if not exists(select 1 from public.shop_delivery_assignments
    where order_id=v_order and shop_id=v_shop and rider_id=v_rider
      and gp_rate_snapshot=0.10 and platform_fee_snapshot=50
      and customer_delivery_fee_snapshot=0 and shop_delivery_subsidy_snapshot=40) then
    raise exception 'per-order GP or store-funded free-delivery snapshot invalid';
  end if;

  v_state:=public.queuego_shop_delivery_state();
  if jsonb_array_length(v_state->'assigned_orders')<>1 then raise exception 'merchant assigned-order scope invalid'; end if;
  if jsonb_array_length(v_state->'orders')<>0 then raise exception 'assigned order still appears in ready queue'; end if;

  perform set_config('request.jwt.claim.sub',v_auth_rider::text,true);
  v_state:=public.queuego_shop_delivery_state();
  if jsonb_array_length(v_state->'orders')<>1 then raise exception 'rider assigned-order scope invalid'; end if;
  if v_state->'orders'->0->>'shop_name'<>'Shop A' then raise exception 'rider received another shop order'; end if;

  perform set_config('request.jwt.claim.sub',v_auth_shop::text,true);
  perform public.queuego_shop_delivery_revoke(v_invite);
  perform set_config('request.jwt.claim.sub',v_auth_rider::text,true);
  v_state:=public.queuego_shop_delivery_state();
  if jsonb_array_length(v_state->'shops')<>0 then raise exception 'revoked shop still grants new membership'; end if;
  if jsonb_array_length(v_state->'orders')<>1 then raise exception 'revocation must preserve already assigned work until completion'; end if;

  insert into public.orders(id,order_number,order_type,fulfillment_vertical,market_order_id,shop_id,status,subtotal,delivery_fee,rider_delivery_payout,delivery_address)
  values(v_second_order,'QT-SHOP-A-002','shopping','food',null,v_shop,'ready',300,0,35,'Buriram address');

  perform set_config('request.jwt.claim.sub',v_auth_shop::text,true);
  begin
    perform public.queuego_shop_delivery_assign(v_invite,array[v_second_order]::uuid[]);
  exception when others then
    v_rejected:=true;
  end;
  if not v_rejected then raise exception 'revoked rider must not receive new orders'; end if;

  select array_agg(gen_random_uuid()) into v_batch_ids from generate_series(1,21);
  v_rejected:=false;
  begin
    perform public.queuego_shop_delivery_assign(v_invite,v_batch_ids);
  exception when others then
    if sqlerrm like 'batch must contain%' then v_rejected:=true; else raise; end if;
  end;
  if not v_rejected then raise exception 'batch limit 20 was not enforced'; end if;
end $$;

select 'shop-managed-delivery-postgres-flow: PASS' as result;
