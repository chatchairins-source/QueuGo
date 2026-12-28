-- Explicit account directory. No Auth identity, document paths or free-form metadata.
create function public.qg_admin_accounts_page(p_role text default 'all',p_status text default 'all',p_query text default '',p_after_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;query text:=btrim(coalesce(p_query,''));
begin
 perform qg_private.admin_require_permission('accounts.view');
 if p_role is null or p_role not in ('all','customer','shop','rider') or p_status is null or p_status not in ('all','active','pending','suspended','rejected','deleted','pending_approval') or length(query)>100 then raise exception 'invalid account directory filters';end if;
 with page as (
  select u.id,u.role,u.name,u.phone,u.status,u.updated_at,u.created_at,
   s.id shop_id,s.shop_name,s.status shop_status,s.onboarding_status,s.archived_at,s.latitude shop_latitude,s.longitude shop_longitude,
   r.id rider_id,r.status rider_status,r.vehicle_type,r.vehicle_plate,
   case when r.metadata->>'online'='true' then true else false end rider_online
  from public.users u
  left join lateral(select p.id,p.shop_name,p.status,p.onboarding_status,p.archived_at,p.latitude,p.longitude from public.shop_profiles p where p.user_id=u.id order by (p.archived_at is not null),p.created_at desc,p.id desc limit 1)s on u.role='shop'
  left join lateral(select p.id,p.status,p.vehicle_type,p.vehicle_plate,p.metadata from public.rider_profiles p where p.user_id=u.id order by p.created_at desc,p.id desc limit 1)r on u.role='rider'
  where u.role in ('customer','shop','rider') and (p_role='all' or u.role=p_role)
   and (p_after_id is null or u.id>p_after_id)
   and (p_status='all' or u.status=p_status or (p_status='pending_approval' and ((u.role='shop' and s.onboarding_status='pending_approval' and s.archived_at is null) or (u.role='rider' and u.status='pending'))))
   and (query='' or position(lower(query) in lower(coalesce(u.name,'')))>0 or position(query in coalesce(u.phone,''))>0 or position(lower(query) in lower(coalesce(s.shop_name,'')))>0 or u.id::text=query)
  order by u.id limit 101
 ),shown as(select * from page order by id limit 100)
 select jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(x) order by id) from shown x),'[]'::jsonb),'more',(select count(*)>100 from page)) into result;
 return result;
end$$;
revoke all on function public.qg_admin_accounts_page(text,text,text,uuid) from public,anon;
grant execute on function public.qg_admin_accounts_page(text,text,text,uuid) to authenticated;
-- Centralize the existing Admin status transition, retaining every existing users trigger.
create function public.qg_admin_account_action(p_request_id uuid,p_target_id uuid,p_action text,p_expected_status text,p_expected_updated_at timestamptz,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor_id uuid;target public.users;request_payload jsonb;previous qg_private.admin_access_requests;next_status text;result jsonb;
begin
 if p_action is null or p_action not in ('approve','reject','suspend','restore') then raise exception 'unknown account action';end if;
 perform qg_private.admin_require_permission('accounts.'||case when p_action='restore' then 'suspend' else p_action end);
 if p_request_id is null or p_target_id is null or p_expected_status is null or p_expected_updated_at is null or length(btrim(coalesce(p_reason,'')))<3 or length(p_reason)>500 then raise exception 'account, expected state, reference and reason required';end if;
 select id into strict actor_id from public.users where auth_user_id=auth.uid() and role='admin' and status='active';
 request_payload:=jsonb_build_object('command','account_status','target',p_target_id,'action',p_action,'expected_status',p_expected_status,'expected_updated_at',p_expected_updated_at,'reason',btrim(p_reason));
 perform pg_advisory_xact_lock(hashtextextended('queuego-account-action:'||p_target_id::text,0));
 select * into previous from qg_private.admin_access_requests where request_id=p_request_id;
 if found then
  if previous.actor_id<>actor_id or previous.payload<>request_payload then raise exception 'request reference already used for another command';end if;
  return previous.result;
 end if;
 select * into target from public.users where id=p_target_id for update;
 if not found or target.role not in ('customer','shop','rider') or target.id=actor_id then raise exception 'manageable existing account required';end if;
 if target.status<>p_expected_status or target.updated_at is distinct from p_expected_updated_at then raise exception 'account changed; reload before saving' using errcode='40001';end if;
 if target.role='shop' and p_action in ('approve','reject') then raise exception 'use the existing Merchant application review command';end if;
 if p_action='approve' and target.status in ('pending','rejected') then next_status:='active';
 elsif p_action='reject' and target.status='pending' then next_status:='rejected';
 elsif p_action='suspend' and target.status='active' then next_status:='suspended';
 elsif p_action='restore' and target.status='suspended' then next_status:='active';
 else raise exception 'account action not allowed from current state';end if;
 update public.users set status=next_status,updated_at=clock_timestamp(),
  suspension_reason=case when p_action='suspend' then btrim(p_reason) else suspension_reason end,
  metadata=case when p_action='reject' then metadata||jsonb_build_object('rejectedReason',btrim(p_reason),'rejectedBy',actor_id,'rejectedAt',floor(extract(epoch from clock_timestamp())*1000)) else metadata end
 where id=target.id;
 result:=jsonb_build_object('user_id',target.id,'status',next_status,'updated_at',(select updated_at from public.users where id=target.id),'request_id',p_request_id);
 -- Existing row-change audit remains. This separate command event supplies its reason/reference.
 insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
 values(actor_id,'admin_account_'||p_action,'users',target.id,btrim(p_reason),jsonb_build_object('reference',p_request_id,'before',jsonb_build_object('status',target.status,'updated_at',target.updated_at),'after',result));
 insert into qg_private.admin_access_requests(request_id,actor_id,payload,result) values(p_request_id,actor_id,request_payload,result);
 return result;
end$$;
revoke all on function public.qg_admin_account_action(uuid,uuid,text,text,timestamptz,text) from public,anon;
grant execute on function public.qg_admin_account_action(uuid,uuid,text,text,timestamptz,text) to authenticated;
insert into qg_private.admin_rpc_ingress_allowlist(function_oid,rpc_name,signature,source_sha256)
select p.oid,p.proname,p.oid::regprocedure::text,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') from pg_proc p where p.oid in ('public.qg_admin_accounts_page(text,text,text,uuid)'::regprocedure,'public.qg_admin_account_action(uuid,uuid,text,text,timestamptz,text)'::regprocedure);
