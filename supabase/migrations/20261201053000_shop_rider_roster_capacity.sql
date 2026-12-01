-- Expose shop-scoped Rider queue capacity to the existing merchant roster RPC.
-- This is read-only metadata for the current shop; it never reveals central or other-shop order counts.
begin;

do $preflight$
begin
  if to_regclass('public.shop_rider_memberships') is null
     or to_regclass('public.shop_profiles') is null
     or to_regclass('public.rider_profiles') is null
     or to_regclass('public.users') is null
     or to_regclass('public.orders') is null then
    raise exception 'canonical shop Rider membership, identity, and order tables are required';
  end if;
  if to_regprocedure('public.qg_shop_rider_memberships()') is null
     or to_regprocedure('public.queuego_rule_numeric(text,numeric,timestamptz)') is null then
    raise exception 'canonical shop Rider roster and numeric rule RPCs are required';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='delivery_assignment_source'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='rider_id'
  ) then
    raise exception 'shop-managed order assignment columns are required';
  end if;
end
$preflight$;

create or replace function public.qg_shop_rider_memberships()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_shop_id uuid;
  v_active_limit integer;
begin
  select u.id,sp.id into v_user,v_shop_id
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_user is null then
    raise exception 'active shop login required';
  end if;

  v_active_limit:=greatest(
    1,
    coalesce(public.queuego_rule_numeric('merchant_rider.max_active_orders',500,now()),500)::integer
  );

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'membership_id',m.id,
        'rider_id',m.rider_id,
        'rider_name',u.name,
        'phone',u.phone,
        'status',m.status,
        'invited_at',m.created_at,
        'accepted_at',m.accepted_at,
        'revoked_at',m.revoked_at,
        'updated_at',m.updated_at,
        'active_order_count',coalesce(active.active_order_count,0),
        'max_active_orders',v_active_limit,
        'remaining_active_capacity',greatest(v_active_limit-coalesce(active.active_order_count,0),0)
      ) order by m.updated_at desc,m.id
    )
    from public.shop_rider_memberships m
    join public.rider_profiles rp on rp.id=m.rider_id
    join public.users u on u.id=rp.user_id
    left join lateral (
      select count(*)::integer as active_order_count
      from public.orders o
      where o.rider_id=m.rider_id
        and o.shop_id=m.shop_id
        and o.delivery_assignment_source='merchant'
        and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
    ) active on true
    where m.shop_id=v_shop_id
  ),'[]'::jsonb);
end
$function$;

revoke all on function public.qg_shop_rider_memberships() from public,anon;
grant execute on function public.qg_shop_rider_memberships() to authenticated;

comment on function public.qg_shop_rider_memberships() is
  'Returns the authenticated shop own Rider roster with counts of that shop active merchant assignments and configured capacity; does not expose other-shop or central queue counts.';

commit;
