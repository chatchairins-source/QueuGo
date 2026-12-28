-- Run in a transaction. Refuses destructive rollback after any real enrollment.
-- Retains the private pre-change backup and all existing audit history.
do $$begin
 perform pg_advisory_xact_lock(hashtextextended('queuego-admin-access',0));
 if exists(select 1 from qg_private.admin_memberships) then
  raise exception 'Enrollment exists: restore each original role through reviewed owner recovery before removing access registry';
 end if;
end$$;
drop trigger if exists qg_guard_admin_owner_account on public.users;
drop function public.qg_admin_access_save(uuid,uuid,text,text,text[],bigint,text);
drop function public.qg_admin_access_candidates(text);
drop function public.qg_admin_access_list(text,text,integer);
drop function public.qg_admin_access_context();
drop function qg_private.admin_bootstrap_owner(uuid,text);
drop function qg_private.guard_admin_owner_account();
drop function qg_private.admin_has_permission(text);
drop function qg_private.admin_is_owner();
drop function qg_private.admin_permission_catalog();
drop table qg_private.admin_access_requests;
drop table qg_private.admin_memberships;
drop table qg_private.admin_access_state;
