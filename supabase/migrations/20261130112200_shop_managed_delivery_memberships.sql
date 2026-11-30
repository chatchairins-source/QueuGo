-- QueueGo shop-managed delivery, additive backend extension.
-- Reuses public.users/public.rider_profiles and the existing Queue Rider account/app.
-- One membership row carries invitation + accepted/rejected/revoked state.
-- No new rider recruitment flow, dispatch app, payment ledger or settlement path.

begin;

do $preflight$
begin
  if to_regclass('public.users') is null
     or to_regclass('public.shop_profiles') is null
     or to_regclass('public.rider_profiles') is null
     or to_regclass('public.orders') is null
     or to_regclass('public.order_items') is null
     or to_regclass('public.deliveries') is null
     or to_regclass('public.payments') is null
     or to_regclass('public.notifications') is null
     or to_regclass('public.audit_logs') is null
     or to_regclass('public.qg_merchant_action_receipts') is null then
    raise exception 'shop-managed delivery prerequisites are missing';
  end if;
  if to_regprocedure('public.get_my_user_id()') is null
     or to_regprocedure('public.get_my_role()') is null
     or to_regprocedure('public.is_active_admin()') is null then
    raise exception 'QueueGo identity/admin helpers are missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='rider_delivery_payout'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='gp_rate'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders' and column_name='gp_amount'
  ) then
    raise exception 'existing per-order Rider payout / GP snapshots are required';
  end if;
end
$preflight$;

alter table public.orders
  add column if not exists delivery_assignment_source text not null default 'central',
  add column if not exists merchant_delivery_funded boolean not null default false,
  add column if not exists merchant_delivery_subsidy_amount numeric not null default 0;

