-- Retire scoped endpoints without deleting the review registry or changing full Admin RPCs.
alter table qg_private.admin_rpc_ingress_allowlist add column is_retired boolean not null default false;
do $retire$
declare definition text;needle text:='where a.function_oid=p.oid and a.source_sha256=';
begin
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 update qg_private.admin_access_state set scoped_enforcement_ready=false,updated_at=now() where singleton;
 select pg_get_functiondef('public.qg_admin_scoped_pre_request()'::regprocedure) into definition;
 if (length(definition)-length(replace(definition,needle,'')))/length(needle)<>1 then raise exception 'unexpected ingress source; review before retirement';end if;
 update qg_private.admin_access_prechange_backup set snapshot=snapshot||jsonb_build_object('support_retirement_pre_request',definition,'support_retirement_original_flags',
 (select jsonb_agg(jsonb_build_object('signature',signature,'source_sha256',source_sha256,'is_retired',is_retired)) from qg_private.admin_rpc_ingress_allowlist where rpc_name in ('qg_admin_ticket_action','qg_admin_ugc_report_action','qg_admin_ugc_reports_page')));
 execute replace(definition,needle,'where a.function_oid=p.oid and not a.is_retired and a.source_sha256=');
 update qg_private.admin_rpc_ingress_allowlist set is_retired=true where rpc_name in ('qg_admin_ticket_action','qg_admin_ugc_report_action','qg_admin_ugc_reports_page');
end $retire$;
