create table qg_private.admin_access_prechange_backup as
 select now() captured_at,jsonb_build_object(
 'users',(select jsonb_agg(jsonb_build_object('id',id,'auth_user_id',auth_user_id,'role',role,'status',status)) from public.users),
 'triggers',(select jsonb_agg(pg_get_triggerdef(oid)) from pg_trigger where tgrelid='public.users'::regclass and not tgisinternal)) snapshot;
alter table qg_private.admin_access_prechange_backup enable row level security;
revoke all on qg_private.admin_access_prechange_backup from public,anon,authenticated,service_role;
-- Additive access registry. Does not appoint an owner or elevate a real account.
create table qg_private.admin_access_state (
 singleton boolean primary key default true check(singleton),
 scoped_enforcement_ready boolean not null default false,
 updated_at timestamptz not null default now()
);
insert into qg_private.admin_access_state(singleton) values(true);
create table qg_private.admin_memberships (
 user_id uuid primary key references public.users(id) on delete restrict,
 admin_role text not null check(admin_role in ('owner','administrator','limited')),
 status text not null check(status in ('active','suspended','revoked')),
 permissions text[] not null default '{}',
 version bigint not null default 1,
 original_role text not null,
 updated_at timestamptz not null default now(),
 updated_by uuid references public.users(id) on delete restrict,
 check(admin_role='limited' or cardinality(permissions)=0)
);
create table qg_private.admin_access_requests (
 request_id uuid primary key,
 actor_id uuid not null,
 payload jsonb not null,
 result jsonb not null,
 created_at timestamptz not null default now()
);
alter table qg_private.admin_access_state enable row level security;
alter table qg_private.admin_memberships enable row level security;
alter table qg_private.admin_access_requests enable row level security;
revoke all on qg_private.admin_access_state,qg_private.admin_memberships,qg_private.admin_access_requests from public,anon,authenticated,service_role;

create function qg_private.admin_permission_catalog() returns jsonb
language sql immutable set search_path='' as $$
 select '{"accounts":["view","edit","approve","reject","suspend"],"documents":["view","approve","reject"],"orders":["view","cancel","delete"],"dispatch":["view","edit"],"credit":["view","grant"],"pricing":["view","edit"],"reports":["view","export"],"content":["view","edit","approve","reject","broadcast"],"support":["view","edit"],"audit":["view"],"settings":["view","edit"],"administrators":["view","manage"]}'::jsonb
$$;
create function qg_private.admin_is_owner() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from qg_private.admin_memberships m join public.users u on u.id=m.user_id
 where u.auth_user_id=auth.uid() and u.role='admin' and u.status='active' and m.admin_role='owner' and m.status='active')
$$;
create function qg_private.admin_has_permission(p_permission text) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.users u left join qg_private.admin_memberships m on m.user_id=u.id
 where u.auth_user_id=auth.uid() and u.role='admin' and u.status='active' and
 ((m.user_id is null and p_permission not like 'administrators.%') or
 (m.status='active' and (m.admin_role='owner' or (m.admin_role='administrator' and p_permission not like 'administrators.%')
 or (m.admin_role='limited' and p_permission=any(m.permissions))))))
$$;
create function public.qg_admin_access_context() returns jsonb
language plpgsql security definer set search_path='' as $$
declare u public.users; m qg_private.admin_memberships;
begin
 perform qg_private.assert_live_session();
 select * into u from public.users where auth_user_id=auth.uid();
 if u.role is distinct from 'admin' or u.status is distinct from 'active' then raise exception 'active admin required' using errcode='42501';end if;
 select * into m from qg_private.admin_memberships where user_id=u.id;
 return jsonb_build_object('user_id',u.id,'role',coalesce(m.admin_role,'legacy'),'status',coalesce(m.status,'active'),
 'permissions',coalesce(m.permissions,'{}'::text[]),'can_manage',qg_private.admin_is_owner(),
 'owner_configured',exists(select 1 from qg_private.admin_memberships where admin_role='owner' and status='active'),
 'scoped_enforcement_ready',(select scoped_enforcement_ready from qg_private.admin_access_state where singleton),
 'catalog',qg_private.admin_permission_catalog());
