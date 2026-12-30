-- Reviewable audit summaries never return arbitrary before/after payloads or documents.
create function public.qg_admin_audit_page(p_query text default '',p_before_at timestamptz default null,p_before_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 perform qg_private.admin_require_permission('audit.view');
 if length(coalesce(p_query,''))>100 or (p_before_at is null)<>(p_before_id is null) then raise exception 'invalid audit filters';end if;
 with page as(
  select a.id,a.user_id,a.action,a.entity_type,a.entity_id,a.created_at,
   case when a.action in ('admin_access_change','admin_owner_bootstrap') or (a.action like 'admin_account_%' and qg_private.admin_has_permission('accounts.view')) then a.description else null end reason,
   case when a.action='admin_access_change' then jsonb_build_object('before',jsonb_build_object('status',a.metadata#>'{before,status}','role',a.metadata#>'{before,admin_role}','permissions',a.metadata#>'{before,permissions}','version',a.metadata#>'{before,version}'),'after',jsonb_build_object('status',a.metadata#>'{after,status}','role',a.metadata#>'{after,role}','permissions',a.metadata#>'{after,permissions}','version',a.metadata#>'{after,version}'),'reference',a.metadata->'request_id')
    when a.action like 'admin_account_%' and qg_private.admin_has_permission('accounts.view') then jsonb_build_object('before',jsonb_build_object('status',a.metadata#>'{before,status}'),'after',jsonb_build_object('status',a.metadata#>'{after,status}'),'reference',a.metadata->'reference') else null end changes
  from public.audit_logs a
  where (p_before_at is null or (a.created_at,a.id)<(p_before_at,p_before_id))
   and (coalesce(p_query,'')='' or position(lower(p_query) in lower(coalesce(a.action,'')||' '||coalesce(a.entity_type,'')||' '||coalesce(a.entity_id::text,'')||' '||coalesce(a.user_id::text,'')))>0)
  order by a.created_at desc,a.id desc limit 101
 ),shown as(select * from page order by created_at desc,id desc limit 100)
 select jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(x) order by created_at desc,id desc) from shown x),'[]'::jsonb),'more',(select count(*)>100 from page),'summary_only',true) into result;
 return result;
end$$;
revoke all on function public.qg_admin_audit_page(text,timestamptz,uuid) from public,anon;
grant execute on function public.qg_admin_audit_page(text,timestamptz,uuid) to authenticated;
-- Existing counts/notification health remain unchanged. Project only safe aggregate fields.
create function public.qg_admin_system_state() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare counts jsonb;health jsonb;channels jsonb;
begin
 perform qg_private.admin_require_permission('settings.view');
 counts:=public.qg_admin_live_counts();health:=public.qg_admin_notification_health();
 select coalesce(jsonb_agg(jsonb_build_object('channel',x->'channel','status',x->'status','n',x->'n','due',x->'due','oldest',x->'oldest')),'[]'::jsonb) into channels from jsonb_array_elements(coalesce(health->'channels','[]'::jsonb)) x;
 return jsonb_build_object('counts',jsonb_build_object('orders',counts->'orders','riders_online',counts->'riders_online','shops_open',counts->'shops_open'),'health',jsonb_build_object('channels',channels),'as_of',now());
end$$;
revoke all on function public.qg_admin_system_state() from public,anon;
grant execute on function public.qg_admin_system_state() to authenticated;
insert into qg_private.admin_rpc_ingress_allowlist(function_oid,rpc_name,signature,source_sha256)
select p.oid,p.proname,p.oid::regprocedure::text,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') from pg_proc p where p.oid in ('public.qg_admin_audit_page(text,timestamptz,uuid)'::regprocedure,'public.qg_admin_system_state()'::regprocedure);
