-- Emergency rollback of these additions only. Existing audit rows and immutable-history rules remain.
do $$begin
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 if exists(select 1 from qg_private.admin_memberships m join public.users u on u.id=m.user_id where m.admin_role='limited' and u.role='admin') then raise exception 'withdraw limited Admin roles before rolling back audit protection';end if;
 update qg_private.admin_access_state set scoped_enforcement_ready=false,updated_at=now() where singleton;
end$$;
drop policy qg_admin_audit_client_actor on public.audit_logs;
drop trigger qg_admin_sanitize_audit_before_insert on public.audit_logs;
-- Keep the private backup, pure sanitizer functions and every existing audit row.