do $constraints$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.orders'::regclass
      and conname='orders_delivery_assignment_source_check'
  ) then
    alter table public.orders
      add constraint orders_delivery_assignment_source_check
      check (delivery_assignment_source in ('central','merchant'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.orders'::regclass
      and conname='orders_merchant_delivery_subsidy_nonnegative'
  ) then
    alter table public.orders
      add constraint orders_merchant_delivery_subsidy_nonnegative
      check (merchant_delivery_subsidy_amount >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.orders'::regclass
      and conname='orders_merchant_delivery_funding_consistent'
  ) then
    alter table public.orders
      add constraint orders_merchant_delivery_funding_consistent
      check (merchant_delivery_funded or merchant_delivery_subsidy_amount = 0);
  end if;
end
$constraints$;

create table if not exists public.shop_rider_memberships (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shop_profiles(id) on delete cascade,
  rider_id uuid not null references public.rider_profiles(id) on delete restrict,
  status text not null default 'pending'
    check (status in ('pending','accepted','rejected','revoked')),
  invited_by uuid references public.users(id) on delete set null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(shop_id,rider_id),
  check (accepted_at is null or status in ('accepted','revoked')),
  check (revoked_at is null or status='revoked')
);

create index if not exists shop_rider_memberships_rider_status_idx
  on public.shop_rider_memberships(rider_id,status,updated_at desc);
create index if not exists shop_rider_memberships_shop_status_idx
  on public.shop_rider_memberships(shop_id,status,updated_at desc);

alter table public.shop_rider_memberships enable row level security;
drop policy if exists shop_rider_memberships_participant_read on public.shop_rider_memberships;
create policy shop_rider_memberships_participant_read
  on public.shop_rider_memberships
  for select to authenticated
  using (
    exists (
      select 1 from public.shop_profiles sp
      where sp.id=shop_rider_memberships.shop_id
        and sp.user_id=public.get_my_user_id()
    )
    or exists (
      select 1 from public.rider_profiles rp
      where rp.id=shop_rider_memberships.rider_id
        and rp.user_id=public.get_my_user_id()
        and rp.status='active'
    )
    or public.is_active_admin()
  );

revoke all on public.shop_rider_memberships from public,anon,authenticated;
grant select on public.shop_rider_memberships to authenticated;

-- The existing central offer/read policies remain intact. This additive policy
-- exposes only merchant-assigned orders linked to the authenticated Rider's own
-- profile and an existing shop membership row (including revoked rows so an
-- already-assigned delivery can be completed safely).
alter table public.orders enable row level security;
drop policy if exists shop_managed_rider_assigned_orders_select on public.orders;
create policy shop_managed_rider_assigned_orders_select
  on public.orders
  for select to authenticated
  using (
    public.get_my_role()='rider'
    and delivery_assignment_source='merchant'
    and rider_id in (
      select rp.id from public.rider_profiles rp
      where rp.user_id=public.get_my_user_id()
        and rp.status='active'
    )
    and exists (
      select 1 from public.shop_rider_memberships m
      where m.shop_id=orders.shop_id
        and m.rider_id=orders.rider_id
    )
  );

create or replace function qg_private.shop_can_view_unassigned_delivery(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1
    from public.orders o
    join public.shop_profiles sp on sp.id=o.shop_id
    join public.users u on u.id=sp.user_id
    where o.id=p_order_id
      and sp.user_id=public.get_my_user_id()
      and u.role='shop' and u.status='active'
      and sp.status='active' and sp.archived_at is null
      and o.order_type='shopping'
      and o.sales_channel='QUEUEGO_DELIVERY'
      and o.fulfillment_vertical in ('food','grocery')
      and o.delivery_assignment_source='central'
      and o.status='searching_rider'
      and o.rider_id is null
      and exists (
        select 1 from public.shop_rider_memberships m
        where m.shop_id=o.shop_id and m.status='accepted'
      )
  );
$function$;

revoke all on function qg_private.shop_can_view_unassigned_delivery(uuid) from public,anon;
grant usage on schema qg_private to authenticated;
grant execute on function qg_private.shop_can_view_unassigned_delivery(uuid) to authenticated;

-- Enrolled shops can see only their own unassigned QueueGo food orders and
-- the related detail rows needed to dispatch them. Existing rider-first
-- policies remain unchanged for shops without an accepted Rider.
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.deliveries enable row level security;
alter table public.payments enable row level security;

drop policy if exists shop_managed_unassigned_delivery_orders_select on public.orders;
create policy shop_managed_unassigned_delivery_orders_select
  on public.orders for select to authenticated
  using (qg_private.shop_can_view_unassigned_delivery(id));

drop policy if exists shop_managed_unassigned_delivery_items_select on public.order_items;
create policy shop_managed_unassigned_delivery_items_select
  on public.order_items for select to authenticated
  using (qg_private.shop_can_view_unassigned_delivery(order_id));

drop policy if exists shop_managed_unassigned_delivery_deliveries_select on public.deliveries;
create policy shop_managed_unassigned_delivery_deliveries_select
  on public.deliveries for select to authenticated
  using (qg_private.shop_can_view_unassigned_delivery(order_id));

drop policy if exists shop_managed_unassigned_delivery_payments_select on public.payments;
create policy shop_managed_unassigned_delivery_payments_select
  on public.payments for select to authenticated
  using (
    qg_private.shop_can_view_unassigned_delivery(order_id)
    and lower(coalesce(status,'')) in ('pending','unpaid','created','awaiting_payment')
  );

comment on table public.shop_rider_memberships is
  'One shop/rider relationship. Pending is an invitation; accepted grants future merchant assignment; revoked blocks future assignment but does not strand already assigned orders.';
comment on column public.orders.delivery_assignment_source is
  'central preserves the existing platform dispatch path; merchant marks an order assigned by its owning shop.';
comment on column public.orders.merchant_delivery_funded is
  'True only when the shop has funded the customer-facing zero delivery fee before payment settlement.';
comment on column public.orders.merchant_delivery_subsidy_amount is
  'Per-order store-funded delivery subsidy snapshot; informational accounting only, not a settlement ledger.';

create or replace function public.qg_shop_invite_rider(p_phone text)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_shop_id uuid;
  v_shop_name text;
  v_phone text:=regexp_replace(coalesce(p_phone,''),'[^0-9]','','g');
  v_match_count integer;
  v_rider_id uuid;
  v_rider_user uuid;
  v_rider_name text;
  v_membership public.shop_rider_memberships%rowtype;
  v_was_existing boolean:=false;
begin
  select u.id,sp.id,sp.shop_name
    into v_user,v_shop_id,v_shop_name
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_user is null then raise exception 'active shop login required'; end if;
  if length(v_phone)<9 or length(v_phone)>15 then raise exception 'valid Rider phone required'; end if;

  select count(*) into v_match_count
  from public.rider_profiles rp
  join public.users ru on ru.id=rp.user_id
  where regexp_replace(coalesce(ru.phone,''),'[^0-9]','','g')=v_phone
    and ru.role='rider' and ru.status='active'
    and rp.status='active';

  if v_match_count<>1 then
    raise exception 'active Rider not found or phone is ambiguous';
  end if;

  select rp.id,ru.id,ru.name
    into v_rider_id,v_rider_user,v_rider_name
  from public.rider_profiles rp
  join public.users ru on ru.id=rp.user_id
  where regexp_replace(coalesce(ru.phone,''),'[^0-9]','','g')=v_phone
    and ru.role='rider' and ru.status='active'
    and rp.status='active'
  limit 1;

  perform pg_advisory_xact_lock(hashtextextended(v_shop_id::text||':'||v_rider_id::text,731));

  select * into v_membership
  from public.shop_rider_memberships
  where shop_id=v_shop_id and rider_id=v_rider_id
  for update;

  if found then
    v_was_existing:=true;
    if v_membership.status='accepted' then
      return jsonb_build_object(
        'membership_id',v_membership.id,'shop_id',v_shop_id,
        'rider_id',v_rider_id,'rider_name',v_rider_name,
        'status','accepted','replayed',true
      );
    elsif v_membership.status='pending' then
      return jsonb_build_object(
        'membership_id',v_membership.id,'shop_id',v_shop_id,
        'rider_id',v_rider_id,'rider_name',v_rider_name,
        'status','pending','replayed',true
      );
    end if;

    update public.shop_rider_memberships
    set status='pending',
        invited_by=v_user,
        accepted_at=null,
        revoked_at=null,
        created_at=now(),
        updated_at=now()
    where id=v_membership.id
    returning * into v_membership;
  else
    insert into public.shop_rider_memberships(shop_id,rider_id,status,invited_by)
    values(v_shop_id,v_rider_id,'pending',v_user)
    returning * into v_membership;
  end if;

  insert into public.notifications(user_id,title,message,type,reference_id)
  values(
    v_rider_user,
    'ร้านค้าเชิญคุณร่วมจัดส่ง QueueGo',
    'ร้าน '||coalesce(v_shop_name,'QueueGo')||' เชิญคุณเป็นไรเดอร์ประจำร้าน เปิด Queue Rider เพื่อยอมรับหรือปฏิเสธคำเชิญ',
    'system',
    v_membership.id
  );

  return jsonb_build_object(
    'membership_id',v_membership.id,
    'shop_id',v_shop_id,
    'rider_id',v_rider_id,
    'rider_name',v_rider_name,
    'status',v_membership.status,
    'replayed',false,
    'reinvited',v_was_existing
  );
end
$function$;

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
begin
  select u.id,sp.id into v_user,v_shop_id
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_user is null then raise exception 'active shop login required'; end if;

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
        'updated_at',m.updated_at
      ) order by m.updated_at desc,m.id
    )
    from public.shop_rider_memberships m
    join public.rider_profiles rp on rp.id=m.rider_id
    join public.users u on u.id=rp.user_id
    where m.shop_id=v_shop_id
  ),'[]'::jsonb);
