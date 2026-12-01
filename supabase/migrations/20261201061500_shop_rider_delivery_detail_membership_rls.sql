-- Ensure Rider delivery details inherit the parent order's RLS, including membership epochs.
-- This preserves central Rider visibility while hiding revoked-gap merchant deliveries.
begin;

do $preflight$
begin
  if not exists (
    select 1
    from pg_policies p
    where p.schemaname='public'
      and p.tablename='deliveries'
      and p.policyname='deliveries_rider_select'
      and p.cmd='SELECT'
      and p.roles @> array['authenticated']::name[]
  ) then
    raise exception 'expected authenticated deliveries_rider_select policy is missing';
  end if;

  if not exists (
    select 1
    from pg_class c
    join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public'
      and c.relname='orders'
      and c.relrowsecurity
  ) then
    raise exception 'parent orders RLS must be enabled before hardening Rider delivery details';
  end if;
end
$preflight$;

alter policy deliveries_rider_select
on public.deliveries
using (
  rider_id in (
    select rp.id
    from public.rider_profiles rp
    where rp.user_id=public.get_my_user_id()
  )
  and exists (
    select 1
    from public.orders o
    where o.id=deliveries.order_id
      and o.rider_id=deliveries.rider_id
  )
);

commit;
