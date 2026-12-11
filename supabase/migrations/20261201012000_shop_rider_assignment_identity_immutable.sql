-- Prevent reassignment of an existing merchant order across shop/customer boundaries.
-- This is additive after the membership-epoch migration and never changes central assignments.
begin;

do $preflight$
begin
  if to_regprocedure('qg_private.capture_shop_rider_membership_epoch()') is null
     or not exists (
       select 1 from pg_trigger
       where tgrelid='public.orders'::regclass
         and tgname='orders_shop_rider_membership_epoch_update_guard'
         and not tgisinternal
     ) then
    raise exception 'canonical merchant membership-epoch update guard is required';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='shop_id'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='customer_id'
  ) then
    raise exception 'order shop/customer identity columns are required';
  end if;
end
$preflight$;

create or replace function qg_private.capture_shop_rider_membership_epoch()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_accepted_at timestamptz;
  v_membership_status text;
begin
  if tg_op='UPDATE' and old.delivery_assignment_source='merchant' then
    -- Once assigned by a shop, shop/customer/Rider identity, source,
    -- assignment timestamp and membership epoch are immutable. In particular, do not let a privileged
    -- stale-row repair retimestamp an assignment into the pre-revocation window
    -- or stamp it with a later accepted epoch after re-invitation.
    if new.shop_id is distinct from old.shop_id
       or new.customer_id is distinct from old.customer_id
       or new.rider_id is distinct from old.rider_id
       or new.delivery_assignment_source is distinct from old.delivery_assignment_source
       or new.rider_assigned_at is distinct from old.rider_assigned_at
       or new.merchant_rider_membership_accepted_at is distinct from old.merchant_rider_membership_accepted_at then
      raise exception 'merchant assignment fields are immutable after assignment';
    end if;
    return new;
  end if;

  if new.delivery_assignment_source is distinct from 'merchant' then
    if new.merchant_rider_membership_accepted_at is not null then
      raise exception 'merchant Rider membership epoch is valid only for merchant assignments';
    end if;
    return new;
  end if;

  if new.rider_id is null then
    raise exception 'merchant assignment requires an assigned Rider';
  end if;

  if current_setting('queuego.shop_managed_delivery',true) is distinct from 'rpc' then
    raise exception 'merchant Rider membership epoch requires the canonical assignment RPC';
  end if;

  -- Require the current accepted state at the row boundary as well as
  -- in the assignment RPC. The RPC locks the membership row; this trigger
  -- is a second server-side guard against stale writers during a revoked gap.
  select m.accepted_at,m.status into v_accepted_at,v_membership_status
  from public.shop_rider_memberships m
  where m.shop_id=new.shop_id
    and m.rider_id=new.rider_id;

  if v_accepted_at is null or v_membership_status is distinct from 'accepted' then
    raise exception 'shop Rider membership acceptance epoch is required';
  end if;

  new.merchant_rider_membership_accepted_at:=v_accepted_at;
  return new;
end
$function$;

revoke all on function qg_private.capture_shop_rider_membership_epoch() from public,anon,authenticated;

drop trigger if exists orders_shop_rider_membership_epoch_update_guard on public.orders;
create trigger orders_shop_rider_membership_epoch_update_guard
before update of shop_id,customer_id,rider_id,delivery_assignment_source,rider_assigned_at,merchant_rider_membership_accepted_at
on public.orders
for each row execute function qg_private.capture_shop_rider_membership_epoch();

commit;
