-- Stage the private Express write guard; no Express insert is yet allowed.
begin;
set local lock_timeout='5s';
do $preflight$ begin
 if to_regprocedure('qg_private.guard_express_order_write()') is not null
 or to_regprocedure('qg_private.express_credit_authorized(uuid,uuid,numeric)') is not null
 then raise exception 'Express write guard source drift'; end if;
end $preflight$;
create or replace function qg_private.express_credit_authorized(p_rider uuid,p_order uuid,p_fee numeric)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v_ok boolean;
begin
 if p_fee=0 then return true; end if;
 if p_fee is null or p_fee<0 or to_regprocedure('qg_private.rider_credit_order_authorized(uuid,uuid,numeric)') is null then return false; end if;
 execute 'select qg_private.rider_credit_order_authorized($1,$2,$3)' into v_ok using p_rider,p_order,p_fee;
 return coalesce(v_ok,false);
end $$;
revoke all on function qg_private.express_credit_authorized(uuid,uuid,numeric) from public,anon,authenticated;

create or replace function qg_private.guard_express_order_write()
returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if TG_OP='UPDATE' and (old.fulfillment_vertical='express' or new.fulfillment_vertical='express') then
  if new.fulfillment_vertical is distinct from old.fulfillment_vertical then raise exception 'Express snapshot is immutable'; end if;
  if (to_jsonb(new)-array['status','rider_id','rider_assigned_at','updated_at','note','rider_arrived_shop_at','rider_arrived_customer_at','picked_up_at','delivering_at','completed_at','cancelled_at'])
   is distinct from
   (to_jsonb(old)-array['status','rider_id','rider_assigned_at','updated_at','note','rider_arrived_shop_at','rider_arrived_customer_at','picked_up_at','delivering_at','completed_at','cancelled_at'])
  then raise exception 'Express snapshot is immutable'; end if;
  if new.status is distinct from old.status and not (
    (old.status='searching_rider' and old.rider_id is null and new.status in ('rider_assigned','cancelled','no_rider_available'))
    or (old.status='rider_assigned' and new.status='picked_up' and old.rider_arrived_shop_at is not null)
    or (old.status='picked_up' and new.status='in_progress')
    or (old.status='in_progress' and new.status='completed' and old.rider_arrived_customer_at is not null)
  ) then raise exception 'invalid Express transition'; end if;
  if old.rider_id is not null and new.rider_id is distinct from old.rider_id then raise exception 'Express rider is immutable'; end if;
 end if;
 if new.fulfillment_vertical='express' then
  if current_user not in ('postgres','service_role','supabase_admin') then raise exception 'Express requires authoritative RPC'; end if;
  if new.route_bundle_id is not null then raise exception 'Express phase 1 cannot be bundled or queued'; end if;
 end if;
 if new.rider_id is not null and new.status not in ('completed','cancelled','no_rider_available') and (new.fulfillment_vertical='express' or exists(select 1 from public.orders e where e.rider_id=new.rider_id and e.id<>new.id and e.fulfillment_vertical='express' and e.status in ('rider_assigned','picked_up','in_progress'))) then
  perform 1 from public.rider_profiles where id=new.rider_id for update;
  if new.fulfillment_vertical='express' then
   if not public.queuego_feature_enabled('express',now()) then raise exception 'express service disabled'; end if;
   if not exists(select 1 from public.rider_profiles r where r.id=new.rider_id and r.status='active'
    and r.vehicle_type=new.express_vehicle_type and r.vehicle_status='active'
    and r.vehicle_verified_at is not null and r.vehicle_capacity_kg>=new.express_weight_kg)
   then raise exception 'verified Express vehicle capacity required'; end if;
   if not qg_private.express_credit_authorized(new.rider_id,new.id,new.express_platform_fee) then raise exception 'rider credit authorization required'; end if;
  end if;
  if exists(select 1 from public.orders o where o.rider_id=new.rider_id and o.id<>new.id
   and o.status in ('rider_assigned','preparing','ready','assigned','picked_up','in_progress')
   and (new.fulfillment_vertical='express' or o.fulfillment_vertical='express'))
  then raise exception 'Express conflicts with active work'; end if;
  if new.fulfillment_vertical='express' and exists(select 1 from public.laundry_rider_jobs
   where rider_id=new.rider_id and status in ('assigned','accepted','arrived','collected'))
  then raise exception 'Express conflicts with laundry work'; end if;
 end if;
 return new;
end $$;
revoke all on function qg_private.guard_express_order_write() from public,anon,authenticated;
drop trigger if exists qg_express_order_write_guard on public.orders;
create trigger qg_express_order_write_guard before insert or update on public.orders
 for each row execute function qg_private.guard_express_order_write();

commit;
