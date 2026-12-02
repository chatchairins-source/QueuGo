-- Allow one existing Queue Rider account to accept multiple shop memberships.
-- Central dispatch stays disabled while any accepted merchant membership exists.
-- Each shop's orders remain isolated by the matching shop/Rider membership epoch.
-- New batch assignment still refuses to mix active work from another shop or Central.
begin;

do $preflight$
declare
  v_index_definition text;
  v_invitation_definition text;
  v_assigned_access_definition text;
  v_work_predicate_definition text;
  v_offer_helper_definition text;
  v_orders_policy text;
  v_items_policy text;
  v_deliveries_policy text;
  v_shop_rider_unique boolean;
begin
  if to_regclass('public.shop_rider_memberships') is null
     or to_regclass('public.orders') is null
     or to_regclass('public.order_items') is null
     or to_regclass('public.deliveries') is null then
    raise exception 'canonical merchant membership and order-detail tables are required';
  end if;

  select exists(
    select 1
    from pg_constraint c
    where c.conrelid='public.shop_rider_memberships'::regclass
      and c.contype='u'
      and pg_get_constraintdef(c.oid)='UNIQUE (shop_id, rider_id)'
  ) into v_shop_rider_unique;
  if not v_shop_rider_unique then
    raise exception 'per-shop shop/Rider membership uniqueness constraint is required';
  end if;

  select pg_get_indexdef(i.indexrelid)
    into v_index_definition
  from pg_index i
  where i.indexrelid=to_regclass('public.shop_rider_memberships_one_accepted_per_rider');

  if v_index_definition is null
     or position('unique' in lower(v_index_definition))=0
     or position('rider_id' in lower(v_index_definition))=0
     or position('accepted' in lower(v_index_definition))=0 then
    raise exception 'expected single-accepted-shop index drifted; review before allowing multiple memberships';
  end if;

  select pg_get_functiondef(to_regprocedure('public.qg_rider_shop_invitation_action(uuid,boolean)'))
    into v_invitation_definition;
  if v_invitation_definition is null
     or position('rider already has an accepted merchant shop membership' in lower(v_invitation_definition))=0
     or position('complete central or other-shop rider work before accepting merchant invitation' in lower(v_invitation_definition))=0 then
    raise exception 'canonical invitation action drifted; review before allowing multiple memberships';
  end if;

  select pg_get_functiondef(to_regprocedure('qg_private.rider_assigned_order_access(uuid,uuid)'))
    into v_assigned_access_definition;
  if v_assigned_access_definition is null
     or position('other.shop_id is distinct from o.shop_id' in lower(v_assigned_access_definition))=0 then
    raise exception 'assigned-order access predicate drifted; review before removing the single-shop restriction';
  end if;

  select pg_get_functiondef(to_regprocedure('qg_private.rider_work_allows(uuid,uuid)'))
    into v_work_predicate_definition;
  if v_work_predicate_definition is null
     or position('shop_rider_memberships' in lower(v_work_predicate_definition))=0
     or position('m.status=''accepted''' in lower(v_work_predicate_definition))=0
     or position('not exists' in lower(v_work_predicate_definition))=0 then
    raise exception 'central/merchant dispatch predicate drifted; preserve its accepted-membership boundary';
  end if;

  select pg_get_functiondef(to_regprocedure('public.qg_has_live_rider_offer(uuid)'))
    into v_offer_helper_definition;
  if v_offer_helper_definition is null
     or position('shop_rider_memberships' in lower(v_offer_helper_definition))=0
     or position('m.status=''accepted''' in lower(v_offer_helper_definition))=0 then
    raise exception 'central-offer RLS helper drifted; preserve central-offer suppression';
  end if;

  select lower(pg_get_expr(pol.polqual,pol.polrelid))
    into v_orders_policy
  from pg_policy pol
  where pol.polrelid='public.orders'::regclass
    and pol.polname='orders_rider_select'
    and pol.polcmd='r';

  select lower(pg_get_expr(pol.polqual,pol.polrelid))
    into v_items_policy
  from pg_policy pol
  where pol.polrelid='public.order_items'::regclass
    and pol.polname='order_items_rider_select'
    and pol.polcmd='r';

  select lower(pg_get_expr(pol.polqual,pol.polrelid))
    into v_deliveries_policy
  from pg_policy pol
  where pol.polrelid='public.deliveries'::regclass
    and pol.polname='deliveries_rider_select'
    and pol.polcmd='r';

  if v_orders_policy is null
     or position('other.shop_id is distinct from orders.shop_id' in v_orders_policy)=0
     or v_items_policy is null
     or position('other.shop_id is distinct from o.shop_id' in v_items_policy)=0
     or v_deliveries_policy is null
     or position('other.shop_id is distinct from o.shop_id' in v_deliveries_policy)=0 then
    raise exception 'Rider order/detail policies drifted; review before allowing multiple memberships';
  end if;
end
$preflight$;

drop index if exists public.shop_rider_memberships_one_accepted_per_rider;

