-- Read-only Rider-owned shop roster for the existing Queue Rider app.
-- Do not grant Rider access to shop_profiles columns; expose only the shop name
-- and the Rider's own membership state through this authenticated SECURITY DEFINER RPC.
begin;

create or replace function public.qg_rider_shop_memberships()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_rider_id uuid;
begin
  select rp.id into v_rider_id
  from public.users u
  join public.rider_profiles rp on rp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='rider' and u.status='active'
    and rp.status='active'
  order by rp.updated_at desc nulls last,rp.id
  limit 1;

  if v_rider_id is null then
    raise exception 'active Rider required';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'membership_id',m.id,
        'shop_id',m.shop_id,
        'shop_name',sp.shop_name,
        'status',m.status,
        'accepted_at',m.accepted_at,
        'last_revoked_at',m.last_revoked_at,
        'updated_at',m.updated_at
      ) order by m.updated_at desc,m.shop_id,m.id
    )
    from public.shop_rider_memberships m
    join public.shop_profiles sp on sp.id=m.shop_id
    where m.rider_id=v_rider_id
  ),'[]'::jsonb);
end
$function$;

revoke all on function public.qg_rider_shop_memberships() from public,anon;
grant execute on function public.qg_rider_shop_memberships() to authenticated;

commit;
