-- Remove stale platform-dispatch offers atomically when an order becomes shop-managed.
-- The central dispatcher and claim RPC remain unchanged for all central orders.
begin;

do $preflight$
begin
  if to_regclass('public.orders') is null
     or to_regclass('public.qg_rider_order_offers') is null then
    raise exception 'QueueGo orders and central Rider offer tables are required';
  end if;
  if not exists (
    select 1
    from information_schema.columns
    where table_schema='public'
      and table_name='orders'
      and column_name='delivery_assignment_source'
  ) or not exists (
    select 1
    from pg_trigger
    where tgrelid='public.orders'::regclass
      and tgname='orders_shop_managed_delivery_snapshot_guard'
      and not tgisinternal
      and tgenabled in ('O','A')
  ) then
    raise exception 'canonical shop-managed assignment guard is required';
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
    -- qg_dispatch_rider_offers() also removes non-searching orders on its next
    -- poll. Do it here in the assignment transaction so a live central offer
    -- cannot remain visible between the shop assignment and the next poll.
    delete from public.qg_rider_order_offers
    where order_id=new.id;
  end if;
  return new;
end
$function$;

revoke all on function qg_private.clear_central_rider_offers_after_merchant_assignment()
  from public,anon,authenticated;

drop trigger if exists orders_clear_central_offers_after_merchant_assignment
  on public.orders;
create trigger orders_clear_central_offers_after_merchant_assignment
after update of delivery_assignment_source,rider_id,status
on public.orders
for each row
execute function qg_private.clear_central_rider_offers_after_merchant_assignment();

comment on function qg_private.clear_central_rider_offers_after_merchant_assignment() is
  'Atomically removes outstanding central Rider offers only when an eligible order transitions into a shop-managed assignment; leaves unrelated central offers untouched.';

commit;