end$$;
create function public.qg_admin_access_list(p_query text default '',p_status text default 'all',p_offset integer default 0)
returns jsonb language plpgsql security definer set search_path='' as $$
declare rows jsonb;
begin
 perform public.qg_admin_access_context();
 if length(coalesce(p_query,''))>100 or p_offset<0 or p_offset>100000 or p_status not in ('all','active','suspended','revoked') then raise exception 'invalid filters';end if;
 if exists(select 1 from qg_private.admin_memberships m join public.users u on u.id=m.user_id where u.auth_user_id=auth.uid() and m.admin_role<>'owner') then raise exception 'owner required' using errcode='42501';end if;
 select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into rows from (
 select u.id,u.name,u.phone,u.status account_status,coalesce(m.admin_role,'legacy') admin_role,
 coalesce(m.status,case when u.status='active' then 'active' else 'suspended' end) status,
 coalesce(m.permissions,'{}'::text[]) permissions,coalesce(m.version,0) version,m.updated_at
 from public.users u left join qg_private.admin_memberships m on m.user_id=u.id
 where (u.role='admin' or m.user_id is not null)
 and (coalesce(p_query,'')='' or position(lower(p_query) in lower(coalesce(u.name,'')||' '||coalesce(u.phone,'')))>0 or u.id::text=p_query)
 and (p_status='all' or coalesce(m.status,case when u.status='active' then 'active' else 'suspended' end)=p_status)
 order by u.id limit 51 offset p_offset) x;
 return jsonb_build_object('items',rows,'offset',p_offset,'more',jsonb_array_length(rows)>50);
