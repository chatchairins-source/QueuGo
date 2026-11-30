-- QueueGo-Testing only. Apply ONLY to Supabase project ref ddauuodnxnclabevwmgu.
-- Never apply to Production. This restores the existing central targeted-offer path
-- for the isolated food/grocery/market E2E; it does not create a second dispatcher.
-- Ride/Express remain disabled in QueueGo-Testing. No cron is scheduled here.
-- Source: main 20261014234500 rider_continuous_dispatch_phase1 + main
-- 20261023075430 rider_web_work_preferences predicate + 20261006143738
-- qg_dispatch_on_searching_rider / qg_get_my_rider_offer call path.
-- Existing P0 offer-deadline trigger must remain enabled; this script refuses otherwise.

DO $preflight$
BEGIN
  IF to_regclass('public.orders') IS NULL
     OR to_regclass('public.qg_rider_order_offers') IS NULL
     OR to_regclass('public.qg_rider_offer_history') IS NULL
     OR to_regclass('public.rider_profiles') IS NULL
     OR to_regclass('public.notifications') IS NULL
     OR to_regclass('qg_private.route_bundle_road_matrices') IS NULL
     OR to_regclass('qg_private.rider_dispatch_preferences') IS NULL
     OR to_regclass('qg_private.rider_destination_preferences') IS NULL
     OR to_regprocedure('qg_private.rider_work_allows(uuid,uuid)') IS NULL
     OR to_regprocedure('qg_private.approx_distance_km(double precision,double precision,double precision,double precision)') IS NULL
     OR to_regprocedure('public.market_order_weight(uuid)') IS NULL
     OR to_regprocedure('public.queuego_rule_numeric(text,numeric,timestamp with time zone)') IS NULL
     OR to_regprocedure('qg_private.guard_rider_offer_deadline()') IS NULL THEN
    RAISE EXCEPTION 'QueueGo-Testing dispatch prerequisites missing; refusing restore';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    JOIN pg_class c ON c.oid=t.tgrelid
    WHERE t.tgname='qg_rider_offer_deadline_guard'
      AND c.oid='public.qg_rider_order_offers'::regclass
      AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
  ) THEN
    RAISE EXCEPTION 'P0 offer deadline guard missing or disabled; refusing dispatch restore';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.qg_rider_order_offers'::regclass) THEN
    RAISE EXCEPTION 'Rider offer RLS must remain enabled';
  END IF;
  IF has_table_privilege('anon','public.qg_rider_order_offers','SELECT')
     OR has_table_privilege('authenticated','public.qg_rider_order_offers','SELECT')
     OR has_table_privilege('anon','public.qg_rider_order_offers','INSERT')
     OR has_table_privilege('authenticated','public.qg_rider_order_offers','INSERT') THEN
    RAISE EXCEPTION 'Direct client access to Rider offer table is forbidden';
  END IF;
END
$preflight$;

-- These nullable linkage columns are part of the existing Queue Rider dispatch
-- contract; no rows are updated and no order is assigned by this migration.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS next_after_order_id uuid REFERENCES public.orders(id);
ALTER TABLE public.qg_rider_order_offers
  ADD COLUMN IF NOT EXISTS next_after_order_id uuid REFERENCES public.orders(id);