end
$function$;

create or replace function public.qg_rider_shop_invitations()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_rider_id uuid;
begin
  select u.id,rp.id into v_user,v_rider_id
  from public.users u
  join public.rider_profiles rp on rp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='rider' and u.status='active'
    and rp.status='active'
  order by rp.updated_at desc nulls last,rp.id
  limit 1;

  if v_user is null then raise exception 'active Rider required'; end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'membership_id',m.id,
        'shop_id',m.shop_id,
        'shop_name',sp.shop_name,
        'shop_phone',sp.phone,
        'status',m.status,
        'invited_at',m.created_at
      ) order by m.created_at desc,m.id
    )
    from public.shop_rider_memberships m
    join public.shop_profiles sp on sp.id=m.shop_id
    where m.rider_id=v_rider_id and m.status='pending'
  ),'[]'::jsonb);
end
$function$;

create or replace function public.qg_rider_shop_invitation_action(
  p_membership_id uuid,
  p_accept boolean
)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_rider_id uuid;
  v_membership public.shop_rider_memberships%rowtype;
  v_shop_user uuid;
  v_shop_name text;
  v_status text;
begin
  if p_membership_id is null or p_accept is null then
    raise exception 'valid invitation decision required';
  end if;

  select u.id,rp.id into v_user,v_rider_id
  from public.users u
  join public.rider_profiles rp on rp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='rider' and u.status='active'
    and rp.status='active'
  order by rp.updated_at desc nulls last,rp.id
  limit 1;

  if v_user is null then raise exception 'active Rider required'; end if;

  select * into v_membership
  from public.shop_rider_memberships
  where id=p_membership_id
    and rider_id=v_rider_id
  for update;

  if not found then raise exception 'shop Rider invitation unavailable'; end if;
  if v_membership.status='accepted' and p_accept then
    return jsonb_build_object('membership_id',v_membership.id,'shop_id',v_membership.shop_id,'status','accepted','replayed',true);
  elsif v_membership.status='rejected' and not p_accept then
    return jsonb_build_object('membership_id',v_membership.id,'shop_id',v_membership.shop_id,'status','rejected','replayed',true);
  elsif v_membership.status<>'pending' then
    raise exception 'shop Rider invitation unavailable';
  end if;

  v_status:=case when p_accept then 'accepted' else 'rejected' end;

  update public.shop_rider_memberships
  set status=v_status,
      accepted_at=case when p_accept then now() else null end,
      revoked_at=null,
      updated_at=now()
  where id=v_membership.id
  returning * into v_membership;

  select sp.user_id,sp.shop_name into v_shop_user,v_shop_name
  from public.shop_profiles sp where sp.id=v_membership.shop_id;

  if v_shop_user is not null then
    insert into public.notifications(user_id,title,message,type,reference_id)
    values(
      v_shop_user,
      case when p_accept then 'ไรเดอร์ตอบรับคำเชิญแล้ว' else 'ไรเดอร์ปฏิเสธคำเชิญ' end,
      coalesce(v_shop_name,'ร้านค้า')||case when p_accept then ' มีไรเดอร์ประจำร้านแล้ว' else ' ยังไม่มีไรเดอร์ประจำร้านจากคำเชิญนี้' end,
      'system',
      v_membership.id
    );
  end if;

  return jsonb_build_object(
    'membership_id',v_membership.id,
    'shop_id',v_membership.shop_id,
    'status',v_membership.status,
    'accepted_at',v_membership.accepted_at,
    'replayed',false
  );
