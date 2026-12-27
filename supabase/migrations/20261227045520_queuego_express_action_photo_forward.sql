-- Stage Express Rider action and evidence through the existing idempotency receipt.
-- The fulfillment check still excludes Express until dispatch and cash guards are composed.
begin;
set local lock_timeout='5s';
do $preflight$ begin
 if to_regprocedure('qg_private.express_order_action(uuid,text)') is not null
 or to_regprocedure('public.qg_express_pickup_with_photo(uuid,uuid,text,double precision,double precision)') is not null
 or to_regprocedure('public.qg_express_complete_with_photo(uuid,uuid,text,double precision,double precision)') is not null
 then raise exception 'Express action preflight differs from reviewed Production'; end if;
end $preflight$;
create or replace function qg_private.express_order_action(p_order_id uuid,p_action text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_rider uuid;v_user uuid;v_user_status text;v_rider_status text;o public.orders%rowtype;
 v_action text:=lower(trim(coalesce(p_action,'')));v_next text;
begin
 select r.id,r.user_id,u.status,r.status into v_rider,v_user,v_user_status,v_rider_status
 from public.rider_profiles r join public.users u on u.id=r.user_id
 where u.auth_user_id=auth.uid() and u.role='rider';
 if v_rider is null then raise exception 'rider required'; end if;
 select * into o from public.orders where id=p_order_id and rider_id=v_rider and fulfillment_vertical='express' for update;
 if not found then raise exception 'assigned Express order required'; end if;
 if o.status='completed' then return jsonb_build_object('status','completed','fare',o.total_amount); end if;
 if (v_user_status<>'active' or v_rider_status<>'active') and o.status not in ('picked_up','in_progress')
 then raise exception 'active rider required before parcel custody'; end if;
 if v_action='arrive_pickup' and o.status='rider_assigned' then
  update public.orders set rider_arrived_shop_at=coalesce(rider_arrived_shop_at,now()),updated_at=now() where id=o.id;
  update public.deliveries set status='at_shop',updated_at=now() where order_id=o.id;
 elsif v_action='pickup' and o.status='rider_assigned' and o.rider_arrived_shop_at is not null then
  if not exists(select 1 from public.qg_pickup_proofs p where p.order_id=o.id and p.rider_id=v_rider and p.photo_path is not null)
  then raise exception 'pickup photo required'; end if;
  update public.orders set status='picked_up',picked_up_at=coalesce(picked_up_at,now()),updated_at=now() where id=o.id;
  update public.deliveries set status='picked_up',updated_at=now() where order_id=o.id;
 elsif v_action='start_transit' and o.status='picked_up' then
  update public.orders set status='in_progress',delivering_at=coalesce(delivering_at,now()),updated_at=now() where id=o.id;
  update public.deliveries set status='delivering',updated_at=now() where order_id=o.id;
 elsif v_action='arrive_dropoff' and o.status='in_progress' then
  update public.orders set rider_arrived_customer_at=coalesce(rider_arrived_customer_at,now()),updated_at=now() where id=o.id;
  update public.deliveries set status='arrived',updated_at=now() where order_id=o.id;
 elsif v_action='complete' and o.status='in_progress' and o.rider_arrived_customer_at is not null then
  if not exists(select 1 from public.qg_delivery_proofs p where p.order_id=o.id and p.rider_id=v_rider and p.photo_path is not null)
  then raise exception 'delivery photo required'; end if;
  update public.orders set status='completed',completed_at=coalesce(completed_at,now()),updated_at=now() where id=o.id;
  update public.deliveries set status='delivered',delivered_at=coalesce(delivered_at,now()),updated_at=now() where order_id=o.id;
  -- The cash guard permits Rider capture only after the assigned order is completed.
  -- Keep all three writes in this transaction so a rejected capture rolls them back.
  update public.payments set status='paid',paid_at=coalesce(paid_at,now()),updated_at=now()
   where order_id=o.id and payment_method='cash' and status='pending';
  if not found and not exists(select 1 from public.payments where order_id=o.id and payment_method='cash' and status='paid')
  then raise exception 'cash payment record required'; end if;
 else
  raise exception 'Express stage changed';
 end if;
 select status into v_next from public.orders where id=o.id;
 insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
 values(v_user,'express_order_action','order',o.id,v_action,jsonb_build_object('status',v_next));
 return jsonb_build_object('status',v_next,'fare',o.total_amount);
end $$;
revoke all on function qg_private.express_order_action(uuid,text) from public,anon,authenticated;

create or replace function public.qg_express_pickup_with_photo(
 p_request_id uuid,p_order_id uuid,p_photo_path text,p_lat double precision default null,p_lng double precision default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_rider uuid;v_result jsonb;
begin
 select r.id into v_rider from public.rider_profiles r join public.users u on u.id=r.user_id
 where u.auth_user_id=auth.uid() and u.role='rider';
 if v_rider is null then raise exception 'rider required'; end if;
 if p_photo_path is null or p_photo_path !~ ('^'||auth.uid()::text||'/[a-zA-Z0-9_-]+[.](jpg|jpeg|png|webp)$')
  or not exists(select 1 from storage.objects where bucket_id='qg-evidence' and name=p_photo_path)
 then raise exception 'valid pickup photo required'; end if;
 insert into public.qg_pickup_proofs(order_id,rider_id,gps_lat,gps_lng,photo_path)
 values(p_order_id,v_rider,p_lat,p_lng,p_photo_path)
 on conflict(order_id) do update set gps_lat=excluded.gps_lat,gps_lng=excluded.gps_lng,photo_path=excluded.photo_path
 where public.qg_pickup_proofs.rider_id=excluded.rider_id;
 select public.qg_rider_action_once(p_request_id,'express',
  jsonb_build_object('p_order_id',p_order_id,'p_action','pickup','photo_path',p_photo_path)) into v_result;
 return v_result;
end $$;
revoke all on function public.qg_express_pickup_with_photo(uuid,uuid,text,double precision,double precision) from public,anon;
grant execute on function public.qg_express_pickup_with_photo(uuid,uuid,text,double precision,double precision) to authenticated;

create or replace function public.qg_express_complete_with_photo(
 p_request_id uuid,p_order_id uuid,p_photo_path text,p_lat double precision default null,p_lng double precision default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_rider uuid;v_result jsonb;
begin
 select r.id into v_rider from public.rider_profiles r join public.users u on u.id=r.user_id
 where u.auth_user_id=auth.uid() and u.role='rider';
 if v_rider is null then raise exception 'rider required'; end if;
 if p_photo_path is null or p_photo_path !~ ('^'||auth.uid()::text||'/[a-zA-Z0-9_-]+[.](jpg|jpeg|png|webp)$')
  or not exists(select 1 from storage.objects where bucket_id='qg-evidence' and name=p_photo_path)
 then raise exception 'valid delivery photo required'; end if;
 insert into public.qg_delivery_proofs(order_id,rider_id,gps_lat,gps_lng,photo_path,extra_photo_path,otp_verified,verified_at)
 values(p_order_id,v_rider,p_lat,p_lng,p_photo_path,null,false,now())
 on conflict(order_id) do update set gps_lat=excluded.gps_lat,gps_lng=excluded.gps_lng,photo_path=excluded.photo_path,
  extra_photo_path=null,otp_verified=false,verified_at=now()
 where public.qg_delivery_proofs.rider_id=excluded.rider_id;
 select public.qg_rider_action_once(p_request_id,'express',
  jsonb_build_object('p_order_id',p_order_id,'p_action','complete','photo_path',p_photo_path)) into v_result;
 return v_result;
end $$;
revoke all on function public.qg_express_complete_with_photo(uuid,uuid,text,double precision,double precision) from public,anon;
grant execute on function public.qg_express_complete_with_photo(uuid,uuid,text,double precision,double precision) to authenticated;

commit;
