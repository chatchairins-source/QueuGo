-- Retire stale central-offer notifications when a shop atomically takes ownership.
-- Clean both the live offer and its previously expired/declined offer recipients, but
-- preserve unrelated order notifications and every unrelated central offer.
begin;

do $preflight$
begin
  if to_regclass('public.orders') is null
     or to_regclass('public.qg_rider_order_offers') is null
     or to_regclass('public.qg_rider_offer_history') is null
     or to_regclass('public.notifications') is null
     or to_regclass('public.rider_profiles') is null then
    raise exception 'canonical central Rider offer, history, notification and profile tables are required';
  end if;

  if to_regprocedure('qg_private.clear_central_rider_offers_after_merchant_assignment()') is null
     or md5(pg_get_functiondef('qg_private.clear_central_rider_offers_after_merchant_assignment()'::regprocedure))
       <> '3de7063f8ad8a450bbe7574fdc2469f6'
     or to_regprocedure('public.qg_dispatch_rider_offers()') is null
     or md5(pg_get_functiondef('public.qg_dispatch_rider_offers()'::regprocedure))
       <> 'b3ed195686c7d8e75920bab21441b986' then
    raise exception 'central offer cleanup or notification source drifted; review the live dispatcher before replacing it';
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgrelid='public.orders'::regclass
      and tgname='orders_clear_central_offers_after_merchant_assignment'
      and tgfoid='qg_private.clear_central_rider_offers_after_merchant_assignment()'::regprocedure
      and not tgisinternal
      and tgenabled in ('O','A')
      and (tgtype & 1)=1
      and (tgtype & 16)=16
      and (tgtype & 2)=0
  ) then
    raise exception 'existing enabled AFTER UPDATE row trigger must invoke the canonical central-offer cleanup function';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='notifications'
      and column_name='user_id'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='notifications'
      and column_name='reference_id'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='notifications'
      and column_name='title'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='notifications'
      and column_name='message'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='notifications'
      and column_name='type'
  ) then
    raise exception 'canonical notification identity columns are required';
  end if;
end
$preflight$;

create or replace function qg_private.clear_central_rider_offers_after_merchant_assignment()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if old.delivery_assignment_source is distinct from 'merchant'
     and new.delivery_assignment_source='merchant'
     and old.status='searching_rider'
     and new.status='rider_assigned'
     and old.rider_id is null
     and new.rider_id is not null then
    -- qg_dispatch_rider_offers() sends this exact notification for each offer.
    -- Remove it for both the current offer and any earlier expired/declined
    -- offers on this order before the shop assignment RPC inserts its own notice.
    with central_offer_riders as materialized (
      select f.rider_id
      from public.qg_rider_order_offers f
      where f.order_id=new.id
      union
      select h.rider_id
      from public.qg_rider_offer_history h
      where h.order_id=new.id
    )
    delete from public.notifications n
    using central_offer_riders c
    join public.rider_profiles rp on rp.id=c.rider_id
    where n.user_id=rp.user_id
      and n.reference_id=new.id
      and n.type='order'
      and n.title='มีงานใหม่'
      and n.message='มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที';

    delete from public.qg_rider_order_offers
    where order_id=new.id;
  end if;
  return new;
end
$function$;

revoke all on function qg_private.clear_central_rider_offers_after_merchant_assignment()
  from public,anon,authenticated;

comment on function qg_private.clear_central_rider_offers_after_merchant_assignment() is
  'Atomically removes the assigned order live central Rider offers and their exact live/historical central-offer notifications; preserves unrelated order notifications and central offers.';

commit;
