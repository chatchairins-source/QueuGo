-- Enforce the owner-approved exclusive merchant Rider mode.
-- Accepted merchant membership disables central dispatch/offer visibility for that Rider.
-- Acceptance fails closed while central/other-shop work or a live central offer remains.
-- Revocation retains pre-revocation merchant assignments and restores the central mode.
begin;

do $preflight$
begin
  if to_regprocedure('qg_private.rider_work_allows(uuid,uuid)') is null
     or to_regprocedure('public.qg_rider_shop_invitation_action(uuid,boolean)') is null then
    raise exception 'canonical Rider work and invitation functions are required';
  end if;
  if to_regprocedure('qg_private.guard_rider_work_choice()') is not null
     and pg_get_functiondef('qg_private.guard_rider_work_choice()'::regprocedure)
       not ilike '%qg_private.rider_work_allows(new.rider_id,new.id)%' then
    raise exception 'existing Rider assignment guard drifted; review before exclusive mode';
  end if;
  if (
    select count(*) from pg_trigger
    where tgrelid='public.orders'::regclass
      and tgname='orders_rider_work_choice'
      and not tgisinternal
  ) > 1 then
    raise exception 'duplicate Rider work-choice triggers exist';
  end if;
  if exists (
    select 1 from pg_trigger
    where tgrelid='public.orders'::regclass
      and tgname='orders_rider_work_choice'
      and not tgisinternal
      and (
        tgfoid is distinct from to_regprocedure('qg_private.guard_rider_work_choice()')::oid
        or tgenabled not in ('O','A')
      )
  ) then
    raise exception 'Rider work-choice trigger is disabled or attached to an unexpected function';
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgrelid='public.orders'::regclass
      and tgname='orders_shop_rider_membership_epoch_update_guard'
      and not tgisinternal
      and tgenabled in ('O','A')
  ) then
    raise exception 'merchant membership epoch identity guard is required';
  end if;
  if md5(pg_get_functiondef('qg_private.rider_work_allows(uuid,uuid)'::regprocedure))
       <> '7d59af358d4daf1de9f72f5beee40b10' then
    raise exception 'canonical Rider work predicate drifted; review central dispatch before exclusive mode';
  end if;
  if md5(pg_get_functiondef('public.qg_rider_shop_invitation_action(uuid,boolean)'::regprocedure))
       <> 'c3086ae5262d48d1cad70aba43b732b0' then
    raise exception 'canonical Rider invitation action drifted; review before adding exclusive mode';
  end if;
  if coalesce(pg_get_functiondef(to_regprocedure('public.qg_dispatch_rider_offers()')),'')
       not ilike '%qg_private.rider_work_allows%'
     or coalesce(pg_get_functiondef(to_regprocedure('public.qg_get_my_rider_offer()')),'')
       not ilike '%qg_private.rider_work_allows%' then
    raise exception 'central dispatch and targeted offer reads must use the canonical Rider work predicate';
  end if;
  if to_regclass('public.shop_rider_memberships') is null
     or to_regclass('public.qg_rider_order_offers') is null
     or to_regclass('public.qg_rider_offer_history') is null
     or to_regclass('public.notifications') is null
     or to_regclass('qg_private.rider_dispatch_preferences') is null then
    raise exception 'canonical merchant membership, Rider dispatch and notification tables are required';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='qg_private' and table_name='rider_dispatch_preferences'
      and column_name='services'
  ) then
    raise exception 'Rider service preference column is required';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='orders'
      and policyname='orders_rider_select' and cmd='SELECT'
  ) or not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='order_items'
      and policyname='order_items_rider_select' and cmd='SELECT'
  ) or not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='deliveries'
      and policyname='deliveries_rider_select' and cmd='SELECT'
  ) or not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='notifications'
      and policyname='notifications_select_own' and cmd='SELECT'
  ) then
    raise exception 'existing Rider order, detail and notification SELECT policies are required';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='orders'
      and column_name='merchant_rider_membership_accepted_at'
  ) then
    raise exception 'merchant membership epoch column is required';
  end if;

  if exists (
    select m.rider_id
    from public.shop_rider_memberships m
    where m.status='accepted'
    group by m.rider_id
    having count(distinct m.shop_id)>1
  ) then
    raise exception 'Rider has multiple accepted merchant shops; reconcile before exclusive mode';
  end if;
  if exists (
    select 1
    from public.shop_rider_memberships m
    join public.orders o on o.rider_id=m.rider_id
    where m.status='accepted'
      and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
      and (
        o.delivery_assignment_source is distinct from 'merchant'
        or o.shop_id is distinct from m.shop_id
      )
  ) then
    raise exception 'accepted merchant Rider has active central or other-shop work; reconcile before exclusive mode';
  end if;
  if exists (
    select 1
    from public.shop_rider_memberships m
    join public.qg_rider_order_offers f on f.rider_id=m.rider_id
    where m.status='accepted' and f.expires_at>now()
  ) then
    raise exception 'accepted merchant Rider has a live central offer; resolve before exclusive mode';
  end if;
