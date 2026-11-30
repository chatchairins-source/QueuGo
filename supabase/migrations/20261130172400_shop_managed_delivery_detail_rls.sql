-- Keep Rider delivery-detail visibility under the same order-level membership boundary.
-- Central assignments and merchant assignments made before revocation remain visible;
-- a hidden post-revocation merchant order must not leak its delivery address/details.
begin;

do $preflight$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname='public'
      and tablename='deliveries'
      and policyname='deliveries_rider_select'
      and cmd='SELECT'
  ) then
    raise exception 'deliveries_rider_select prerequisite policy is missing';
  end if;
end
$preflight$;

alter policy deliveries_rider_select on public.deliveries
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
