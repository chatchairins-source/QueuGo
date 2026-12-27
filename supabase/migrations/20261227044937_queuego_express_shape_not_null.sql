-- CHECK predicates evaluate UNKNOWN for NULL; require every Express snapshot field.
begin;
set local lock_timeout='5s';
do $preflight$
begin
 if md5(pg_get_constraintdef((select oid from pg_constraint where
    conrelid='public.orders'::regclass and conname='orders_express_shape_check')))
    <> 'ef74e5567b81a5fccfc365a38c46ee3a'
    or exists(select 1 from public.orders where fulfillment_vertical='express')
 then raise exception 'Express shape null guard preflight differs from reviewed Production'; end if;
end $preflight$;
alter table public.orders add constraint orders_express_required_fields_check check (
 fulfillment_vertical <> 'express' or num_nulls(
  customer_id,order_type,subtotal,gp_rate,gp_amount,delivery_fee,total_amount,
  express_distance_km,express_duration_minutes,express_platform_fee,
  rider_delivery_payout,express_item_type,express_weight_kg,express_size,
  express_vehicle_type,express_sender_name,express_sender_phone,
  express_receiver_name,express_receiver_phone,rider_search_started_at,
  pickup_address,pickup_latitude,pickup_longitude,
  delivery_address,delivery_latitude,delivery_longitude)=0
);
commit;
