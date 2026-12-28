update qg_private.admin_access_prechange_backup set snapshot=snapshot||jsonb_build_object('audit_original_policies',
 (select jsonb_agg(jsonb_build_object('name',policyname,'command',cmd,'roles',roles,'permissive',permissive,'qual',qual,'with_check',with_check)) from pg_policies where schemaname='public' and tablename='audit_logs'));
-- Preserve application audit history; trusted database maintenance remains separate.
create policy qg_admin_access_audit_no_update on public.audit_logs as restrictive for update to authenticated using(false) with check(false);
create policy qg_admin_access_audit_no_delete on public.audit_logs as restrictive for delete to authenticated using(false);
