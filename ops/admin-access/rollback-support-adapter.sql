-- If retiring ingress was applied, run rollback-support-ingress-retirement.sql first.
-- Remove this scoped adapter only, after withdrawing all limited base Admins.
do $$begin
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 if exists(select 1 from qg_private.admin_memberships m join public.users u on u.id=m.user_id where m.admin_role='limited' and u.role='admin') then raise exception 'withdraw limited Admin roles before rollback';end if;
 update qg_private.admin_access_state set scoped_enforcement_ready=false,updated_at=now() where singleton;
 insert into qg_private.admin_rpc_ingress_allowlist(function_oid,rpc_name,signature,source_sha256)
 select p.oid,p.proname,p.oid::regprocedure::text,x->>'source_sha256'
 from qg_private.admin_access_prechange_backup b cross join lateral jsonb_array_elements(b.snapshot->'support_legacy_ingress') x
 join pg_proc p on p.oid=to_regprocedure(x->>'signature')
 where encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=x->>'source_sha256'
 on conflict(function_oid) do nothing;
end$$;
drop policy qg_admin_support_audit_server_only on public.audit_logs;
delete from qg_private.admin_rpc_ingress_allowlist where rpc_name in ('qg_admin_support_page','qg_admin_support_action');
drop function public.qg_admin_support_page(text,text,text,timestamptz,uuid);
drop function public.qg_admin_support_action(uuid,text,uuid,text,text,timestamptz,text);
-- Preserve every support item, original business RPC, audit event and request reference.
