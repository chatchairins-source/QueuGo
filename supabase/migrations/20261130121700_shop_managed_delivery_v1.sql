-- Merchant-managed delivery for existing Queue Rider accounts.
-- Additive only: no Production writes, no payment/settlement mutation, no POS price changes.

create table if not exists public.shop_rider_memberships (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shop_profiles(id) on delete restrict,
  rider_id uuid not null references public.rider_profiles(id) on delete restrict,
  invited_by uuid not null references public.users(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending','accepted','declined','revoked')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  revoked_at timestamptz
);

create unique index if not exists shop_rider_memberships_one_open_invite_idx
  on public.shop_rider_memberships(shop_id,rider_id)
  where status in ('pending','accepted');
create index if not exists shop_rider_memberships_rider_status_idx
  on public.shop_rider_memberships(rider_id,status,created_at desc);
create index if not exists shop_rider_memberships_shop_status_idx
  on public.shop_rider_memberships(shop_id,status,created_at desc);

create table if not exists public.shop_delivery_assignments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete restrict,
  shop_id uuid not null references public.shop_profiles(id) on delete restrict,
  rider_id uuid not null references public.rider_profiles(id) on delete restrict,
  batch_id uuid not null,
  gp_rate_snapshot numeric(5,4) not null default 0.1000 check (gp_rate_snapshot=0.1000),
  platform_fee_snapshot numeric(12,2) not null check (platform_fee_snapshot>=0),
  customer_delivery_fee_snapshot numeric(12,2) not null default 0 check (customer_delivery_fee_snapshot=0),
  shop_delivery_subsidy_snapshot numeric(12,2) not null check (shop_delivery_subsidy_snapshot>=0),
  assigned_at timestamptz not null default now()
);

create index if not exists shop_delivery_assignments_shop_time_idx
  on public.shop_delivery_assignments(shop_id,assigned_at desc);
create index if not exists shop_delivery_assignments_rider_time_idx
  on public.shop_delivery_assignments(rider_id,assigned_at desc);

alter table public.shop_rider_memberships enable row level security;
alter table public.shop_delivery_assignments enable row level security;
revoke all on public.shop_rider_memberships from public,anon,authenticated;
revoke all on public.shop_delivery_assignments from public,anon,authenticated;

create or replace function public.queuego_shop_delivery_state()
returns jsonb
language plpgsql
stable
security definer
set search_path=public,pg_temp
as $$
declare
  v_user uuid:=public.get_my_user_id();
  v_role text:=public.get_my_role();
  v_shop uuid;
  v_rider uuid;
  v_delivery_enabled boolean:=false;
