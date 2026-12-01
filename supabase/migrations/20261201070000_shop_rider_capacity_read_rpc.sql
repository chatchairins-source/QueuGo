begin;

-- Read-only, owner-scoped capacity preview for the existing shop-managed Rider queue.
-- The assignment RPC remains authoritative and rechecks capacity under its Rider lock.
create or replace function public.qg_shop_rider_capacity(p_rider_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_shop_id uuid;
  v_rider_user_id uuid;
  v_active_order_count integer:=0;
  v_has_active_other_work boolean:=false;
  v_max_active_orders integer;
  v_max_batch_orders integer;
  v_remaining_capacity integer;
begin
  if p_rider_id is null then
    raise exception 'Rider id required';
  end if;

  select sp.id into v_shop_id
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_shop_id is null then
    raise exception 'active shop login required';
  end if;

  select rp.user_id into v_rider_user_id
  from public.rider_profiles rp
  join public.users u on u.id=rp.user_id
  where rp.id=p_rider_id
    and rp.status='active'
    and u.role='rider' and u.status='active';

  if v_rider_user_id is null then
    raise exception 'active Rider required';
  end if;

  if not exists (
    select 1
    from public.shop_rider_memberships m
    where m.shop_id=v_shop_id
      and m.rider_id=p_rider_id
      and m.status='accepted'
  ) then
    raise exception 'accepted shop Rider membership required';
  end if;

  v_max_active_orders:=greatest(
    1,
    coalesce(public.queuego_rule_numeric('merchant_rider.max_active_orders',500,now()),500)::integer
  );
  v_max_batch_orders:=greatest(
    1,
    least(500,coalesce(public.queuego_rule_numeric('merchant_rider.max_batch_orders',500,now()),500)::integer)
  );

  -- Expose only this shop's active merchant assignments as a count.
  -- Work from Central Dispatch or another shop is represented only as a boolean,
  -- avoiding disclosure of another shop's order count or order details.
  select
    count(*) filter (
      where o.shop_id=v_shop_id
        and o.delivery_assignment_source='merchant'
    )::integer,
    coalesce(bool_or(
      o.shop_id is distinct from v_shop_id
      or o.delivery_assignment_source is distinct from 'merchant'
    ),false)
  into v_active_order_count,v_has_active_other_work
  from public.orders o
  where o.rider_id=p_rider_id
    and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress');

  v_remaining_capacity:=case
    when v_has_active_other_work then 0
    else greatest(0,v_max_active_orders-v_active_order_count)
  end;

  return jsonb_build_object(
    'shop_id',v_shop_id,
    'rider_id',p_rider_id,
    'active_order_count',v_active_order_count,
    'max_active_orders',v_max_active_orders,
    'remaining_capacity',v_remaining_capacity,
    'has_active_other_work',v_has_active_other_work,
    'max_batch_orders',v_max_batch_orders,
    'can_accept_more',not v_has_active_other_work and v_active_order_count<v_max_active_orders
  );
end
$function$;

revoke all on function public.qg_shop_rider_capacity(uuid) from public,anon,authenticated;
grant execute on function public.qg_shop_rider_capacity(uuid) to authenticated;

commit;
