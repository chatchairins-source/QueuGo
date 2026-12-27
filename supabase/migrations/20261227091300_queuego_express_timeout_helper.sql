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

+commit;
