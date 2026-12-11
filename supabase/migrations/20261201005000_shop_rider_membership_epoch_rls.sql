-- Preserve the assignment membership epoch across revoke/re-invite cycles.
-- A timestamp boundary alone is insufficient: a stale/privileged write with a
-- future rider_assigned_at could otherwise become visible after re-acceptance.
begin;

do $preflight$
begin
  if to_regclass('public.shop_rider_memberships') is null then
    raise exception 'canonical shop Rider membership table is required';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='orders'
      and policyname='orders_rider_select' and cmd='SELECT'
  ) then
    raise exception 'existing Rider order SELECT policy is required';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders'
      and column_name='rider_assigned_at'
  ) then
    raise exception 'existing Rider assignment timestamp is required';
  end if;
end
$preflight$;

alter table public.orders
  add column if not exists merchant_rider_membership_accepted_at timestamptz;

-- Backfill only unrevoked accepted memberships. Ambiguous rows from a prior
-- revoke cycle remain governed by the immutable pre-revocation timestamp.
update public.orders o
set merchant_rider_membership_accepted_at=m.accepted_at
from public.shop_rider_memberships m
where o.shop_id=m.shop_id
  and o.rider_id=m.rider_id
  and o.delivery_assignment_source='merchant'
  and o.merchant_rider_membership_accepted_at is null
  and m.status='accepted'
  and m.last_revoked_at is null
  and m.accepted_at is not null;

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
    -- Once assigned by a shop, the Rider, source, assignment timestamp and
    -- membership epoch are immutable. In particular, do not let a privileged
    -- stale-row repair retimestamp an assignment into the pre-revocation window
    -- or stamp it with a later accepted epoch after re-invitation.
    if new.rider_id is distinct from old.rider_id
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

drop trigger if exists orders_shop_rider_membership_epoch_insert_guard on public.orders;
create trigger orders_shop_rider_membership_epoch_insert_guard
before insert on public.orders
for each row execute function qg_private.capture_shop_rider_membership_epoch();

drop trigger if exists orders_shop_rider_membership_epoch_update_guard on public.orders;
create trigger orders_shop_rider_membership_epoch_update_guard
before update of rider_id,delivery_assignment_source,rider_assigned_at,merchant_rider_membership_accepted_at
on public.orders
for each row execute function qg_private.capture_shop_rider_membership_epoch();

alter policy orders_rider_select on public.orders
using (
  rider_id in (
    select rp.id from public.rider_profiles rp
    where rp.user_id=public.get_my_user_id()
  )
  and (
    delivery_assignment_source is distinct from 'merchant'
    or exists (
      select 1
      from public.shop_rider_memberships m
      where m.shop_id=orders.shop_id
        and m.rider_id=orders.rider_id
        and (
          (
            m.status='accepted'
            and orders.merchant_rider_membership_accepted_at is not null
            and orders.merchant_rider_membership_accepted_at=m.accepted_at
          )
          or (
            m.last_revoked_at is not null
            and orders.rider_assigned_at is not null
            and orders.rider_assigned_at<=m.last_revoked_at
          )
        )
    )
  )
);

commit;