begin
  if auth.uid() is null or v_user is null then raise exception 'authenticated account required'; end if;

  if v_role='shop' then
    select s.id,coalesce(s.delivery_enabled,false) into v_shop,v_delivery_enabled
    from public.shop_profiles s
    where s.user_id=v_user and s.status='active' and s.onboarding_status='approved' and s.archived_at is null
    order by s.created_at desc limit 1;

    if v_shop is null then
      return jsonb_build_object('role','shop','riders','[]'::jsonb,'orders','[]'::jsonb,'assigned_orders','[]'::jsonb,'batch_limit',20,'gp_rate',0.10);
    end if;

    return jsonb_build_object(
      'role','shop',
      'shop_id',v_shop,
      'delivery_enabled',v_delivery_enabled,
      'batch_limit',20,
      'gp_rate',0.10,
      'riders',coalesce((
        select jsonb_agg(jsonb_build_object(
          'membership_id',m.id,'rider_id',m.rider_id,'rider_name',coalesce(r.rider_name,u.name,'Queue Rider'),
          'phone',coalesce(nullif(r.phone,''),u.phone),'status',m.status,'created_at',m.created_at
        ) order by m.created_at desc)
        from public.shop_rider_memberships m
        join public.rider_profiles r on r.id=m.rider_id
        join public.users u on u.id=r.user_id
        where m.shop_id=v_shop and m.status in ('pending','accepted')
      ),'[]'::jsonb),
      'orders',coalesce((
        select jsonb_agg(jsonb_build_object(
          'order_id',o.id,'order_number',o.order_number,'status',o.status,'subtotal',o.subtotal,
          'delivery_fee',o.delivery_fee,'rider_delivery_payout',o.rider_delivery_payout,'created_at',o.created_at
        ) order by o.created_at)
        from public.orders o
        where v_delivery_enabled and o.shop_id=v_shop and o.order_type='shopping' and o.market_order_id is null
          and o.status='ready' and o.rider_id is null
          and coalesce(o.delivery_fee,0)=0 and coalesce(o.rider_delivery_payout,0)>0
      ),'[]'::jsonb),
      'assigned_orders',coalesce((
        select jsonb_agg(jsonb_build_object(
          'order_id',o.id,'order_number',o.order_number,'status',o.status,
          'rider_name',coalesce(r.rider_name,u.name,'Queue Rider'),
          'gp_amount',a.platform_fee_snapshot,
          'shop_delivery_subsidy',a.shop_delivery_subsidy_snapshot
        ) order by a.assigned_at desc)
        from public.shop_delivery_assignments a
        join public.orders o on o.id=a.order_id
        join public.rider_profiles r on r.id=a.rider_id
        join public.users u on u.id=r.user_id
        where a.shop_id=v_shop
          and o.status in ('rider_assigned','assigned','preparing','ready','picked_up','in_progress')
      ),'[]'::jsonb)
    );
  end if;

  if v_role='rider' then
    select r.id into v_rider
    from public.rider_profiles r
    join public.users u on u.id=r.user_id
    where r.user_id=v_user and r.status='active'
      and u.auth_user_id=auth.uid() and u.role='rider' and u.status='active'
    limit 1;

    if v_rider is null then
      return jsonb_build_object('role','rider','invites','[]'::jsonb,'shops','[]'::jsonb,'orders','[]'::jsonb);
    end if;

    return jsonb_build_object(
      'role','rider',
      'invites',coalesce((
        select jsonb_agg(jsonb_build_object(
          'invite_id',m.id,'shop_name',s.shop_name,'created_at',m.created_at
        ) order by m.created_at desc)
        from public.shop_rider_memberships m
        join public.shop_profiles s on s.id=m.shop_id
        where m.rider_id=v_rider and m.status='pending'
      ),'[]'::jsonb),
      'shops',coalesce((
        select jsonb_agg(jsonb_build_object('shop_name',s.shop_name) order by s.shop_name)
        from public.shop_rider_memberships m
        join public.shop_profiles s on s.id=m.shop_id
        where m.rider_id=v_rider and m.status='accepted'
      ),'[]'::jsonb),
      'orders',coalesce((
        select jsonb_agg(jsonb_build_object(
          'order_id',o.id,'order_number',o.order_number,'shop_name',s.shop_name,
          'status',o.status,'delivery_address',o.delivery_address,
          'rider_delivery_payout',a.shop_delivery_subsidy_snapshot,'assigned_at',a.assigned_at
        ) order by a.assigned_at,o.created_at)
        from public.shop_delivery_assignments a
        join public.orders o on o.id=a.order_id
        join public.shop_profiles s on s.id=a.shop_id
        where a.rider_id=v_rider and o.rider_id=v_rider
          and o.status in ('rider_assigned','assigned','preparing','ready','picked_up','in_progress')
      ),'[]'::jsonb)
    );
  end if;

  raise exception 'shop or rider role required';
end $$;

create or replace function public.queuego_shop_delivery_invite(p_phone text)
returns uuid
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_user uuid:=public.get_my_user_id();
  v_shop uuid;
  v_digits text:=regexp_replace(coalesce(p_phone,''),'\D','','g');
  v_phone text;
  v_rider uuid;
  v_membership uuid;
  v_matches integer;
begin
  v_phone:=case when length(v_digits)=11 and left(v_digits,2)='66' then '0'||substr(v_digits,3) else v_digits end;
  if auth.uid() is null or v_user is null or public.get_my_role()<>'shop' then
    raise exception 'shop login required';
  end if;
  if length(v_phone) not between 9 and 10 then raise exception 'invalid Queue Rider phone'; end if;

  select s.id into v_shop from public.shop_profiles s
  where s.user_id=v_user and s.status='active' and s.onboarding_status='approved'
    and s.delivery_enabled is true and s.archived_at is null
  order by s.created_at desc limit 1;
  if v_shop is null then raise exception 'active Delivery-enabled shop unavailable'; end if;

  select count(*) into v_matches
  from public.rider_profiles r
  join public.users u on u.id=r.user_id
  where u.role='rider' and u.status='active' and r.status='active'
    and case
      when length(regexp_replace(coalesce(nullif(r.phone,''),u.phone,''),'\D','','g'))=11
        and left(regexp_replace(coalesce(nullif(r.phone,''),u.phone,''),'\D','','g'),2)='66'
      then '0'||substr(regexp_replace(coalesce(nullif(r.phone,''),u.phone,''),'\D','','g'),3)
      else regexp_replace(coalesce(nullif(r.phone,''),u.phone,''),'\D','','g')
    end=v_phone;
  if v_matches=0 then raise exception 'approved Queue Rider account not found'; end if;
  if v_matches>1 then raise exception 'multiple active Queue Rider accounts match this phone'; end if;

  select r.id into v_rider
  from public.rider_profiles r
  join public.users u on u.id=r.user_id
  where u.role='rider' and u.status='active' and r.status='active'
    and case
      when length(regexp_replace(coalesce(nullif(r.phone,''),u.phone,''),'\D','','g'))=11
        and left(regexp_replace(coalesce(nullif(r.phone,''),u.phone,''),'\D','','g'),2)='66'
      then '0'||substr(regexp_replace(coalesce(nullif(r.phone,''),u.phone,''),'\D','','g'),3)
      else regexp_replace(coalesce(nullif(r.phone,''),u.phone,''),'\D','','g')
    end=v_phone
  for update of r;
  if v_rider is null then raise exception 'approved Queue Rider account not found'; end if;

  if exists(select 1 from public.shop_rider_memberships m
    where m.shop_id=v_shop and m.rider_id=v_rider and m.status in ('pending','accepted')) then
    raise exception 'Queue Rider already invited or linked to this shop';
  end if;

  insert into public.shop_rider_memberships(shop_id,rider_id,invited_by,status)
  values(v_shop,v_rider,v_user,'pending')
  returning id into v_membership;

  return v_membership;
