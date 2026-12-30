-- Curated support workspace; no arbitrary evidence paths or raw table reads.
create function public.qg_admin_support_page(p_kind text,p_status text default '',p_query text default '',p_before_at timestamptz default null,p_before_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 perform qg_private.admin_require_permission('support.view');
 if p_kind is null or p_kind not in ('ticket','ugc') or length(coalesce(p_query,''))>100 or length(coalesce(p_status,''))>30 or (p_before_at is null)<>(p_before_id is null) then raise exception 'invalid support filters';end if;
 with source as (
 select t.id,t.user_id,null::uuid target_user_id,coalesce(t.order_id,t.original_order_id) order_id,t.category,t.details,t.status,t.admin_id,t.admin_note,t.created_at,t.updated_at,null::text content_text,(t.evidence_path is not null) evidence_available
 from public.qg_support_tickets t where p_kind='ticket'
 union all
 select r.id,r.reporter_user_id,r.reported_user_id,r.order_id,r.reason,r.details,r.status,r.admin_id,r.admin_note,r.created_at,r.updated_at,
 case when left(r.content_snapshot,7)='__IMG__' then null else left(r.content_snapshot,4000) end,(left(r.content_snapshot,7)='__IMG__')
 from public.qg_ugc_reports r where p_kind='ugc'
 ),page as(select * from source s where (coalesce(p_status,'')='' or s.status=p_status) and (p_before_at is null or (s.created_at,s.id)<(p_before_at,p_before_id))
 and (coalesce(p_query,'')='' or position(lower(p_query) in lower(coalesce(s.category,'')||' '||coalesce(s.details,'')||' '||s.id::text||' '||coalesce(s.user_id::text,'')||' '||coalesce(s.order_id::text,'')))>0)
 order by created_at desc,id desc limit 101),shown as(select * from page order by created_at desc,id desc limit 100)
 select jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(x) order by created_at desc,id desc) from shown x),'[]'::jsonb),'more',(select count(*)>100 from page),'evidence_restricted',true) into result;
 return result;
end$$;
revoke all on function public.qg_admin_support_page(text,text,text,timestamptz,uuid) from public,anon;
grant execute on function public.qg_admin_support_page(text,text,text,timestamptz,uuid) to authenticated;
-- CAS and duplicate-reference protection around original business commands.
create function public.qg_admin_support_action(p_request_id uuid,p_kind text,p_target_id uuid,p_status text,p_expected_status text,p_expected_updated_at timestamptz,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor_id uuid;old_status text;old_at timestamptz;payload jsonb;previous qg_private.admin_access_requests;result jsonb;
begin
 perform qg_private.admin_require_permission('support.edit');
 if p_request_id is null or p_target_id is null or p_kind is null or p_kind not in ('ticket','ugc') or p_expected_status is null or p_expected_updated_at is null or length(btrim(coalesce(p_reason,'')))<3 or length(p_reason)>1000 then raise exception 'target, expected state, reference and reason required';end if;
 if (p_kind='ticket' and (p_status is null or p_status not in ('OPEN','IN_REVIEW','WAITING_USER','RESOLVED','REJECTED','CLOSED'))) or (p_kind='ugc' and (p_status is null or p_status not in ('under_review','resolved','dismissed'))) then raise exception 'invalid support status';end if;
 select id into strict actor_id from public.users where auth_user_id=auth.uid() and role='admin' and status='active';
 payload:=jsonb_build_object('command','support_status','kind',p_kind,'target',p_target_id,'status',p_status,'expected_status',p_expected_status,'expected_updated_at',p_expected_updated_at,'reason',btrim(p_reason));
 perform pg_advisory_xact_lock(hashtextextended('queuego-support-request:'||p_request_id::text,0));
 select * into previous from qg_private.admin_access_requests where request_id=p_request_id;
 if found then if previous.actor_id<>actor_id or previous.payload<>payload then raise exception 'request reference already used for another command';end if;return previous.result;end if;
 if p_kind='ticket' then select status,updated_at into old_status,old_at from public.qg_support_tickets where id=p_target_id for update;
 else select status,updated_at into old_status,old_at from public.qg_ugc_reports where id=p_target_id for update;end if;
 if not found then raise exception 'support item unavailable';end if;
 if old_status<>p_expected_status or old_at is distinct from p_expected_updated_at then raise exception 'support item changed; reload before saving' using errcode='40001';end if;
 if old_status=p_status then raise exception 'no status change';end if;
 if p_kind='ticket' then perform public.qg_admin_ticket_action(p_target_id,p_status,btrim(p_reason),null);
 else perform public.qg_admin_ugc_report_action(p_target_id,p_status,btrim(p_reason));end if;
 result:=jsonb_build_object('id',p_target_id,'kind',p_kind,'status',p_status,'request_id',p_request_id);
 insert into public.audit_logs(user_id,action,entity_type,entity_id,description,metadata) values(actor_id,'admin_support_status',case when p_kind='ticket' then 'support_ticket' else 'ugc_report' end,p_target_id,btrim(p_reason),jsonb_build_object('reference',p_request_id,'before',jsonb_build_object('status',old_status),'after',result));
 insert into qg_private.admin_access_requests(request_id,actor_id,payload,result) values(p_request_id,actor_id,payload,result);
 return result;
end$$;
revoke all on function public.qg_admin_support_action(uuid,text,uuid,text,text,timestamptz,text) from public,anon;
grant execute on function public.qg_admin_support_action(uuid,text,uuid,text,text,timestamptz,text) to authenticated;
-- Legacy/full callers retain existing functions; scoped external callers must use the CAS wrapper.
update qg_private.admin_access_prechange_backup set snapshot=snapshot||jsonb_build_object('support_legacy_ingress',
 (select jsonb_agg(to_jsonb(a)) from qg_private.admin_rpc_ingress_allowlist a where rpc_name in ('qg_admin_ticket_action','qg_admin_ugc_report_action','qg_admin_ugc_reports_page')));
-- Retirement of the three legacy scoped ingress entries is staged separately; enrollment stays disabled.
insert into qg_private.admin_rpc_ingress_allowlist(function_oid,rpc_name,signature,source_sha256)
select p.oid,p.proname,p.oid::regprocedure::text,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') from pg_proc p where p.oid in ('public.qg_admin_support_page(text,text,text,timestamptz,uuid)'::regprocedure,'public.qg_admin_support_action(uuid,text,uuid,text,text,timestamptz,text)'::regprocedure);
create policy qg_admin_support_audit_server_only on public.audit_logs as restrictive for insert to authenticated with check(action<>'admin_support_status');
