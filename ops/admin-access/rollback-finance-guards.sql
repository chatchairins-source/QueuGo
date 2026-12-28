-- Review before using. Does not remove backup snapshots or audit history.
do $restore$
declare fn record;
begin
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 if exists(select 1 from qg_private.admin_memberships m join public.users u on u.id=m.user_id where m.admin_role='limited' and u.role='admin') then
  raise exception 'cannot remove scope guards while an active limited administrator exists';
 end if;
 update qg_private.admin_access_state set scoped_enforcement_ready=false,updated_at=now() where singleton;
 for fn in select definition from qg_private.admin_access_function_backups order by signature loop
  execute fn.definition;
 end loop;
end $restore$;