CREATE OR REPLACE FUNCTION qg_private.claim_rider_order(p_rider uuid, p_order_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_rider uuid;
  v_user uuid;
  v_order public.orders%rowtype;
  v_previous uuid;
  v_offer_previous uuid;
  v_active_count integer;
begin
  select r.id,r.user_id into v_rider,v_user
  from public.rider_profiles r
  join public.users u on u.id=r.user_id
  where r.id=p_rider
    and u.role='rider'
    and u.status='active'
    and r.status='active'
    and coalesce((r.metadata->>'online')::boolean,false)=true
    and coalesce((r.metadata->>'available')::boolean,false)=true
  for update of r;

  if v_rider is null then raise exception 'active online rider required'; end if;

  select * into v_order from public.orders where id=p_order_id for update;
  if not found or v_order.order_type<>'shopping' then raise exception 'order no longer available'; end if;

  if v_order.rider_id=v_rider
     and v_order.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress','completed') then
    return v_order.status;
  end if;

  -- Same Rider row lock as all existing claim paths; no second queue or dispatcher.
  perform pg_advisory_xact_lock(hashtextextended(v_rider::text,337));
  select f.next_after_order_id into v_offer_previous from public.qg_rider_order_offers f
   where f.order_id=p_order_id and f.rider_id=v_rider and f.expires_at>now() for update;
  if not found then raise exception 'live targeted offer required'; end if;
  -- Serialize predecessor completion with reservation so promotion cannot be missed.
  if v_offer_previous is not null then perform 1 from public.orders where id=v_offer_previous for update; end if;
  select count(*),min(id::text)::uuid into v_active_count,v_previous from public.orders
   where rider_id=v_rider and id<>p_order_id and status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress');
  if v_active_count>0 then
   if v_active_count<>1 or v_offer_previous is distinct from v_previous
    or public.queuego_rule_numeric('dispatch.continuous_enabled',0,now())<>1
    or not exists(select 1 from qg_private.rider_dispatch_preferences dp where dp.rider_id=v_rider and dp.auto_accept and not dp.stop_after_work and dp.ready_until>now())
    or not exists(select 1 from public.orders a where a.id=v_previous and a.status='in_progress' and a.order_type='shopping' and a.fulfillment_vertical='food' and a.market_order_id is null and a.route_bundle_id is null)
    or not exists(select 1 from qg_private.route_bundle_road_matrices rm join public.orders a on a.id=rm.primary_order_id join public.rider_profiles r on r.id=v_rider
      where rm.primary_order_id=v_previous and rm.candidate_order_id=v_order.id and rm.primary_updated_at=a.updated_at
        and rm.candidate_updated_at=v_order.updated_at and rm.expires_at>now()
        and qg_private.approx_distance_km(r.latitude,r.longitude,rm.rider_latitude,rm.rider_longitude)<0.1
        and (rm.edges->'AD|BP'->>'km')::numeric<=public.queuego_rule_numeric('dispatch.max_next_link_km',1.5,now())
        and (rm.edges->'RP|AD'->>'minutes')::numeric+(rm.edges->'AD|BP'->>'minutes')::numeric<=10)
    or v_order.market_order_id is not null or v_order.fulfillment_vertical<>'food' 
    or exists(select 1 from public.laundry_rider_jobs lj where lj.rider_id=v_rider and lj.status in ('assigned','accepted','arrived','collected'))
    or exists(select 1 from public.qg_rider_delivery_returns dr where dr.rider_id=v_rider and dr.status not in ('resolved','returned','cancelled'))
   then raise exception 'finish current order before claiming another'; end if;
  else
   v_previous:=null;
  end if;

  if v_order.status<>'searching_rider' or v_order.rider_id is not null then
    raise exception 'order no longer available';
  end if;

  if v_order.fulfillment_vertical<>'food'
     and not exists(
       select 1 from public.rider_profiles r
       where r.id=v_rider
         and r.status='active'
         and r.vehicle_type in ('motorcycle','car','saleng')
         and r.vehicle_status='active'
         and r.vehicle_verified_at is not null
         and r.vehicle_capacity_kg>=public.market_order_weight(p_order_id)
         and public.market_order_weight(p_order_id)>0
     ) then raise exception 'vehicle capacity or availability insufficient for market order';
  end if;

  perform set_config('queuego.v22_transition','rpc',true);

  update public.orders
  set rider_id=v_rider,status='rider_assigned',next_after_order_id=v_previous,
      rider_assigned_at=coalesce(rider_assigned_at,now()),updated_at=now(),
      note='__QT_ORDER_STATUS__=rider_assigned'||E'\n'||
           regexp_replace(coalesce(note,''),'^__QT_ORDER_STATUS__=[^\n]*\n?','','g')
  where id=p_order_id;

  update public.deliveries
  set rider_id=v_rider,status='assigned',updated_at=now()
  where order_id=p_order_id and rider_id is null and status='pending';

  insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
  values(v_user,'rider_claim','order',p_order_id,'rider_assigned',
         jsonb_build_object('from','searching_rider','to','rider_assigned'));

  if v_order.customer_id is not null then
    insert into public.notifications(user_id,title,message,type,reference_id)
    values(v_order.customer_id,'พบไรเดอร์แล้ว','มีไรเดอร์รับออเดอร์แล้ว ร้านค้าจะเริ่มเตรียมสินค้า','order',p_order_id);
  end if;

  insert into public.notifications(user_id,title,message,type,reference_id)
  select sp.user_id,'พบไรเดอร์แล้ว','ไรเดอร์รับงานแล้ว สามารถเริ่มเตรียมสินค้าได้','order',p_order_id
  from public.shop_profiles sp where sp.id=v_order.shop_id;

  return 'rider_assigned';
end
$function$;
revoke all on function qg_private.claim_rider_order(uuid,uuid) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.qg_dispatch_rider_offers()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  j record;
  rr uuid;
  a int;
  v_next uuid;
  v_accept boolean;
  n int:=0;
begin
  insert into public.qg_rider_offer_history(order_id,rider_id,offered_at,resolved_at,outcome,attempt)
  select f.order_id,f.rider_id,f.offered_at,now(),'expired',f.attempt
  from public.qg_rider_order_offers f
  join public.orders o on o.id=f.order_id
  where f.expires_at<=now()
    and o.status='searching_rider'
    and o.rider_id is null;

  delete from public.qg_rider_order_offers f
  using public.orders o
  where f.order_id=o.id
    and (f.expires_at<=now() or o.status<>'searching_rider' or o.rider_id is not null);

  for j in
    select o.*
    from public.orders o
    where o.order_type='shopping'
      and o.status='searching_rider'
      and o.rider_id is null
      and (
        o.market_order_id is null
        or o.id=(
          select o2.id from public.orders o2
          where o2.market_order_id=o.market_order_id
            and o2.status<>'cancelled'
          order by o2.created_at,o2.id
          limit 1
        )
      )
      and (
        o.market_order_id is null
        or not exists(
          select 1 from public.orders o3
          where o3.market_order_id=o.market_order_id
            and o3.status not in('searching_rider','cancelled')
        )
      )
      and not exists(
        select 1 from public.qg_rider_order_offers f
        where f.order_id=o.id
      )
    order by o.created_at
    for update skip locked
  loop
    rr:=null; v_next:=null; v_accept:=false;

    select r.id,active.last_order,coalesce(pref.auto_accept and not pref.stop_after_work and pref.ready_until>now() and j.market_order_id is null and public.queuego_rule_numeric('dispatch.continuous_enabled',0,now())=1,false) into rr,v_next,v_accept
    from public.rider_profiles r
    join public.users u on u.id=r.user_id
    left join qg_private.rider_destination_preferences dp
      on dp.rider_id=r.id
     and dp.enabled=true
    left join qg_private.rider_dispatch_preferences pref on pref.rider_id=r.id
    left join lateral (
      select count(*) n,min(b.id::text)::uuid last_order from public.orders b where b.rider_id=r.id
      and b.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
    ) active on true
    where u.role='rider' 
      and u.status='active'
      and r.status='active'
      and coalesce((r.metadata->>'online')::boolean,false)
      and coalesce((r.metadata->>'available')::boolean,false)
      and qg_private.rider_work_allows(r.id,j.id)
      and r.latitude is not null
      and r.longitude is not null
      and (pref.rider_id is null or not pref.stop_after_work)
      and (active.n=0 or (
        active.n=1 and j.market_order_id is null and j.fulfillment_vertical='food'
        and public.queuego_rule_numeric('dispatch.continuous_enabled',0,now())=1
        and pref.auto_accept and not pref.stop_after_work and pref.ready_until>now()
        and exists(select 1 from public.orders a where a.id=active.last_order and a.status='in_progress' and a.order_type='shopping' and a.fulfillment_vertical='food'
          and a.market_order_id is null and a.route_bundle_id is null and a.next_after_order_id is null
          and a.delivery_latitude is not null and a.delivery_longitude is not null
          and j.pickup_latitude is not null and j.pickup_longitude is not null
          and qg_private.approx_distance_km(a.delivery_latitude,a.delivery_longitude,j.pickup_latitude,j.pickup_longitude)
            <=public.queuego_rule_numeric('dispatch.max_next_link_km',1.5,now())
          and qg_private.approx_distance_km(r.latitude,r.longitude,a.delivery_latitude,a.delivery_longitude)<=1.5
          and exists(select 1 from qg_private.route_bundle_road_matrices rm where rm.primary_order_id=a.id and rm.candidate_order_id=j.id
            and rm.primary_updated_at=a.updated_at and rm.candidate_updated_at=j.updated_at and rm.expires_at>now()
            and qg_private.approx_distance_km(r.latitude,r.longitude,rm.rider_latitude,rm.rider_longitude)<0.1
            and (rm.edges->'AD|BP'->>'km')::numeric<=public.queuego_rule_numeric('dispatch.max_next_link_km',1.5,now())
            and (rm.edges->'RP|AD'->>'minutes')::numeric+(rm.edges->'AD|BP'->>'minutes')::numeric<=10))
      ))
      and not exists(select 1 from public.qg_rider_delivery_returns dr where dr.rider_id=r.id and dr.status not in ('resolved','returned','cancelled'))
      and not exists(
        select 1 from public.laundry_rider_jobs lj
        where lj.rider_id=r.id
          and lj.status in('assigned','accepted','arrived','collected')
      )
      and not exists(
        select 1 from public.qg_rider_order_offers h
        where h.rider_id=r.id
          and h.expires_at>now()
      )
      and not exists(
        select 1
        from public.qg_rider_offer_history h
        where h.order_id=j.id
          and h.rider_id=r.id
          and (
            (h.outcome='declined' and h.resolved_at>now()-interval '10 minutes')
            or
            (h.outcome='expired' and h.resolved_at>now()-interval '30 seconds')
            or
            (coalesce(h.outcome,'') not in ('declined','expired')
             and h.resolved_at>now()-interval '10 minutes')
          )
      )
      and (
        (j.market_order_id is null and j.fulfillment_vertical='food')
        or (
          j.market_order_id is not null
          and r.vehicle_type in('motorcycle','car','saleng')
          and r.vehicle_status='active'
          and r.vehicle_verified_at is not null
          and r.vehicle_capacity_kg >= (
            select coalesce(sum(public.market_order_weight(o4.id)),0)
            from public.orders o4
            where o4.market_order_id=j.market_order_id
              and o4.status<>'cancelled'
          )
        )
        or (
          j.market_order_id is null
          and j.fulfillment_vertical in('market','grocery')
          and r.vehicle_type in('motorcycle','car','saleng')
          and r.vehicle_status='active'
          and r.vehicle_verified_at is not null
          and r.vehicle_capacity_kg>=public.market_order_weight(j.id)
          and public.market_order_weight(j.id)>0
        )
      )
    order by
      floor(
        qg_private.approx_distance_km(
          r.latitude::double precision,r.longitude::double precision,
          j.pickup_latitude::double precision,j.pickup_longitude::double precision
        )
      ),
      case
        when dp.rider_id is not null
         and j.delivery_latitude is not null
         and j.delivery_longitude is not null
         and (
           qg_private.approx_distance_km(
             r.latitude::double precision,r.longitude::double precision,
             dp.latitude,dp.longitude
           )
           -
           qg_private.approx_distance_km(
             j.delivery_latitude::double precision,j.delivery_longitude::double precision,
             dp.latitude,dp.longitude
           )
         ) >= 1.0
        then 0 else 1
      end,
      case
        when dp.rider_id is not null
         and j.delivery_latitude is not null
         and j.delivery_longitude is not null
        then qg_private.approx_distance_km(
          j.delivery_latitude::double precision,j.delivery_longitude::double precision,
          dp.latitude,dp.longitude
        )
        else 1000000.0
      end,
      qg_private.approx_distance_km(
        r.latitude::double precision,r.longitude::double precision,
        j.pickup_latitude::double precision,j.pickup_longitude::double precision
      ),
      r.updated_at,
      r.id
    limit 1
    for update of r skip locked;

    if rr is not null then
      select coalesce(max(attempt),0)+1
      into a
      from public.qg_rider_offer_history
      where order_id=j.id;

      insert into public.qg_rider_order_offers(order_id,rider_id,offered_at,expires_at,attempt,next_after_order_id)
      values(j.id,rr,now(),now()+interval '30 seconds',a,v_next)
      on conflict(order_id) do nothing;

      if found then
        n:=n+1;
        if v_accept then
          perform qg_private.claim_rider_order(rr,j.id);
          insert into public.qg_rider_offer_history(order_id,rider_id,offered_at,resolved_at,outcome,attempt)
            values(j.id,rr,now(),now(),'accepted',a);
          delete from public.qg_rider_order_offers where order_id=j.id and rider_id=rr;
          continue;
        end if;

        insert into public.notifications(user_id,title,message,type,reference_id)
        select r.user_id,
               'มีงานใหม่',
               'มีออเดอร์ใหม่ใกล้คุณ กรุณาตอบรับภายใน 30 วินาที',
               'order',
               j.id
        from public.rider_profiles r
        where r.id=rr;
      end if;
    end if;
  end loop;

  return n;
end
$function$;

-- Short-lived routing evidence, not a second route-bundle or assignment system.
create table if not exists qg_private.route_bundle_road_matrices(
 primary_order_id uuid not null references public.orders(id),
 candidate_order_id uuid not null references public.orders(id),
 primary_updated_at timestamptz not null,candidate_updated_at timestamptz not null,
 rider_id uuid not null references public.rider_profiles(id),
 rider_latitude double precision not null,rider_longitude double precision not null,
 edges jsonb not null check(jsonb_typeof(edges)='object'),
 expires_at timestamptz not null,primary key(primary_order_id,candidate_order_id)
);
alter table qg_private.route_bundle_road_matrices enable row level security;
revoke all on qg_private.route_bundle_road_matrices from public,anon,authenticated;
create index if not exists route_bundle_road_matrices_candidate_idx on qg_private.route_bundle_road_matrices(candidate_order_id);
create index if not exists route_bundle_road_matrices_rider_idx on qg_private.route_bundle_road_matrices(rider_id);
create index if not exists route_bundle_road_matrices_expiry_idx on qg_private.route_bundle_road_matrices(expires_at);

CREATE OR REPLACE FUNCTION public.qg_dispatch_on_searching_rider()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
 if new.order_type='shopping' and new.status='searching_rider' and (tg_op='INSERT' or old.status is distinct from new.status) then perform public.qg_dispatch_rider_offers(); end if;
 return new;
end $function$

CREATE OR REPLACE FUNCTION public.qg_get_my_rider_offer()
 RETURNS TABLE(order_id uuid, expires_at timestamp with time zone, attempt integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare rr uuid;
begin
 select r.id into rr from public.rider_profiles r join public.users u on u.id=r.user_id
 where u.auth_user_id=auth.uid() and u.role='rider' and u.status='active' and r.status='active';
 if rr is null then return; end if;
 perform public.qg_dispatch_rider_offers();
 return query select f.order_id,f.expires_at,f.attempt from public.qg_rider_order_offers f
 join public.orders o on o.id=f.order_id
 where f.rider_id=rr and qg_private.rider_work_allows(rr,o.id) and f.expires_at>now() and o.status='searching_rider' and o.rider_id is null
 order by f.offered_at limit 1;
end $function$

REVOKE ALL ON FUNCTION qg_private.claim_rider_order(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.qg_dispatch_rider_offers()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qg_dispatch_rider_offers() TO service_role;
REVOKE ALL ON FUNCTION public.qg_dispatch_on_searching_rider()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.qg_get_my_rider_offer()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.qg_get_my_rider_offer() TO authenticated;

DROP TRIGGER IF EXISTS qg_orders_dispatch_rider_offer ON public.orders;
CREATE TRIGGER qg_orders_dispatch_rider_offer
  AFTER INSERT OR UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.qg_dispatch_on_searching_rider();

DO $verify$
BEGIN
  IF has_function_privilege('anon','public.qg_dispatch_rider_offers()','EXECUTE')
     OR has_function_privilege('authenticated','public.qg_dispatch_rider_offers()','EXECUTE') THEN
    RAISE EXCEPTION 'Dispatcher must not be directly executable by clients';
  END IF;
  IF NOT has_function_privilege('authenticated','public.qg_get_my_rider_offer()','EXECUTE') THEN
    RAISE EXCEPTION 'Authenticated Rider offer read RPC is not executable';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    JOIN pg_class c ON c.oid=t.tgrelid
    WHERE t.tgname='qg_orders_dispatch_rider_offer'
      AND c.oid='public.orders'::regclass
      AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
  ) THEN
    RAISE EXCEPTION 'Order dispatch trigger was not installed';
  END IF;
END
$verify$;