end $$;

create or replace function public.queuego_shop_delivery_invite_action(p_invite_id uuid,p_accept boolean)
returns text
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_user uuid:=public.get_my_user_id();
  v_rider uuid;
  v_status text;
begin
  if auth.uid() is null or v_user is null or public.get_my_role()<>'rider' then
    raise exception 'active rider login required';
  end if;
  select r.id into v_rider from public.rider_profiles r
  join public.users u on u.id=r.user_id
  where r.user_id=v_user and r.status='active'
    and u.auth_user_id=auth.uid() and u.role='rider' and u.status='active'
  limit 1;
  if v_rider is null then raise exception 'active rider profile required'; end if;

  update public.shop_rider_memberships m
  set status=case when p_accept then 'accepted' else 'declined' end,
      responded_at=now()
  where m.id=p_invite_id and m.rider_id=v_rider and m.status='pending'
  returning m.status into v_status;
  if v_status is null then raise exception 'shop invitation unavailable'; end if;
  return v_status;
end $$;

create or replace function public.queuego_shop_delivery_revoke(p_membership_id uuid)
returns text
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_user uuid:=public.get_my_user_id();
  v_shop uuid;
begin
  if auth.uid() is null or v_user is null or public.get_my_role()<>'shop' then
    raise exception 'shop login required';
  end if;
  select s.id into v_shop from public.shop_profiles s
  where s.user_id=v_user and s.status='active' and s.onboarding_status='approved' and s.archived_at is null
  order by s.created_at desc limit 1;
  if v_shop is null then raise exception 'active shop unavailable'; end if;

  update public.shop_rider_memberships
  set status='revoked',revoked_at=now()
  where id=p_membership_id and shop_id=v_shop and status in ('pending','accepted');
  if not found then raise exception 'shop Rider membership unavailable'; end if;
  return 'revoked';
end $$;