create or replace function qg_private.rider_assigned_order_access(p_rider uuid,p_order uuid)
returns boolean
language sql
stable
security definer
set search_path=''
as $function$
  select exists(
    select 1
    from public.orders o
    where o.id=p_order
      and o.rider_id=p_rider
      and (
        (
          o.delivery_assignment_source='merchant'
          and exists(
            select 1
            from public.shop_rider_memberships m
            where m.shop_id=o.shop_id
              and m.rider_id=p_rider
              and (
                (
                  m.status='accepted'
                  and o.merchant_rider_membership_accepted_at is not null
                  and o.merchant_rider_membership_accepted_at=m.accepted_at
                )
                or (
                  m.last_revoked_at is not null
                  and o.rider_assigned_at is not null
                  and o.rider_assigned_at<=m.last_revoked_at
                )
              )
          )
        )
        or (
          o.delivery_assignment_source is distinct from 'merchant'
          and not exists(
            select 1
            from public.shop_rider_memberships active
            where active.rider_id=p_rider
              and active.status='accepted'
          )
        )
      )
  );
$function$;
revoke all on function qg_private.rider_assigned_order_access(uuid,uuid) from public,anon,authenticated;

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
  v_has_accepted_shop boolean;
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
  limit 1
  for update of rp;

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

  if p_accept then
    select exists(
      select 1
      from public.shop_rider_memberships m
      where m.rider_id=v_rider_id
        and m.status='accepted'
    ) into v_has_accepted_shop;

    if exists(
      select 1
      from public.orders o
      where o.rider_id=v_rider_id
        and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
        and o.delivery_assignment_source is distinct from 'merchant'
    ) then
      raise exception 'complete central Rider work before accepting merchant invitation';
    end if;

    if not v_has_accepted_shop and exists(
      select 1
      from public.qg_rider_order_offers f
      where f.rider_id=v_rider_id
        and f.expires_at>now()
    ) then
      raise exception 'respond to active central Rider offer before accepting merchant invitation';
    end if;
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
  from public.shop_profiles sp
  where sp.id=v_membership.shop_id;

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

revoke all on function public.qg_rider_shop_invitation_action(uuid,boolean) from public,anon;
grant execute on function public.qg_rider_shop_invitation_action(uuid,boolean) to authenticated;

alter policy orders_rider_select on public.orders
using (
  rider_id in (
    select rp.id from public.rider_profiles rp
    where rp.user_id=public.get_my_user_id()
  )
  and (
    (
      delivery_assignment_source='merchant'
      and exists(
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
    or (
      delivery_assignment_source is distinct from 'merchant'
      and not exists(
        select 1
        from public.shop_rider_memberships active
        where active.rider_id=orders.rider_id
          and active.status='accepted'
      )
    )
  )
);

alter policy order_items_rider_select on public.order_items
using (
  exists(
    select 1
    from public.orders o
    join public.rider_profiles rp on rp.id=o.rider_id
    where o.id=order_items.order_id
      and rp.user_id=public.get_my_user_id()
      and (
        (
          o.delivery_assignment_source='merchant'
          and exists(
            select 1
            from public.shop_rider_memberships m
            where m.shop_id=o.shop_id
              and m.rider_id=o.rider_id
              and (
                (
                  m.status='accepted'
                  and o.merchant_rider_membership_accepted_at is not null
                  and o.merchant_rider_membership_accepted_at=m.accepted_at
                )
                or (
                  m.last_revoked_at is not null
                  and o.rider_assigned_at is not null
                  and o.rider_assigned_at<=m.last_revoked_at
                )
              )
          )
        )
        or (
          o.delivery_assignment_source is distinct from 'merchant'
          and not exists(
            select 1
            from public.shop_rider_memberships active
            where active.rider_id=o.rider_id
              and active.status='accepted'
          )
        )
      )
  )
);

alter policy deliveries_rider_select on public.deliveries
using (
  rider_id in (
    select rp.id from public.rider_profiles rp
    where rp.user_id=public.get_my_user_id()
  )
  and exists(
    select 1
    from public.orders o
    where o.id=deliveries.order_id
      and o.rider_id=deliveries.rider_id
      and (
        (
          o.delivery_assignment_source='merchant'
          and exists(
            select 1
            from public.shop_rider_memberships m
            where m.shop_id=o.shop_id
              and m.rider_id=o.rider_id
              and (
                (
                  m.status='accepted'
                  and o.merchant_rider_membership_accepted_at is not null
                  and o.merchant_rider_membership_accepted_at=m.accepted_at
                )
                or (
                  m.last_revoked_at is not null
                  and o.rider_assigned_at is not null
                  and o.rider_assigned_at<=m.last_revoked_at
                )
              )
          )
        )
        or (
          o.delivery_assignment_source is distinct from 'merchant'
          and not exists(
            select 1
            from public.shop_rider_memberships active
            where active.rider_id=o.rider_id
              and active.status='accepted'
          )
        )
      )
  )
);

alter policy notifications_select_own on public.notifications
using (
  user_id=public.get_my_user_id()
  and not (
    type='order'
    and title='มีงานใหม่'
    and message='มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที'
    and exists(
      select 1
      from public.rider_profiles rp
      join public.shop_rider_memberships m on m.rider_id=rp.id
      where rp.user_id=public.get_my_user_id()
        and m.status='accepted'
    )
  )
);

commit;