end$$;
create function public.qg_admin_access_candidates(p_query text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare rows jsonb;
begin
 perform qg_private.assert_live_session();
 if not qg_private.admin_is_owner() then raise exception 'owner required' using errcode='42501';end if;
 if length(trim(coalesce(p_query,'')))<3 or length(p_query)>100 then raise exception 'search requires 3..100 characters';end if;
 select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into rows from (
 select id,name,phone,role,status from public.users where status='active' and role<>'admin'
 and (position(lower(p_query) in lower(coalesce(name,'')||' '||coalesce(phone,'')))>0 or id::text=p_query)
 order by id limit 51) x;
 return jsonb_build_object('items',rows,'more',jsonb_array_length(rows)>50);
end$$;
create function public.qg_admin_access_save(p_request_id uuid,p_target_id uuid,p_role text,p_status text,p_permissions text[],p_expected_version bigint,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;old_m qg_private.admin_memberships;target public.users;payload jsonb;previous qg_private.admin_access_requests;result jsonb;key text;part text;action text;old_json jsonb;
begin
 perform qg_private.assert_live_session();
 if not qg_private.admin_is_owner() then raise exception 'owner required' using errcode='42501';end if;
 select id into actor from public.users where auth_user_id=auth.uid();
 if p_request_id is null or p_target_id is null or p_role not in ('administrator','limited') or p_status not in ('active','suspended','revoked')
 or p_permissions is null or p_expected_version is null or p_expected_version<0 or length(trim(coalesce(p_reason,'')))<3 or length(p_reason)>500 then raise exception 'invalid admin change';end if;
 payload:=jsonb_build_object('target',p_target_id,'role',p_role,'status',p_status,'permissions',p_permissions,'version',p_expected_version,'reason',trim(p_reason));
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 select * into previous from qg_private.admin_access_requests where request_id=p_request_id;
 if found then
  if previous.actor_id<>actor or previous.payload<>payload then raise exception 'request reference reused';end if;
  return previous.result;
 end if;
 select * into target from public.users where id=p_target_id for update;
 if not found or target.status<>'active' then raise exception 'active existing account required';end if;
 select * into old_m from qg_private.admin_memberships where user_id=p_target_id for update;
 if coalesce(old_m.version,0)<>p_expected_version then raise exception 'permissions changed; reload before saving' using errcode='40001';end if;
 if target.id=actor or old_m.admin_role='owner' then raise exception 'owner/self changes require separate verified owner process' using errcode='42501';end if;
 if old_m.user_id is null and target.role='admin' then raise exception 'legacy admin requires verified enrollment';end if;
 if p_role='limited' and not (select scoped_enforcement_ready from qg_private.admin_access_state where singleton) then
 raise exception 'limited admin activation blocked until legacy RPC/RLS/Storage/Edge permission enforcement is verified' using errcode='42501';end if;
 if p_role<>'limited' and cardinality(p_permissions)>0 then raise exception 'full administrator does not use custom permission list';end if;
 if cardinality(p_permissions)>100 or cardinality(p_permissions)<>(select count(distinct x) from unnest(p_permissions) x) then raise exception 'invalid permission list';end if;
 foreach key in array p_permissions loop
  part:=split_part(key,'.',1);action:=split_part(key,'.',2);
  if key is null or key like 'administrators.%' or not coalesce((qg_private.admin_permission_catalog()->part)?action,false) or key<>part||'.'||action then raise exception 'unknown or non-delegable permission';end if;
 end loop;
 old_json:=case when old_m.user_id is null then null else to_jsonb(old_m) end;
 insert into qg_private.admin_memberships(user_id,admin_role,status,permissions,original_role,updated_by)
 values(p_target_id,p_role,p_status,p_permissions,coalesce(old_m.original_role,target.role),actor)
 on conflict(user_id) do update set admin_role=excluded.admin_role,status=excluded.status,permissions=excluded.permissions,
 version=admin_memberships.version+1,updated_at=now(),updated_by=actor;
 update public.users set role=case when p_status='active' then 'admin' else coalesce(old_m.original_role,target.role) end where id=p_target_id;
 select jsonb_build_object('user_id',user_id,'role',admin_role,'status',status,'permissions',permissions,'version',version) into result from qg_private.admin_memberships where user_id=p_target_id;
 insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
 values(actor,'admin_access_change','users',p_target_id,trim(p_reason),jsonb_build_object('before',old_json,'after',result,'request_id',p_request_id));
 insert into qg_private.admin_access_requests(request_id,actor_id,payload,result) values(p_request_id,actor,payload,result);
 return result;
end$$;
-- New owner membership must be configured only after the owner identifies the exact account.
-- This trigger protects enrolled owners even from legacy direct users-table mutations.
create function qg_private.guard_admin_owner_account() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is not null then
  if tg_op='DELETE' then
   if old.role='admin' and not qg_private.admin_is_owner() then raise exception 'owner required for admin deletion' using errcode='42501';end if;
  elsif ((new.role is distinct from old.role and (new.role='admin' or old.role='admin')) or (old.role='admin' and (new.status is distinct from old.status or new.auth_user_id is distinct from old.auth_user_id))) and not qg_private.admin_is_owner() then
   raise exception 'owner required for admin privilege change' using errcode='42501';
  end if;
 end if;
 if exists(select 1 from qg_private.admin_memberships where user_id=old.id and admin_role='owner' and status='active') then
  if tg_op='DELETE' then raise exception 'owner account deletion forbidden' using errcode='42501';end if;
  if new.role is distinct from old.role or new.status is distinct from old.status or new.auth_user_id is distinct from old.auth_user_id then
   raise exception 'owner identity/status change requires verified owner process' using errcode='42501';end if;
 end if;
 return case when tg_op='DELETE' then old else new end;
end$$;
create trigger qg_guard_admin_owner_account before update or delete on public.users for each row execute function qg_private.guard_admin_owner_account();
revoke all on function qg_private.admin_permission_catalog(),qg_private.admin_is_owner(),qg_private.admin_has_permission(text),qg_private.guard_admin_owner_account() from public,anon,authenticated,service_role;
revoke all on function public.qg_admin_access_context(),public.qg_admin_access_list(text,text,integer),public.qg_admin_access_candidates(text),public.qg_admin_access_save(uuid,uuid,text,text,text[],bigint,text) from public,anon,service_role;
grant execute on function public.qg_admin_access_context(),public.qg_admin_access_list(text,text,integer),public.qg_admin_access_candidates(text),public.qg_admin_access_save(uuid,uuid,text,text,text[],bigint,text) to authenticated;

create function qg_private.admin_bootstrap_owner(p_user_id uuid,p_evidence text) returns void
language plpgsql security definer set search_path='' as $$
declare u public.users;
begin
 if length(trim(coalesce(p_evidence,'')))<10 then raise exception 'explicit owner identity evidence required';end if;
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 if exists(select 1 from qg_private.admin_memberships where admin_role='owner') then raise exception 'owner already configured';end if;
 select * into u from public.users where id=p_user_id for update;
 if not found or u.role<>'admin' or u.status<>'active' or u.auth_user_id is null then raise exception 'identified active legacy admin required';end if;
 insert into qg_private.admin_memberships(user_id,admin_role,status,original_role) values(u.id,'owner','active',u.role);
 insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata)
 values(null,'admin_owner_bootstrap','users',u.id,p_evidence,jsonb_build_object('actor_kind','authorized_maintenance','identity_evidence',p_evidence));
end$$;
revoke all on function qg_private.admin_bootstrap_owner(uuid,text) from public,anon,authenticated,service_role;