create or replace function public.queuego_shop_delivery_assign(p_membership_id uuid,p_order_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_user uuid:=public.get_my_user_id();
  v_shop uuid;
  v_rider uuid;
  v_batch uuid:=gen_random_uuid();
  v_count integer;
  v_active_count integer;
  v_weight numeric:=0;
begin
  if auth.uid() is null or v_user is null or public.get_my_role()<>'shop' then
    raise exception 'shop login required';
  end if;
  if coalesce(cardinality(p_order_ids),0) not between 1 and 20 then
    raise exception 'batch must contain between 1 and 20 orders';
  end if;
  if cardinality(p_order_ids)<>(select count(distinct u.order_id) from unnest(p_order_ids) as u(order_id)) then
    raise exception 'duplicate order in batch';
  end if;

  select s.id into v_shop from public.shop_profiles s
  where s.user_id=v_user and s.status='active' and s.onboarding_status='approved'
    and s.delivery_enabled is true and s.archived_at is null
  order by s.created_at desc limit 1;
  if v_shop is null then raise exception 'active Delivery-enabled shop unavailable'; end if;

  select m.rider_id into v_rider
  from public.shop_rider_memberships m
  join public.rider_profiles r on r.id=m.rider_id
  join public.users u on u.id=r.user_id
  where m.id=p_membership_id and m.shop_id=v_shop and m.status='accepted'
    and r.status='active' and u.role='rider' and u.status='active'
    and coalesce((r.metadata->>'online')::boolean,false)
    and coalesce((r.metadata->>'available')::boolean,false)
  for update of m,r;
  if v_rider is null then raise exception 'accepted online Queue Rider unavailable'; end if;

  if exists(
    select 1 from public.orders o
    where o.rider_id=v_rider
      and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
      and not exists(select 1 from public.shop_delivery_assignments a where a.order_id=o.id and a.shop_id=v_shop)
  ) then
    raise exception 'Rider has an active central or other-shop order';
  end if;
  if exists(
    select 1 from public.shop_delivery_assignments a
    join public.orders o on o.id=a.order_id
    where a.rider_id=v_rider and a.shop_id<>v_shop
      and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
  ) then
    raise exception 'Rider is already assigned to another shop';
  end if;

  select count(*) into v_active_count
  from public.shop_delivery_assignments a
  join public.orders o on o.id=a.order_id
  where a.rider_id=v_rider and a.shop_id=v_shop
    and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress');
  if v_active_count+cardinality(p_order_ids)>20 then
    raise exception 'Rider shop batch capacity is 20 active orders';
  end if;

  perform 1 from public.orders o where o.id=any(p_order_ids) order by o.id for update;
  select count(*) into v_count
  from public.orders o
  where o.id=any(p_order_ids) and o.shop_id=v_shop
    and o.order_type='shopping' and o.market_order_id is null
    and o.status='ready' and o.rider_id is null
    and coalesce(o.delivery_fee,0)=0
    and coalesce(o.rider_delivery_payout,0)>0;
  if v_count<>cardinality(p_order_ids) then
    raise exception 'all orders must belong to this shop, be ready, unassigned and store-funded free delivery';
  end if;

  select coalesce(sum(public.market_order_weight(o.id)),0) into v_weight
  from public.orders o
  where (o.id=any(p_order_ids) or exists(
    select 1 from public.shop_delivery_assignments a
    join public.orders active_o on active_o.id=a.order_id
    where a.rider_id=v_rider and a.shop_id=v_shop and active_o.id=o.id
      and active_o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
  )) and coalesce(o.fulfillment_vertical,'food')<>'food';
  if v_weight>0 and not exists(
    select 1 from public.rider_profiles r
    where r.id=v_rider and r.vehicle_type in ('motorcycle','car','saleng')
      and r.vehicle_status='active' and r.vehicle_verified_at is not null
      and r.vehicle_capacity_kg>=v_weight
  ) then
    raise exception 'verified vehicle capacity insufficient for shop delivery batch';
  end if;

  perform set_config('queuego.v22_transition','rpc',true);
  insert into public.shop_delivery_assignments(
    order_id,shop_id,rider_id,batch_id,gp_rate_snapshot,platform_fee_snapshot,
    customer_delivery_fee_snapshot,shop_delivery_subsidy_snapshot
  )
  select o.id,v_shop,v_rider,v_batch,0.1000,round(coalesce(o.subtotal,0)*0.10,2),0,
         round(coalesce(o.rider_delivery_payout,0),2)
  from public.orders o where o.id=any(p_order_ids);

  -- Preserve the merchant's READY state so the existing Rider pickup-proof flow remains valid.
  -- The central dispatcher ignores these rows because rider_id is now non-null.
  update public.orders
  set rider_id=v_rider,
      rider_assigned_at=coalesce(rider_assigned_at,now()),updated_at=now()
  where id=any(p_order_ids);

  update public.deliveries d
  set rider_id=v_rider,status='assigned',updated_at=now()
  where d.order_id=any(p_order_ids) and d.rider_id is null and d.status='pending';

  return jsonb_build_object('batch_id',v_batch,'assigned_count',cardinality(p_order_ids),'gp_rate',0.10,'settled',false);
end $$;

revoke all on function public.queuego_shop_delivery_state() from public,anon;
revoke all on function public.queuego_shop_delivery_invite(text) from public,anon;
revoke all on function public.queuego_shop_delivery_invite_action(uuid,boolean) from public,anon;
revoke all on function public.queuego_shop_delivery_revoke(uuid) from public,anon;
revoke all on function public.queuego_shop_delivery_assign(uuid,uuid[]) from public,anon;
grant execute on function public.queuego_shop_delivery_state() to authenticated;
grant execute on function public.queuego_shop_delivery_invite(text) to authenticated;
grant execute on function public.queuego_shop_delivery_invite_action(uuid,boolean) to authenticated;
grant execute on function public.queuego_shop_delivery_revoke(uuid) to authenticated;
grant execute on function public.queuego_shop_delivery_assign(uuid,uuid[]) to authenticated;
