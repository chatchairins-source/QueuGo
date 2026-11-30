do $$
declare
  v_shop uuid:='20000000-0000-0000-0000-000000000001';
  v_rider uuid:='30000000-0000-0000-0000-000000000001';
  v_auth_shop uuid:='10000000-0000-0000-0000-000000000001';
  v_user_shop uuid:='00000000-0000-0000-0000-000000000001';
  v_membership uuid;
  v_settings jsonb;
  v_report jsonb;
  v_rejected boolean;
begin
  perform set_config('request.jwt.claim.sub',v_auth_shop::text,true);
  v_settings:=public.queuego_shop_delivery_save_settings(true,100,50);
  if (v_settings->>'free_delivery_enabled')::boolean is not true
     or (v_settings->>'minimum_order')::numeric<>100
     or (v_settings->>'max_subsidy')::numeric<>50 then
    raise exception 'shop free-delivery settings did not persist';
  end if;
  v_settings:=public.queuego_shop_delivery_settings();
  if (v_settings->>'delivery_enabled')::boolean is not true then
    raise exception 'shop delivery readiness was not preserved';
  end if;

  insert into public.shop_rider_memberships(shop_id,rider_id,invited_by,status)
  values(v_shop,v_rider,v_user_shop,'accepted') returning id into v_membership;

  insert into public.orders(id,order_number,order_type,fulfillment_vertical,market_order_id,shop_id,status,subtotal,delivery_fee,rider_delivery_payout,delivery_address)
  values
    ('40000000-0000-0000-0000-000000000011','QT-FREE-LOW','shopping','food',null,v_shop,'ready',99,0,25,'Buriram address'),
    ('40000000-0000-0000-0000-000000000012','QT-FREE-HIGH','shopping','food',null,v_shop,'ready',500,0,51,'Buriram address'),
    ('40000000-0000-0000-0000-000000000013','QT-FREE-OK','shopping','food',null,v_shop,'ready',500,0,40,'Buriram address'),
    ('40000000-0000-0000-0000-000000000014','QT-FREE-DISABLED','shopping','food',null,v_shop,'ready',500,0,40,'Buriram address');

  v_rejected:=false;
  begin
    insert into public.shop_delivery_assignments(order_id,shop_id,rider_id,batch_id,gp_rate_snapshot,platform_fee_snapshot,customer_delivery_fee_snapshot,shop_delivery_subsidy_snapshot)
    values('40000000-0000-0000-0000-000000000011',v_shop,v_rider,gen_random_uuid(),0.10,9.90,0,25);
  exception when others then
    if sqlerrm like 'order below shop-funded free delivery minimum%' then v_rejected:=true; else raise; end if;
  end;
  if not v_rejected then raise exception 'minimum-order funding guard was not enforced'; end if;

  v_rejected:=false;
  begin
    insert into public.shop_delivery_assignments(order_id,shop_id,rider_id,batch_id,gp_rate_snapshot,platform_fee_snapshot,customer_delivery_fee_snapshot,shop_delivery_subsidy_snapshot)
    values('40000000-0000-0000-0000-000000000012',v_shop,v_rider,gen_random_uuid(),0.10,50,0,51);
  exception when others then
    if sqlerrm like 'rider payout exceeds shop subsidy limit%' then v_rejected:=true; else raise; end if;
  end;
  if not v_rejected then raise exception 'maximum shop subsidy guard was not enforced'; end if;

  insert into public.shop_delivery_assignments(order_id,shop_id,rider_id,batch_id,gp_rate_snapshot,platform_fee_snapshot,customer_delivery_fee_snapshot,shop_delivery_subsidy_snapshot)
  values('40000000-0000-0000-0000-000000000013',v_shop,v_rider,gen_random_uuid(),0.10,50,0,40);

  v_report:=public.queuego_shop_delivery_report();
  if not exists(select 1 from jsonb_array_elements(v_report->'orders') x where x->>'order_number'='QT-FREE-OK') then
    raise exception 'shop delivery POS report omitted per-order GP/subsidy snapshot';
  end if;
  if (v_report->'totals'->>'order_count')::integer<2 then
    raise exception 'shop delivery POS report total must include all assignment snapshots';
  end if;

  perform public.queuego_shop_delivery_save_settings(false,100,0);
  v_rejected:=false;
  begin
    insert into public.shop_delivery_assignments(order_id,shop_id,rider_id,batch_id,gp_rate_snapshot,platform_fee_snapshot,customer_delivery_fee_snapshot,shop_delivery_subsidy_snapshot)
    values('40000000-0000-0000-0000-000000000014',v_shop,v_rider,gen_random_uuid(),0.10,50,0,40);
  exception when others then
    if sqlerrm like 'shop-funded free delivery is disabled%' then v_rejected:=true; else raise; end if;
  end;
  if not v_rejected then raise exception 'disabled shop free-delivery setting was not enforced'; end if;
end $$;

select 'shop-managed-delivery-settings-postgres-flow: PASS' as result;
