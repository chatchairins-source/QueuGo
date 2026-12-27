-- Keep the existing five-second dispatcher and food cash timeout unchanged.
begin;
set local lock_timeout='5s';
do $preflight$ begin
 if to_regprocedure('qg_private.cancel_express_timeout_cash(integer)') is not null
 or md5(pg_get_functiondef('public.qg_dispatch_rider_offers()'::regprocedure)) <> '08754a7861db2f64bc5a0e58f480f67d'
 then raise exception 'Express timeout preflight differs from reviewed Production'; end if;
end $preflight$;

create function qg_private.cancel_express_timeout_cash(p_limit integer default 30)
returns integer language plpgsql security definer set search_path='' as $body$
declare v record; v_count integer:=0;
begin
 if session_user is distinct from 'postgres' then
  raise exception 'private cron session required' using errcode='42501';
 end if;
 if p_limit is null or p_limit<1 or p_limit>100 then raise exception 'invalid batch'; end if;
 for v in
  select o.id,o.customer_id,o.total_amount
  from public.orders o
  where o.fulfillment_vertical='express' and o.order_type='service'
   and o.shop_id is null and o.sales_channel is null and o.market_order_id is null
   and o.status='searching_rider' and o.rider_id is null
   and o.rider_assigned_at is null and o.paid_at is null and o.cancelled_at is null
   and o.created_at is not null and isfinite(o.created_at)
   and o.rider_search_started_at is not null and isfinite(o.rider_search_started_at)
   and o.rider_search_started_at>=o.created_at
   and o.rider_search_started_at<=clock_timestamp()
   and clock_timestamp()>=o.rider_search_started_at+interval '600 seconds'
   and (o.payment_status is null or lower(o.payment_status) in ('unpaid','pending'))
   and exists(select 1 from public.queuego_cash_order_locks l where l.order_id=o.id)
   and (select count(*) from public.payments p where p.order_id=o.id)=1
   and exists(select 1 from public.payments p where p.order_id=o.id
      and p.payment_method='cash' and p.status='pending' and p.paid_at is null
      and nullif(btrim(p.transaction_reference),'') is null and p.amount=o.total_amount
      and p.amount>0 and p.amount::text not in ('NaN','Infinity','-Infinity'))
   and (select count(*) from public.deliveries d where d.order_id=o.id)=1
   and exists(select 1 from public.deliveries d where d.order_id=o.id and d.status='pending' and d.rider_id is null)
   and not exists(select 1 from public.merchant_cash_receipts x where x.order_id=o.id)
   and not exists(select 1 from public.rider_cash_advances x where x.order_id=o.id)
   and not exists(select 1 from public.qg_rider_cash_return_refunds x where x.order_id=o.id)
  order by o.rider_search_started_at,o.id limit p_limit for update of o skip locked
 loop
  begin
   perform 1 from public.payments p where p.order_id=v.id for update;
   perform 1 from public.deliveries d where d.order_id=v.id for update;
   if not exists(select 1 from public.orders o where o.id=v.id
      and o.status='searching_rider' and o.rider_id is null and o.paid_at is null
      and o.rider_search_started_at is not null and isfinite(o.rider_search_started_at)
      and clock_timestamp()>=o.rider_search_started_at+interval '600 seconds')
    or not exists(select 1 from public.queuego_cash_order_locks l where l.order_id=v.id)
    or (select count(*) from public.payments p where p.order_id=v.id)<>1
    or not exists(select 1 from public.payments p where p.order_id=v.id
      and p.payment_method='cash' and p.status='pending' and p.paid_at is null
      and nullif(btrim(p.transaction_reference),'') is null and p.amount=v.total_amount)
    or (select count(*) from public.deliveries d where d.order_id=v.id)<>1
    or not exists(select 1 from public.deliveries d where d.order_id=v.id and d.status='pending' and d.rider_id is null)
    or exists(select 1 from public.merchant_cash_receipts x where x.order_id=v.id)
    or exists(select 1 from public.rider_cash_advances x where x.order_id=v.id)
    or exists(select 1 from public.qg_rider_cash_return_refunds x where x.order_id=v.id)
   then continue; end if;
   perform pg_catalog.set_config('queuego.timeout_cancel','600s-v1',true);
   update public.orders set status='cancelled',cancelled_at=now(),updated_at=now()
    where id=v.id and status='searching_rider' and rider_id is null;
   if not found then continue; end if;
   if (select count(*) from public.payments p where p.order_id=v.id and p.status='cancelled')<>1
    or (select count(*) from public.deliveries d where d.order_id=v.id and d.status='cancelled')<>1
   then raise exception 'Express cash cancellation incomplete'; end if;
   insert into public.qg_rider_offer_history(order_id,rider_id,offered_at,resolved_at,outcome,attempt)
    select f.order_id,f.rider_id,f.offered_at,now(),'expired',f.attempt
    from public.qg_rider_order_offers f where f.order_id=v.id on conflict do nothing;
   delete from public.qg_rider_order_offers where order_id=v.id;
   insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
    values(null,'no_rider_timeout','order',v.id,'Express cancelled after 600 seconds',
     jsonb_build_object('reason','NO_RIDER_TIMEOUT','seconds',600));
   if v.customer_id is not null then
    insert into public.notifications(user_id,title,message,type,reference_id)
     values(v.customer_id,'ยกเลิกงานส่งด่วน','ไม่มีไรเดอร์รับงานภายใน 600 วินาที','order',v.id);
   end if;
   v_count:=v_count+1;
  exception when others then
   raise warning 'Express timeout skipped, SQLSTATE %',SQLSTATE;
  end;
 end loop;
 return v_count;
