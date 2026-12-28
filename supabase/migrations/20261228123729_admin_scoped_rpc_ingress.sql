-- PostgREST default-deny ingress for managed limited Admin only.
-- Public/ordinary application requests and full Admin retain existing authorities.
create function public.qg_admin_access_self_user() returns jsonb
language plpgsql security definer set search_path='' as $$
declare row_json jsonb;
begin
 perform qg_private.assert_live_session();
 select to_jsonb(u) into row_json from public.users u where u.auth_user_id=auth.uid() and u.status not in ('deleted','suspended');
 return row_json;
end$$;
revoke all on function public.qg_admin_access_self_user() from public,anon,service_role;
grant execute on function public.qg_admin_access_self_user() to authenticated;
create table qg_private.admin_rpc_ingress_allowlist (
 function_oid oid primary key,rpc_name text not null,signature text not null,source_sha256 text not null,
 protected_oid oid,protected_sha256 text
);
alter table qg_private.admin_rpc_ingress_allowlist enable row level security;
revoke all on qg_private.admin_rpc_ingress_allowlist from public,anon,authenticated,service_role;
insert into qg_private.admin_rpc_ingress_allowlist(function_oid,rpc_name,signature,source_sha256)
select p.oid,p.proname,p.oid::regprocedure::text,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and (p.proname in ('qg_admin_access_context','qg_admin_access_self_user') or
 (exists(select 1 from qg_private.admin_access_function_backups b where b.signature=p.oid::regprocedure::text) and p.prosrc like '%admin_require_permission%'));
-- Admit only canonical single-call SQL delegates to guarded private functions.
insert into qg_private.admin_rpc_ingress_allowlist(function_oid,rpc_name,signature,source_sha256,protected_oid,protected_sha256)
select p.oid,p.proname,p.oid::regprocedure::text,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex'),callee.oid,encode(sha256(convert_to(callee.prosrc,'UTF8')),'hex')
from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_language l on l.oid=p.prolang
join pg_proc callee on callee.proargtypes=p.proargtypes join pg_namespace cn on cn.oid=callee.pronamespace
where n.nspname='public' and cn.nspname='qg_private' and l.lanname='sql'
 and exists(select 1 from qg_private.admin_access_function_backups b where b.signature=callee.oid::regprocedure::text)
 and callee.prosrc like '%admin_require_permission%'
 and lower(regexp_replace(p.prosrc,'[[:space:];]','','g')) in (
 'selectqg_private.'||callee.proname||'('||coalesce(array_to_string(p.proargnames[1:p.pronargs],','),'')||')',
 'select*fromqg_private.'||callee.proname||'('||coalesce(array_to_string(p.proargnames[1:p.pronargs],','),'')||')')
on conflict(function_oid) do nothing;
create function public.qg_admin_scoped_pre_request() returns void
language plpgsql security definer set search_path='' as $$
declare actor record;path text;resource text;headers jsonb;request_headers jsonb;
begin
 -- A non-sensitive response marker proves the configured hook actually ran.
 begin headers:=coalesce(nullif(current_setting('response.headers',true),''),'[]')::jsonb;
 exception when others then headers:='[]'::jsonb;end;
 if jsonb_typeof(headers)<>'array' then headers:='[]'::jsonb;end if;
 perform set_config('response.headers',(headers||'[{"X-QueueGo-Access-Guard":"v1"}]'::jsonb)::text,true);
 if auth.uid() is null then return;end if;
 select u.status account_status,m.admin_role,m.status membership_status into actor
 from public.users u left join qg_private.admin_memberships m on m.user_id=u.id
 where u.auth_user_id=auth.uid() and u.role='admin';
 if not found then return;end if;
 if actor.account_status<>'active' or (actor.membership_status is not null and actor.membership_status<>'active') then
  raise exception 'admin access revoked' using errcode='42501';end if;
 if actor.admin_role is distinct from 'limited' then return;end if;
 perform qg_private.assert_live_session();
 begin request_headers:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
 exception when others then raise exception 'invalid API request headers' using errcode='42501';end;
 if coalesce(request_headers->>'accept-profile','public')<>'public' or coalesce(request_headers->>'content-profile','public')<>'public' then
  raise exception 'limited admin RPC schema must be public' using errcode='42501';end if;
 path:=current_setting('request.path',true);
 if path is null or path !~ '^/rpc/[a-z][a-z0-9_]*$' or coalesce(current_setting('request.method',true),'') not in ('GET','HEAD','POST') then
  raise exception 'limited admin must use a permission-checked RPC' using errcode='42501';end if;
 resource:=substr(path,6);
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname=resource and has_function_privilege('authenticated',p.oid,'execute')) then
  raise exception 'unregistered admin RPC' using errcode='42501';end if;
 -- Every callable overload must be registered and unchanged; delegates pin their callee too.
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname=resource and has_function_privilege('authenticated',p.oid,'execute')
  and not exists(select 1 from qg_private.admin_rpc_ingress_allowlist a where a.function_oid=p.oid and a.source_sha256=encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')
   and (a.protected_oid is null or exists(select 1 from pg_proc target where target.oid=a.protected_oid and encode(sha256(convert_to(target.prosrc,'UTF8')),'hex')=a.protected_sha256)))) then
  raise exception 'RPC permission coverage requires review' using errcode='42501';end if;
end$$;
revoke all on function public.qg_admin_scoped_pre_request() from public;
grant execute on function public.qg_admin_scoped_pre_request() to anon,authenticated,service_role;
-- Refuse to overwrite any known configured predecessor rather than dropping its security.
do $configure$
begin
 if exists(select 1 from pg_db_role_setting s,unnest(s.setconfig) v where v like 'pgrst.db_pre_request=%' and v<>'pgrst.db_pre_request=') then
  raise exception 'existing PostgREST pre-request must be explicitly preserved and chained';end if;
 update qg_private.admin_access_prechange_backup set snapshot=snapshot||jsonb_build_object('ingress_authenticator_settings',
  (select to_jsonb(rolconfig) from pg_roles where rolname='authenticator'));
 execute 'alter role authenticator set pgrst.db_pre_request=''public.qg_admin_scoped_pre_request''';
end $configure$;
notify pgrst,'reload config';
