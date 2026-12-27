begin;
set local lock_timeout='5s';
do $preflight$ begin
 if (select md5(qual::text) from pg_policies where schemaname='public'
    and tablename='orders' and policyname='rider_orders_offered_select')
   <> 'd593db8beb27d1befcdc1010504c8d85'
 then raise exception 'selected Rider offer policy drift'; end if;
end $preflight$;
alter policy rider_orders_offered_select on public.orders to authenticated using (
 public.get_my_role()='rider'
 and (order_type='shopping' or (order_type='service' and fulfillment_vertical in ('ride','express')))
 and status='searching_rider' and rider_id is null
 and (select public.qg_has_live_rider_offer(orders.id))
);
commit;