end
$preflight$;

-- A Rider may have only one accepted merchant shop at a time. Pending and
-- revoked invitations remain unrestricted and can be used to switch shops.
create unique index if not exists shop_rider_memberships_one_accepted_per_rider
  on public.shop_rider_memberships(rider_id)
  where status='accepted';

-- This predicate is already used by central dispatch, targeted offer reads,
-- delivery-pool reads, route-bundle candidates and the Rider assignment guard.
-- A merchant assignment is allowed only for the matching accepted shop.
-- A central assignment is allowed only when the Rider has no accepted shop.
create or replace function qg_private.rider_work_allows(p_rider uuid,p_order uuid)
returns boolean
language sql
stable
security definer
set search_path=''
as $function$
  select exists(
    select 1
    from public.orders o
    left join qg_private.rider_dispatch_preferences p on p.rider_id=p_rider
    where o.id=p_order
      and coalesce(nullif(o.fulfillment_vertical,''),'food')
          = any(coalesce(p.services,array['food','grocery','market','ride']))
      and (
        o.fulfillment_vertical is distinct from 'ride'
        or (
          public.queuego_feature_enabled('ride',now())
          and qg_private.ride_owner_authorized(p_rider)
        )
      )
      and (
        (
          o.delivery_assignment_source='merchant'
          and exists(
            select 1
            from public.shop_rider_memberships m
            where m.shop_id=o.shop_id
              and m.rider_id=p_rider
              and m.status='accepted'
          )
        )
        or (
          o.delivery_assignment_source is distinct from 'merchant'
          and not exists(
            select 1
            from public.shop_rider_memberships m
            where m.rider_id=p_rider and m.status='accepted'
          )
        )
      )
  );
$function$;
revoke all on function qg_private.rider_work_allows(uuid,uuid) from public,anon,authenticated;

