do $restore$
declare p record;
begin
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 if exists(select 1 from qg_private.admin_memberships m join public.users u on u.id=m.user_id where m.admin_role='limited' and u.role='admin') then raise exception 'cannot remove raw-access fences while limited administrators are active';end if;
 update qg_private.admin_access_state set scoped_enforcement_ready=false,updated_at=now() where singleton;
 for p in select * from qg_private.admin_access_fences loop execute format('drop policy %I on %I.%I',p.policy_name,p.schema_name,p.table_name);end loop;
end $restore$;
-- Retain fence manifest and original policy backup for review; no user data is restored/deleted.
