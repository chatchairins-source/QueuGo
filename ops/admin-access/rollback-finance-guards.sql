-- Review before using. Does not remove backup snapshots or audit history.
do $restore$
declare fn record;
begin
 if exists(select 1 from qg_private.admin_memberships where admin_role='limited' and status='active') then
  raise exception 'cannot remove scope guards while an active limited administrator exists';
 end if;
 for fn in select definition from qg_private.admin_access_function_backups order by signature loop
  execute fn.definition;
 end loop;
end $restore$;