end $body$;
revoke all on function qg_private.cancel_express_timeout_cash(integer) from public,anon,authenticated,service_role;

+CREATE OR REPLACE FUNCTION public.qg_dispatch_rider_offers()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  j record;
  rr uuid;
  a int;
  n int:=0;
begin
  if session_user='postgres' and auth.uid() is null then
    perform qg_private.cancel_rider_timeout_cash(30);
    perform qg_private.cancel_express_timeout_cash(30);
  end if;
  insert into public.qg_rider_offer_history(order_id,rider_id,offered_at,resolved_at,outcome,attempt)
  select f.order_id,f.rider_id,f.offered_at,now(),'expired',f.attempt
  from public.qg_rider_order_offers f
  join public.orders o on o.id=f.order_id
  where f.expires_at<=now()
    and o.status='searching_rider'
    and o.rider_id is null;

  delete from public.qg_rider_order_offers f
  using public.orders o
  where f.order_id=o.id
    and (f.expires_at<=now() or o.status<>'searching_rider' or o.rider_id is not null);

  for j in
    select o.*
    from public.orders o
    where (o.order_type='shopping' or (o.order_type='service' and ((o.fulfillment_vertical='ride' and public.queuego_feature_enabled('ride',now())) or (o.fulfillment_vertical='express' and public.queuego_feature_enabled('express',now())))))
      and (o.fulfillment_vertical<>'express' or (o.rider_search_started_at is not null and isfinite(o.rider_search_started_at) and o.created_at is not null and isfinite(o.created_at) and o.rider_search_started_at>=o.created_at and clock_timestamp()<o.rider_search_started_at+interval '600 seconds'))
      and o.status='searching_rider'
      and o.rider_id is null
      and (
        o.market_order_id is null
        or o.id=(
          select o2.id from public.orders o2
          where o2.market_order_id=o.market_order_id
            and o2.status<>'cancelled'
          order by o2.created_at,o2.id
          limit 1
        )
      )
      and (
        o.market_order_id is null
        or not exists(
          select 1 from public.orders o3
          where o3.market_order_id=o.market_order_id
            and o3.status not in('searching_rider','cancelled')
        )
      )
      and not exists(
        select 1 from public.qg_rider_order_offers f
        where f.order_id=o.id
      )
    order by o.created_at
    for update skip locked
  loop
    rr:=null;

    select r.id into rr
    from public.rider_profiles r
    join public.users u on u.id=r.user_id
    left join qg_private.rider_destination_preferences dp
      on dp.rider_id=r.id
     and dp.enabled=true
    where u.role='rider'
      and u.status='active'
      and r.status='active'
      and coalesce((r.metadata->>'online')::boolean,false)
      and coalesce((r.metadata->>'available')::boolean,false)
      and qg_private.rider_work_allows(r.id,j.id)
      and r.latitude is not null
      and r.longitude is not null
      and (j.fulfillment_vertical<>'ride' or qg_private.ride_owner_authorized(r.id))
      and (j.fulfillment_vertical<>'express' or (r.vehicle_type=j.express_vehicle_type and r.vehicle_status='active' and r.vehicle_verified_at is not null and r.vehicle_capacity_kg>=j.express_weight_kg and qg_private.rider_credit_order_authorized(r.id,j.id,j.express_platform_fee)))
      and not exists(
        select 1 from public.orders b
        where b.rider_id=r.id
          and b.status in('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
      )
      and not exists(
        select 1 from public.laundry_rider_jobs lj
        where lj.rider_id=r.id
          and lj.status in('assigned','accepted','arrived','collected')
      )
      and not exists(
        select 1 from public.qg_rider_order_offers h
        where h.rider_id=r.id
          and h.expires_at>now()
      )
      and not exists(
        select 1
        from public.qg_rider_offer_history h
        where h.order_id=j.id
          and h.rider_id=r.id
          and (
            (h.outcome='declined' and h.resolved_at>now()-interval '10 minutes')
            or
            (h.outcome='expired' and h.resolved_at>now()-interval '30 seconds')
            or
            (coalesce(h.outcome,'') not in ('declined','expired')
             and h.resolved_at>now()-interval '10 minutes')
          )
      )
      and (
        (j.market_order_id is null and j.fulfillment_vertical in ('food','ride','express'))
        or (
          j.market_order_id is not null
          and r.vehicle_type in('motorcycle','car','saleng')
          and r.vehicle_status='active'
          and r.vehicle_verified_at is not null
          and r.vehicle_capacity_kg >= (
            select coalesce(sum(public.market_order_weight(o4.id)),0)
            from public.orders o4
            where o4.market_order_id=j.market_order_id
              and o4.status<>'cancelled'
          )
        )
        or (
          j.market_order_id is null
          and j.fulfillment_vertical in('market','grocery')
          and r.vehicle_type in('motorcycle','car','saleng')
          and r.vehicle_status='active'
          and r.vehicle_verified_at is not null
          and r.vehicle_capacity_kg>=public.market_order_weight(j.id)
          and public.market_order_weight(j.id)>0
        )
      )
    order by
      floor(
        qg_private.approx_distance_km(
          r.latitude::double precision,r.longitude::double precision,
          j.pickup_latitude::double precision,j.pickup_longitude::double precision
        )
      ),
      case
        when dp.rider_id is not null
         and j.delivery_latitude is not null
         and j.delivery_longitude is not null
         and (
           qg_private.approx_distance_km(
             r.latitude::double precision,r.longitude::double precision,
             dp.latitude,dp.longitude
           )
           -
           qg_private.approx_distance_km(
             j.delivery_latitude::double precision,j.delivery_longitude::double precision,
             dp.latitude,dp.longitude
           )
         ) >= 1.0
        then 0 else 1
      end,
      case
        when dp.rider_id is not null
         and j.delivery_latitude is not null
         and j.delivery_longitude is not null
        then qg_private.approx_distance_km(
          j.delivery_latitude::double precision,j.delivery_longitude::double precision,
          dp.latitude,dp.longitude
        )
        else 1000000.0
      end,
      qg_private.approx_distance_km(
        r.latitude::double precision,r.longitude::double precision,
        j.pickup_latitude::double precision,j.pickup_longitude::double precision
      ),
      r.updated_at,
      r.id
    limit 1
    for update of r skip locked;

    if rr is not null then
      select coalesce(max(attempt),0)+1
      into a
      from public.qg_rider_offer_history
      where order_id=j.id;

      insert into public.qg_rider_order_offers(order_id,rider_id,offered_at,expires_at,attempt)
      values(j.id,rr,now(),now()+interval '30 seconds',a)
      on conflict(order_id) do nothing;

      if found then
        n:=n+1;

        insert into public.notifications(user_id,title,message,type,reference_id)
        select r.user_id,
               case when j.fulfillment_vertical='ride' then 'มีเที่ยวผู้โดยสารใหม่' when j.fulfillment_vertical='express' then 'มีงานส่งด่วนใหม่' else 'มีงานใหม่' end,
               case when j.fulfillment_vertical='ride' then 'มีคำขอรับส่งผู้โดยสารใกล้คุณ กรุณาตอบรับภายใน 30 วินาที' when j.fulfillment_vertical='express' then 'มีคำขอส่งพัสดุใกล้คุณ กรุณาตอบรับภายใน 30 วินาที' else 'มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที' end,
               'order',
               j.id
        from public.rider_profiles r
        where r.id=rr;
      end if;
    end if;
  end loop;

  return n;
end
$function$

;
commit;
