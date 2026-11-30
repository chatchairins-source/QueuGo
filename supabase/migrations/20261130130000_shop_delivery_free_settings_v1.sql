-- Merchant Web/POS controls for store-funded free delivery eligibility.
-- This is additive and read/write only through authenticated owner-scoped RPCs.
-- It does not alter checkout prices, payments, POS prices, or settlement ledgers.

alter table public.shop_profiles
  add column if not exists shop_delivery_free_enabled boolean not null default false,
  add column if not exists shop_delivery_free_minimum_order numeric(12,2) not null default 0
    check (shop_delivery_free_minimum_order between 0 and 100000),
  add column if not exists shop_delivery_free_max_subsidy numeric(12,2) not null default 0
    check (shop_delivery_free_max_subsidy between 0 and 100000);

create or replace function public.queuego_shop_delivery_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path=public,pg_temp
as $$
declare
  v_user uuid:=public.get_my_user_id();
  v_shop public.shop_profiles%rowtype;
begin
  if auth.uid() is null or v_user is null or public.get_my_role()<>'shop' then
    raise exception 'shop login required';
  end if;

  select * into v_shop
  from public.shop_profiles s
  where s.user_id=v_user and s.status='active'
    and s.onboarding_status='approved' and s.archived_at is null
  order by s.created_at desc limit 1;

  if not found then raise exception 'approved active shop unavailable'; end if;

  return jsonb_build_object(
    'shop_id',v_shop.id,
    'delivery_enabled',coalesce(v_shop.delivery_enabled,false),
    'free_delivery_enabled',coalesce(v_shop.shop_delivery_free_enabled,false),
    'minimum_order',coalesce(v_shop.shop_delivery_free_minimum_order,0),
    'max_subsidy',coalesce(v_shop.shop_delivery_free_max_subsidy,0)
  );
end $$;

create or replace function public.queuego_shop_delivery_save_settings(
  p_enabled boolean,
  p_minimum_order numeric,
  p_max_subsidy numeric
) returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_user uuid:=public.get_my_user_id();
  v_shop public.shop_profiles%rowtype;
begin
  if auth.uid() is null or v_user is null or public.get_my_role()<>'shop' then
    raise exception 'shop login required';
  end if;
  if p_minimum_order is null or p_minimum_order<0 or p_minimum_order>100000 then
    raise exception 'invalid free-delivery minimum order';
  end if;
  if p_max_subsidy is null or p_max_subsidy<0 or p_max_subsidy>100000 then
    raise exception 'invalid maximum shop delivery subsidy';
  end if;
  if coalesce(p_enabled,false) and p_max_subsidy<=0 then
    raise exception 'set a positive maximum shop subsidy before enabling free delivery';
  end if;

  select * into v_shop
  from public.shop_profiles s
  where s.user_id=v_user and s.status='active'
    and s.onboarding_status='approved' and s.archived_at is null
  order by s.created_at desc limit 1
  for update;

  if not found then raise exception 'approved active shop unavailable'; end if;
  if coalesce(p_enabled,false) and not coalesce(v_shop.delivery_enabled,false) then
    raise exception 'enable QueueGo Delivery for this shop first';
  end if;

  update public.shop_profiles
  set shop_delivery_free_enabled=coalesce(p_enabled,false),
      shop_delivery_free_minimum_order=round(p_minimum_order,2),
      shop_delivery_free_max_subsidy=round(p_max_subsidy,2)
  where id=v_shop.id;

  return jsonb_build_object(
    'shop_id',v_shop.id,
    'delivery_enabled',coalesce(v_shop.delivery_enabled,false),
    'free_delivery_enabled',coalesce(p_enabled,false),
    'minimum_order',round(p_minimum_order,2),
    'max_subsidy',round(p_max_subsidy,2)
  );
end $$;

create or replace function public.queuego_shop_delivery_funding_guard()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_shop public.shop_profiles%rowtype;
  v_order public.orders%rowtype;
begin
  select * into v_shop from public.shop_profiles where id=new.shop_id;
  if not found then raise exception 'shop unavailable for delivery assignment'; end if;
  select * into v_order from public.orders where id=new.order_id;
  if not found then raise exception 'order unavailable for delivery assignment'; end if;
  if v_order.shop_id is distinct from new.shop_id then
    raise exception 'delivery assignment shop does not own order';
  end if;
  if v_shop.shop_delivery_free_enabled is not true then
    raise exception 'shop-funded free delivery is disabled';
  end if;
  if coalesce(v_order.delivery_fee,0)<>0 then
    raise exception 'customer delivery fee must already be zero';
  end if;
  if coalesce(v_order.subtotal,0)<coalesce(v_shop.shop_delivery_free_minimum_order,0) then
    raise exception 'order below shop-funded free delivery minimum';
  end if;
  if coalesce(v_order.rider_delivery_payout,0)<=0
     or coalesce(v_order.rider_delivery_payout,0)>coalesce(v_shop.shop_delivery_free_max_subsidy,0) then
    raise exception 'rider payout exceeds shop subsidy limit';
  end if;
  if new.gp_rate_snapshot<>0.1000
     or new.platform_fee_snapshot<>round(coalesce(v_order.subtotal,0)*0.10,2) then
    raise exception 'per-order GP 10 percent snapshot mismatch';
  end if;
  if new.customer_delivery_fee_snapshot<>0
     or new.shop_delivery_subsidy_snapshot<>round(coalesce(v_order.rider_delivery_payout,0),2) then
    raise exception 'shop-funded delivery snapshot mismatch';
  end if;
  return new;
end $$;

do $$
begin
  if not exists(
    select 1 from pg_trigger
    where tgrelid='public.shop_delivery_assignments'::regclass
      and tgname='shop_delivery_assignments_funding_guard'
      and not tgisinternal
  ) then
    create trigger shop_delivery_assignments_funding_guard
      before insert on public.shop_delivery_assignments
      for each row execute function public.queuego_shop_delivery_funding_guard();
  end if;
end $$;

revoke all on function public.queuego_shop_delivery_settings() from public,anon;
revoke all on function public.queuego_shop_delivery_save_settings(boolean,numeric,numeric) from public,anon;
grant execute on function public.queuego_shop_delivery_settings() to authenticated;
grant execute on function public.queuego_shop_delivery_save_settings(boolean,numeric,numeric) to authenticated;
revoke all on function public.queuego_shop_delivery_funding_guard() from public,anon,authenticated;