end
$function$;

create or replace function public.qg_shop_revoke_rider(p_rider_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_shop_id uuid;
  v_membership public.shop_rider_memberships%rowtype;
  v_rider_user uuid;
begin
  select u.id,sp.id into v_user,v_shop_id
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_user is null then raise exception 'active shop login required'; end if;
  if p_rider_id is null then raise exception 'Rider required'; end if;

  select * into v_membership
  from public.shop_rider_memberships
  where shop_id=v_shop_id and rider_id=p_rider_id
  for update;

  if not found then raise exception 'shop Rider membership unavailable'; end if;
  if v_membership.status='revoked' then
    return jsonb_build_object(
      'membership_id',v_membership.id,'rider_id',p_rider_id,
      'status','revoked','replayed',true,
      'existing_assignments_retained',true
    );
  end if;

  update public.shop_rider_memberships
  set status='revoked',revoked_at=now(),updated_at=now()
  where id=v_membership.id
  returning * into v_membership;

  select user_id into v_rider_user from public.rider_profiles where id=p_rider_id;
  if v_rider_user is not null then
    insert into public.notifications(user_id,title,message,type,reference_id)
    values(
      v_rider_user,
      'สิทธิ์ไรเดอร์ประจำร้านถูกยกเลิก',
      'ร้านยกเลิกสิทธิ์รับงานใหม่แล้ว งานที่ได้รับมอบหมายก่อนหน้านี้ยังคงอยู่ในคิวเพื่อให้ส่งมอบอย่างปลอดภัย',
      'system',
      v_membership.id
    );
  end if;

  return jsonb_build_object(
    'membership_id',v_membership.id,'rider_id',p_rider_id,
    'status','revoked','replayed',false,
    'existing_assignments_retained',true
  );
end
$function$;

create or replace function qg_private.guard_shop_managed_delivery_snapshot()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
begin
  if new.delivery_assignment_source is distinct from old.delivery_assignment_source
     or new.merchant_delivery_funded is distinct from old.merchant_delivery_funded
     or new.merchant_delivery_subsidy_amount is distinct from old.merchant_delivery_subsidy_amount then
    if current_setting('queuego.shop_managed_delivery',true) is distinct from 'rpc' then
      raise exception 'shop-managed delivery snapshot requires authoritative RPC';
    end if;
    if old.delivery_assignment_source<>'central'
       or old.rider_id is not null
       or old.status<>'searching_rider'
       or old.merchant_delivery_funded then
      raise exception 'shop-managed delivery snapshot is immutable after assignment';
    end if;
  end if;
  return new;
end
$function$;

revoke all on function qg_private.guard_shop_managed_delivery_snapshot() from public,anon,authenticated;
drop trigger if exists orders_shop_managed_delivery_snapshot_guard on public.orders;
create trigger orders_shop_managed_delivery_snapshot_guard
before update of delivery_assignment_source,merchant_delivery_funded,merchant_delivery_subsidy_amount
on public.orders
for each row execute function qg_private.guard_shop_managed_delivery_snapshot();

create or replace function public.qg_shop_assign_orders(
  p_request_id uuid,
  p_rider_id uuid,
  p_order_ids uuid[],
  p_store_funded_free_delivery boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_user uuid;
  v_shop_id uuid;
  v_shop_name text;
  v_rider_user uuid;
  v_rider_status text;
  v_membership public.shop_rider_memberships%rowtype;
  v_existing public.qg_merchant_action_receipts%rowtype;
  v_order public.orders%rowtype;
  v_order_ids uuid[];
  v_payload jsonb;
  v_result jsonb;
  v_seen integer:=0;
  v_active_count integer:=0;
  v_active_other boolean:=false;
  v_original_fee numeric;
  v_new_fee numeric;
  v_rider_payout numeric;
  v_new_total numeric;
  v_subsidy numeric;
  v_note text;
begin
  select u.id,sp.id,sp.shop_name into v_user,v_shop_id,v_shop_name
  from public.users u
  join public.shop_profiles sp on sp.user_id=u.id
  where u.auth_user_id=auth.uid()
    and u.role='shop' and u.status='active'
    and sp.status='active' and sp.archived_at is null
  order by sp.created_at,sp.id
  limit 1;

  if v_user is null then raise exception 'active shop login required'; end if;
  if p_request_id is null or p_rider_id is null or p_order_ids is null then
    raise exception 'complete batch assignment request required';
  end if;
  if coalesce(p_store_funded_free_delivery,false) is distinct from p_store_funded_free_delivery then
    raise exception 'invalid store-funded delivery flag';
  end if;
  if cardinality(p_order_ids)<1 or cardinality(p_order_ids)>20 then
    raise exception 'batch must contain 1 to 20 orders';
  end if;

  select array_agg(x order by x)
    into v_order_ids
  from (
    select distinct order_id as x
    from unnest(p_order_ids) as ids(order_id)
    where order_id is not null
  ) normalized;

  if coalesce(cardinality(v_order_ids),0)<>cardinality(p_order_ids) then
    raise exception 'order ids must be unique and non-null';
  end if;

  v_payload:=jsonb_build_object(
    'p_rider_id',p_rider_id,
    'p_order_ids',to_jsonb(v_order_ids),
    'p_store_funded_free_delivery',p_store_funded_free_delivery
  );

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));

  select * into v_existing
  from public.qg_merchant_action_receipts
  where request_id=p_request_id
  for update;

  if found then
    if v_existing.user_id<>v_user
       or v_existing.kind<>'rider_batch_assign'
       or v_existing.payload<>v_payload then
      raise exception 'request id already in use';
    end if;
    return v_existing.result||jsonb_build_object('replayed',true);
  end if;

  select rp.user_id,u.status into v_rider_user,v_rider_status
  from public.rider_profiles rp
  join public.users u on u.id=rp.user_id
  where rp.id=p_rider_id
    and rp.status='active'
    and u.role='rider' and u.status='active'
  for update of rp;

  if v_rider_user is null or v_rider_status<>'active' then
    raise exception 'active Rider required';
  end if;

  select * into v_membership
  from public.shop_rider_memberships
  where shop_id=v_shop_id and rider_id=p_rider_id and status='accepted'
  for update;

  if not found then raise exception 'accepted shop Rider membership required'; end if;

  select count(*)::integer,
         coalesce(bool_or(
           o.shop_id is distinct from v_shop_id
           or o.delivery_assignment_source is distinct from 'merchant'
         ),false)
    into v_active_count,v_active_other
  from public.orders o
  where o.rider_id=p_rider_id
    and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress');

  if v_active_other then
    raise exception 'Rider has active work outside this shop-managed queue';
  end if;
  if v_active_count+cardinality(v_order_ids)>20 then
    raise exception 'Rider shop-managed queue is limited to 20 active orders';
  end if;

  perform set_config('queuego.v22_transition','rpc',true);
  perform set_config('queuego.shop_managed_delivery','rpc',true);

  for v_order in
    select o.*
    from public.orders o
    where o.id=any(v_order_ids)
    order by o.id
    for update of o
  loop
    v_seen:=v_seen+1;

    if v_order.shop_id is distinct from v_shop_id then
      raise exception 'order unavailable';
    end if;
    if lower(coalesce(v_order.order_type,''))<>'shopping'
       or lower(coalesce(v_order.fulfillment_vertical,'')) not in ('food','grocery')
       or v_order.market_order_id is not null
       or v_order.route_bundle_id is not null
       or lower(coalesce(v_order.sales_channel,''))='pos'
       or v_order.status<>'searching_rider'
       or v_order.rider_id is not null then
      raise exception 'order is not eligible for shop-managed assignment';
    end if;
    if exists(
      select 1 from public.deliveries d
      where d.order_id=v_order.id
        and coalesce(d.status,'pending') not in ('pending','assigned')
    ) then
      raise exception 'delivery is no longer assignable';
    end if;

    v_original_fee:=greatest(coalesce(v_order.delivery_fee,0),0);
    v_new_fee:=v_original_fee;
    v_rider_payout:=v_order.rider_delivery_payout;
    v_subsidy:=0;
    v_new_total:=coalesce(v_order.total_amount,0);

    if p_store_funded_free_delivery then
      if v_order.merchant_delivery_funded then
        raise exception 'store-funded free delivery is already recorded';
      end if;
      if lower(coalesce(v_order.payment_status,'')) not in
         ('','unpaid','pending','created','awaiting_payment') then
        raise exception 'free delivery must be applied before payment is settled';
      end if;
      if exists(
        select 1 from public.payments p
        where p.order_id=v_order.id
          and lower(coalesce(p.status,'')) not in
            ('pending','unpaid','created','awaiting_payment')
      ) then
        raise exception 'free delivery must be applied before payment is settled';
      end if;

      v_rider_payout:=greatest(coalesce(v_order.rider_delivery_payout,v_original_fee),0);
      v_subsidy:=v_rider_payout;
      v_new_fee:=0;
      v_new_total:=greatest(v_new_total-v_original_fee,0);
    end if;

    v_note:='__QT_ORDER_STATUS__=rider_assigned'||E'\n'||
      regexp_replace(
        coalesce(v_order.note,''),
        E'^__QT_ORDER_STATUS__=[^\n]*\n?',
        '',
        'g'
      );

    update public.orders
    set rider_id=p_rider_id,
        status='rider_assigned',
        delivery_assignment_source='merchant',
        rider_assigned_at=coalesce(rider_assigned_at,now()),
        merchant_accepted_at=coalesce(merchant_accepted_at,now()),
        rider_delivery_payout=case when p_store_funded_free_delivery then v_rider_payout else rider_delivery_payout end,
        delivery_fee=v_new_fee,
        total_amount=v_new_total,
        merchant_delivery_funded=p_store_funded_free_delivery,
        merchant_delivery_subsidy_amount=v_subsidy,
        note=v_note,
        updated_at=now()
    where id=v_order.id;

    if p_store_funded_free_delivery then
      update public.payments
      set amount=v_new_total,updated_at=now()
      where order_id=v_order.id
        and lower(coalesce(status,'')) in ('pending','unpaid','created','awaiting_payment');
    end if;

    insert into public.deliveries(
      order_id,rider_id,status,
      pickup_address,pickup_latitude,pickup_longitude,
      delivery_address,delivery_latitude,delivery_longitude,
      delivery_fee,note
    ) values(
      v_order.id,p_rider_id,'assigned',
      v_order.pickup_address,v_order.pickup_latitude,v_order.pickup_longitude,
      v_order.delivery_address,v_order.delivery_latitude,v_order.delivery_longitude,
      v_new_fee,'Merchant-managed delivery'
    )
    on conflict(order_id) do update
      set rider_id=excluded.rider_id,
          status='assigned',
          delivery_fee=excluded.delivery_fee,
          note=excluded.note,
          updated_at=now();

    insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
    values(
      v_user,'merchant_rider_assign_order','order',v_order.id,
      'shop assigned existing QueueGo Rider',
      jsonb_build_object(
        'shop_id',v_shop_id,
        'rider_id',p_rider_id,
        'assignment_source','merchant',
        'store_funded_free_delivery',p_store_funded_free_delivery,
        'customer_delivery_fee',v_new_fee,
        'rider_delivery_payout',case when p_store_funded_free_delivery then v_rider_payout else coalesce(v_order.rider_delivery_payout,v_order.delivery_fee) end,
        'merchant_delivery_subsidy_amount',v_subsidy,
        'gp_rate',v_order.gp_rate,
        'gp_amount',v_order.gp_amount
      )
    );

    insert into public.notifications(user_id,title,message,type,reference_id)
    values(
      v_rider_user,'ร้านมอบหมายออเดอร์ให้คุณ',
      'ร้าน '||coalesce(v_shop_name,'QueueGo')||' มอบหมายออเดอร์ '||coalesce(v_order.order_number,v_order.id::text)||' ให้คุณ',
      'order',v_order.id
    );

    if v_order.customer_id is not null then
      insert into public.notifications(user_id,title,message,type,reference_id)
      values(
        v_order.customer_id,'ร้านกำหนดไรเดอร์จัดส่งแล้ว',
        'ร้าน '||coalesce(v_shop_name,'ร้านค้า')||' มอบหมายไรเดอร์ประจำร้านสำหรับออเดอร์ของคุณแล้ว',
        'order',v_order.id
      );
    end if;
  end loop;

  if v_seen<>cardinality(v_order_ids) then
    raise exception 'order unavailable';
  end if;

  v_result:=jsonb_build_object(
    'shop_id',v_shop_id,
    'rider_id',p_rider_id,
    'order_ids',to_jsonb(v_order_ids),
    'assigned_count',v_seen,
    'assignment_source','merchant',
    'store_funded_free_delivery',p_store_funded_free_delivery,
    'gp_accounting','per_order_snapshot',
    'replayed',false
  );

  insert into public.qg_merchant_action_receipts(request_id,user_id,kind,payload,result)
  values(p_request_id,v_user,'rider_batch_assign',v_payload,v_result);

  return v_result;
end
$function$;

revoke all on function public.qg_shop_invite_rider(text) from public,anon;
revoke all on function public.qg_shop_rider_memberships() from public,anon;
revoke all on function public.qg_rider_shop_invitations() from public,anon;
revoke all on function public.qg_rider_shop_invitation_action(uuid,boolean) from public,anon;
revoke all on function public.qg_shop_revoke_rider(uuid) from public,anon;
revoke all on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean) from public,anon;

grant execute on function public.qg_shop_invite_rider(text) to authenticated;
grant execute on function public.qg_shop_rider_memberships() to authenticated;
grant execute on function public.qg_rider_shop_invitations() to authenticated;
grant execute on function public.qg_rider_shop_invitation_action(uuid,boolean) to authenticated;
grant execute on function public.qg_shop_revoke_rider(uuid) to authenticated;
grant execute on function public.qg_shop_assign_orders(uuid,uuid,uuid[],boolean) to authenticated;

commit;
