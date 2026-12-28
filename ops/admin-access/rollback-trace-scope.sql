-- Restore pre-redaction trace only after all limited Admin base roles are withdrawn.
do $$declare definition text;begin
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 if exists(select 1 from qg_private.admin_memberships m join public.users u on u.id=m.user_id where m.admin_role='limited' and u.role='admin') then raise exception 'cannot remove trace scope while a limited administrator exists';end if;
 update qg_private.admin_access_state set scoped_enforcement_ready=false,updated_at=now() where singleton;
 select b.definition into strict definition from qg_private.admin_trace_scope_backup b where signature='public.qg_admin_order_trace(uuid)';
 execute definition;
 update qg_private.admin_rpc_ingress_allowlist a set source_sha256=encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') from pg_proc p where p.oid=a.function_oid and p.oid='public.qg_admin_order_trace(uuid)'::regprocedure;
end$$;
