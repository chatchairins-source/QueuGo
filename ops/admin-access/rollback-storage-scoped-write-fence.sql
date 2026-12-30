-- Restore the prior own-object behavior only after withdrawing every limited base Admin.
do $$begin
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 if exists(select 1 from qg_private.admin_memberships m join public.users u on u.id=m.user_id where m.admin_role='limited' and u.role='admin') then raise exception 'withdraw limited Admin roles before rollback';end if;
 update qg_private.admin_access_state set scoped_enforcement_ready=false,updated_at=now() where singleton;
end$$;
-- Keep policies/manifest in place for compatibility with the broader raw-fence rollback.
-- Earlier restrictive own-object fences still apply.
alter policy qg_limited_storage_command_insert on storage.objects with check(true);
alter policy qg_limited_storage_command_update on storage.objects using(true) with check(true);
alter policy qg_limited_storage_command_delete on storage.objects using(true);
