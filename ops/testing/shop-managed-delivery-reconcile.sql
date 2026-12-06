-- TESTING ONLY. Apply only to Supabase project ddauuodnxnclabevwmgu (QueueGo-Testing).
-- Do not move this file into supabase/migrations or execute against Production.
-- The exact cash-guard function snapshots must be installed first from:
--   tests/fixtures/cash-order-guard-prod-snapshot-20261121.sql
--   tests/fixtures/cash-dependent-guards-prod-snapshot-20261121.sql
-- This script preserves all existing Testing rows and does not create orders/payments.

begin;

do $preflight$
begin
  if to_regclass('public.shop_rider_memberships') is null then
    raise exception 'legacy Testing shop_rider_memberships table is missing';
  end if;
  if to_regprocedure('public.queuego_guard_cash_order()') is null
     or to_regprocedure('public.queuego_guard_cash_payment()') is null
     or to_regprocedure('public.queuego_guard_cash_delivery()') is null then
    raise exception 'restore the three reviewed cash-guard snapshots before reconciliation';
  end if;
  if md5(pg_get_functiondef('public.queuego_guard_cash_order()'::regprocedure))
       <> 'faec72ee314f12ef37a2c72005c44bc0'
     or md5(pg_get_functiondef('public.queuego_guard_cash_payment()'::regprocedure))
       <> 'cd73f6eec0a50bb8fd02fa2684ed685d'
     or md5(pg_get_functiondef('public.queuego_guard_cash_delivery()'::regprocedure))
       <> '034a0abb8a4743ae46325d1923022126' then
    raise exception 'Testing cash-guard snapshot does not match the reviewed source hashes';
  end if;
  if exists (
    select 1 from public.shop_rider_memberships
    group by shop_id,rider_id having count(*)>1
  ) then
    raise exception 'duplicate Testing shop/Rider memberships require manual review';
  end if;
  if exists (
    select 1 from public.shop_rider_memberships
    where status not in ('pending','accepted','declined','rejected','revoked')
  ) then
    raise exception 'unknown Testing membership status requires manual review';
  end if;
end
$preflight$;

-- Reconcile the legacy Testing row shape in place; do not delete/recreate rows.
alter table public.shop_rider_memberships
  add column if not exists accepted_at timestamptz,
  add column if not exists last_revoked_at timestamptz,
  add column if not exists updated_at timestamptz;

alter table public.shop_rider_memberships
  drop constraint if exists shop_rider_memberships_status_check;

update public.shop_rider_memberships
set accepted_at = case
      when status in ('accepted','revoked') then coalesce(accepted_at,responded_at)
      else accepted_at
    end,
    last_revoked_at = coalesce(last_revoked_at,revoked_at),
    updated_at = coalesce(updated_at,revoked_at,responded_at,created_at,now()),
    status = case when status='declined' then 'rejected' else status end;

alter table public.shop_rider_memberships
  alter column updated_at set default now(),
  alter column updated_at set not null,
  alter column invited_by drop not null;

alter table public.shop_rider_memberships
  drop constraint if exists shop_rider_memberships_invited_by_fkey,
  drop constraint if exists shop_rider_memberships_shop_id_fkey,
  drop constraint if exists shop_rider_memberships_rider_id_fkey;

alter table public.shop_rider_memberships
  add constraint shop_rider_memberships_invited_by_fkey
    foreign key (invited_by) references public.users(id) on delete set null,
  add constraint shop_rider_memberships_shop_id_fkey
    foreign key (shop_id) references public.shop_profiles(id) on delete cascade,
  add constraint shop_rider_memberships_rider_id_fkey
    foreign key (rider_id) references public.rider_profiles(id) on delete restrict,
  add constraint shop_rider_memberships_status_check
    check (status in ('pending','accepted','rejected','revoked')),
  add constraint shop_rider_memberships_accepted_at_check
    check (accepted_at is null or status in ('accepted','revoked')),
  add constraint shop_rider_memberships_revoked_at_check
    check (revoked_at is null or status='revoked');

do $unique$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.shop_rider_memberships'::regclass
      and conname='shop_rider_memberships_shop_id_rider_id_key'
  ) then
    alter table public.shop_rider_memberships
      add constraint shop_rider_memberships_shop_id_rider_id_key unique(shop_id,rider_id);
  end if;
end
$unique$;

create index if not exists shop_rider_memberships_rider_status_idx
  on public.shop_rider_memberships(rider_id,status,updated_at desc);
create index if not exists shop_rider_memberships_shop_status_idx
  on public.shop_rider_memberships(shop_id,status,updated_at desc);

alter table public.shop_rider_memberships enable row level security;
revoke all on public.shop_rider_memberships from public,anon,authenticated;

-- Match the three enabled Production cash-guard trigger definitions.
do $triggers$
declare
  v_oid oid;
begin
  select t.oid into v_oid
  from pg_trigger t
  join pg_class c on c.oid=t.tgrelid
  where c.oid='public.orders'::regclass
    and t.tgname='zz_queuego_cash_order_guard'
    and not t.tgisinternal;
  if v_oid is null then
    execute 'create trigger zz_queuego_cash_order_guard before update on public.orders for each row execute function public.queuego_guard_cash_order()';
  elsif not exists (
    select 1 from pg_trigger t
    join pg_class c on c.oid=t.tgrelid
    join pg_proc p on p.oid=t.tgfoid
    where c.oid='public.orders'::regclass
      and t.tgname='zz_queuego_cash_order_guard'
      and p.proname='queuego_guard_cash_order'
      and t.tgenabled='O'
  ) then
    raise exception 'existing orders cash guard trigger differs from reviewed definition';
  end if;

  v_oid:=null;
  select t.oid into v_oid
  from pg_trigger t
  join pg_class c on c.oid=t.tgrelid
  where c.oid='public.payments'::regclass
    and t.tgname='zz_queuego_cash_payment_guard'
    and not t.tgisinternal;
  if v_oid is null then
    execute 'create trigger zz_queuego_cash_payment_guard before insert or delete or update on public.payments for each row execute function public.queuego_guard_cash_payment()';
  elsif not exists (
    select 1 from pg_trigger t
    join pg_class c on c.oid=t.tgrelid
    join pg_proc p on p.oid=t.tgfoid
    where c.oid='public.payments'::regclass
      and t.tgname='zz_queuego_cash_payment_guard'
      and p.proname='queuego_guard_cash_payment'
      and t.tgenabled='O'
  ) then
    raise exception 'existing payments cash guard trigger differs from reviewed definition';
  end if;

  v_oid:=null;
  select t.oid into v_oid
  from pg_trigger t
  join pg_class c on c.oid=t.tgrelid
  where c.oid='public.deliveries'::regclass
    and t.tgname='zz_queuego_cash_delivery_guard'
    and not t.tgisinternal;
  if v_oid is null then
    execute 'create trigger zz_queuego_cash_delivery_guard before insert or delete or update on public.deliveries for each row execute function public.queuego_guard_cash_delivery()';
  elsif not exists (
    select 1 from pg_trigger t
    join pg_class c on c.oid=t.tgrelid
    join pg_proc p on p.oid=t.tgfoid
    where c.oid='public.deliveries'::regclass
      and t.tgname='zz_queuego_cash_delivery_guard'
      and p.proname='queuego_guard_cash_delivery'
      and t.tgenabled='O'
  ) then
    raise exception 'existing deliveries cash guard trigger differs from reviewed definition';
  end if;
end
$triggers$;

commit;