-- Lock the existing Rider profile before membership checks. This uses the same
-- Rider-profile -> membership lock order as batch assignment and central dispatch.
-- It prevents accepting a shop while a central/other-shop assignment or live offer
-- is in flight, so the Rider never loses access to an active central job.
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
    if exists(
      select 1
      from public.shop_rider_memberships m
      where m.rider_id=v_rider_id
        and m.status='accepted'
        and m.shop_id is distinct from v_membership.shop_id
    ) then
      raise exception 'Rider already has an accepted merchant shop membership';
    end if;

    if exists(
      select 1
      from public.orders o
      where o.rider_id=v_rider_id
        and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
        and (
          o.delivery_assignment_source is distinct from 'merchant'
          or o.shop_id is distinct from v_membership.shop_id
        )
    ) then
      raise exception 'complete central or other-shop Rider work before accepting merchant invitation';
    end if;

    if exists(
      select 1
      from public.qg_rider_order_offers f
      where f.rider_id=v_rider_id and f.expires_at>now()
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

  if p_accept then
    -- Remove only the exact central-dispatch offer notification. Invitation and
    -- merchant-assignment notifications are intentionally preserved.
    delete from public.notifications n
    using public.qg_rider_offer_history h
    where n.user_id=v_user
      and n.reference_id=h.order_id
      and h.rider_id=v_rider_id
      and n.type='order'
      and n.title='มีงานใหม่'
      and n.message='มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที';
  end if;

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

revoke all on function public.qg_rider_shop_invitation_action(uuid,boolean) from public,anon;
grant execute on function public.qg_rider_shop_invitation_action(uuid,boolean) to authenticated;

-- The existing work-choice trigger must distinguish a trusted merchant RPC
-- from central dispatch. In a BEFORE UPDATE trigger, a query of public.orders
-- still sees OLD.delivery_assignment_source, so merchant authorization is
-- checked against NEW and the accepted membership directly.
create or replace function qg_private.guard_rider_work_choice()
returns trigger
language plpgsql
security definer
set search_path=''
as $function$
begin
  if new.rider_id is not null and new.rider_id is distinct from old.rider_id then
    if new.fulfillment_vertical is distinct from old.fulfillment_vertical then
      raise exception 'service cannot change during assignment' using errcode='42501';
    end if;

    perform 1 from public.rider_profiles where id=new.rider_id for update;

    if old.rider_id is not null and old.delivery_assignment_source='merchant' then
      raise exception 'merchant assignment fields are immutable after assignment' using errcode='42501';
    elsif new.delivery_assignment_source='merchant' then
      if current_setting('queuego.shop_managed_delivery',true) is distinct from 'rpc' then
        raise exception 'merchant assignment requires the canonical shop assignment RPC' using errcode='42501';
      end if;
      if not exists(
        select 1 from public.shop_rider_memberships m
        where m.shop_id=new.shop_id
          and m.rider_id=new.rider_id
          and m.status='accepted'
      ) then
        raise exception 'accepted shop Rider membership required' using errcode='42501';
      end if;
      -- The merchant RPC is a separate assignment source, but it must not bypass
      -- the Rider's existing food/grocery service preference guard.
      if not (
        coalesce(nullif(new.fulfillment_vertical,''),'food') = any(
          coalesce(
            (select p.services
             from qg_private.rider_dispatch_preferences p
             where p.rider_id=new.rider_id),
            array['food','grocery','market','ride']::text[]
          )
        )
      ) then
        raise exception 'rider has not selected this service' using errcode='42501';
      end if;
    elsif not qg_private.rider_work_allows(new.rider_id,new.id) then
      raise exception 'rider has not selected this service' using errcode='42501';
    end if;

    if new.route_bundle_id is not null
       and not exists(
         select 1 from qg_private.rider_dispatch_preferences
         where rider_id=new.rider_id and bundle_enabled
       ) then
      raise exception 'rider has disabled bundled jobs' using errcode='42501';
    end if;
  end if;
  return new;
end
$function$;
revoke all on function qg_private.guard_rider_work_choice() from public,anon,authenticated;

do $trigger$
begin
  if not exists(
    select 1 from pg_trigger
    where tgrelid='public.orders'::regclass
      and tgname='orders_rider_work_choice'
      and not tgisinternal
  ) then
    execute 'create trigger orders_rider_work_choice before update of rider_id on public.orders for each row execute function qg_private.guard_rider_work_choice()';
  end if;
end
$trigger$;

-- Exclusive merchant mode is enforced at the order, detail and notification layers.
-- Central Riders without an accepted merchant membership retain the original flow.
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
      and not exists(
        select 1
        from public.shop_rider_memberships other
        where other.rider_id=orders.rider_id
          and other.status='accepted'
          and other.shop_id is distinct from orders.shop_id
      )
    )
    or (
      delivery_assignment_source is distinct from 'merchant'
      and not exists(
        select 1
        from public.shop_rider_memberships active
        where active.rider_id=orders.rider_id and active.status='accepted'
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
          and not exists(
            select 1
            from public.shop_rider_memberships other
            where other.rider_id=o.rider_id
              and other.status='accepted'
              and other.shop_id is distinct from o.shop_id
          )
        )
        or (
          o.delivery_assignment_source is distinct from 'merchant'
          and not exists(
            select 1
            from public.shop_rider_memberships active
            where active.rider_id=o.rider_id and active.status='accepted'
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
          and not exists(
            select 1
            from public.shop_rider_memberships other
            where other.rider_id=o.rider_id
              and other.status='accepted'
              and other.shop_id is distinct from o.shop_id
          )
        )
        or (
          o.delivery_assignment_source is distinct from 'merchant'
          and not exists(
            select 1
            from public.shop_rider_memberships active
            where active.rider_id=o.rider_id and active.status='accepted'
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
