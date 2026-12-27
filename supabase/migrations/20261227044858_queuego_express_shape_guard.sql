-- Forward-only Express order shape, while the feature remains disabled.
-- The existing fulfillment_vertical constraint continues to prevent Express inserts
-- until request, dispatcher, claim, action, payment and timeout are composed.
begin;
set local lock_timeout='5s';

do $preflight$
begin
 if (select count(*) from public.orders where fulfillment_vertical='express')<>0
    or exists (select 1 from pg_constraint where conrelid='public.orders'::regclass
                and conname='orders_express_shape_check')
    or pg_get_constraintdef((select oid from pg_constraint
        where conrelid='public.orders'::regclass and conname='orders_fulfillment_vertical_check'))
       <> 'CHECK ((fulfillment_vertical = ANY (ARRAY[''food''::text, ''market''::text, ''grocery''::text, ''ride''::text])))'
 then raise exception 'Express shape preflight differs from reviewed Production'; end if;
end $preflight$;

alter table public.orders add constraint orders_express_shape_check check (
 fulfillment_vertical <> 'express' or (
  order_type='service' and shop_id is null and market_order_id is null
  and route_bundle_id is null
  and subtotal=0 and gp_rate=0 and gp_amount=0
  and delivery_fee>0 and delivery_fee::text not in ('NaN','Infinity','-Infinity')
  and total_amount=delivery_fee and express_distance_km>0
  and express_distance_km::text not in ('NaN','Infinity','-Infinity')
  and express_duration_minutes>0 and express_duration_minutes::text not in ('NaN','Infinity','-Infinity')
  and express_platform_fee>=0 and express_platform_fee::text not in ('NaN','Infinity','-Infinity')
  and express_platform_fee<=delivery_fee
  and rider_delivery_payout=delivery_fee-express_platform_fee
  and length(trim(express_item_type)) between 1 and 80
  and express_weight_kg>0 and express_weight_kg::text not in ('NaN','Infinity','-Infinity')
  and length(trim(express_size)) between 1 and 50
  and express_vehicle_type in ('motorcycle','car','saleng')
  and length(trim(express_sender_name)) between 1 and 120
  and length(trim(express_sender_phone)) between 5 and 30
  and length(trim(express_receiver_name)) between 1 and 120
  and length(trim(express_receiver_phone)) between 5 and 30
  and rider_search_started_at is not null
  and pickup_latitude is not null and pickup_longitude is not null
  and delivery_latitude is not null and delivery_longitude is not null
 ));

create unique index orders_one_active_express_customer_idx on public.orders(customer_id)
 where fulfillment_vertical='express' and status not in ('completed','cancelled','no_rider_available');
commit;
