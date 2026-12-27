-- Stage idempotent authenticated request against the existing quote and cash ledger.
-- Express remains disabled by the existing feature flag and vertical constraint.
begin;
set local lock_timeout='5s';
do $preflight$ begin
 if to_regprocedure('public.queuego_request_express(uuid,uuid)') is not null
  or md5(pg_get_functiondef('public.orders_set_gp()'::regprocedure)) <> '3c3cccf2a9164c3c8b7d660725553485'
 then raise exception 'Express request preflight differs from reviewed Production'; end if;
end $preflight$;
create or replace function public.queuego_request_express(p_request_id uuid,p_quote_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_customer uuid;q qg_private.express_quotes%rowtype;o public.orders%rowtype;
begin
 perform qg_private.assert_live_session();
 select id into v_customer from public.users where auth_user_id=auth.uid() and role='customer' and status='active';
 if v_customer is null or p_request_id is null then raise exception 'active customer and request required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(v_customer::text,8361));
 select * into q from qg_private.express_quotes where id=p_quote_id and customer_id=v_customer for update;
 if not found then raise exception 'quote unavailable'; end if;
 if q.order_id is not null then
  if q.order_id<>p_request_id then raise exception 'quote already used by another request'; end if;
  select * into o from public.orders where id=q.order_id and customer_id=v_customer;
  return jsonb_build_object('id',o.id,'order_number',o.order_number,'status',o.status,'fare',o.total_amount);
 end if;
 if not public.queuego_feature_enabled('express',now()) or q.expires_at<=now() then raise exception 'express disabled or quote expired'; end if;
 if exists(select 1 from public.orders where customer_id=v_customer and fulfillment_vertical='express'
  and status not in ('completed','cancelled','no_rider_available')) then raise exception 'finish current Express first'; end if;
 perform set_config('queuego.v22_transition','rpc',true);
 insert into public.orders(id,order_number,customer_id,order_type,fulfillment_vertical,status,payment_method,subtotal,delivery_fee,total_amount,gp_rate,gp_amount,
  pickup_address,pickup_latitude,pickup_longitude,delivery_address,delivery_latitude,delivery_longitude,
  express_distance_km,express_duration_minutes,express_platform_fee,express_item_type,express_weight_kg,express_size,express_vehicle_type,
  express_sender_name,express_sender_phone,express_receiver_name,express_receiver_phone,express_instructions,rider_delivery_payout,rider_search_started_at)
 values(p_request_id,public.qg_next_order_number(),v_customer,'service','express','searching_rider','cash',0,q.fare,q.fare,0,0,
  q.pickup_address,q.pickup_latitude,q.pickup_longitude,q.delivery_address,q.delivery_latitude,q.delivery_longitude,
  q.distance_km,q.duration_minutes,q.platform_fee,q.item_type,q.weight_kg,q.item_size,q.vehicle_type,
  q.sender_name,q.sender_phone,q.receiver_name,q.receiver_phone,q.instructions,q.fare-q.platform_fee,now()) returning * into o;
 insert into public.payments(order_id,amount,payment_method,status) values(o.id,o.total_amount,'cash','pending');
 insert into public.deliveries(order_id,status,delivery_fee,pickup_address,pickup_latitude,pickup_longitude,delivery_address,delivery_latitude,delivery_longitude)
 values(o.id,'pending',o.delivery_fee,o.pickup_address,o.pickup_latitude,o.pickup_longitude,o.delivery_address,o.delivery_latitude,o.delivery_longitude);
 insert into public.queuego_cash_order_locks(order_id) values(o.id);
 update qg_private.express_quotes set order_id=o.id where id=q.id;
 insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
 values(v_customer,'express_requested','order',o.id,'Express delivery requested',
  jsonb_build_object('quote_id',q.id,'fare',q.fare,'vehicle_type',q.vehicle_type,'weight_kg',q.weight_kg,'payment_method','cash'));
 return jsonb_build_object('id',o.id,'order_number',o.order_number,'status',o.status,'fare',o.total_amount);
end $$;
revoke all on function public.queuego_request_express(uuid,uuid) from public,anon;
grant execute on function public.queuego_request_express(uuid,uuid) to authenticated;

commit;
