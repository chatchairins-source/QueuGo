-- Owning a new upload must not let a scoped Admin bypass content/document permissions.
-- Ordinary Customer/Merchant/Rider and full/legacy Admin policy semantics remain unchanged.
update qg_private.admin_access_prechange_backup set snapshot=snapshot||jsonb_build_object('storage_scoped_write_predecessors',
 (select jsonb_agg(to_jsonb(p)) from pg_policies p where schemaname='storage' and tablename='objects'));
create policy qg_limited_storage_command_insert on storage.objects as restrictive for insert to authenticated with check(not (select qg_private.admin_is_limited()));
create policy qg_limited_storage_command_update on storage.objects as restrictive for update to authenticated using(not (select qg_private.admin_is_limited())) with check(not (select qg_private.admin_is_limited()));
create policy qg_limited_storage_command_delete on storage.objects as restrictive for delete to authenticated using(not (select qg_private.admin_is_limited()));
insert into qg_private.admin_access_fences(schema_name,table_name,policy_name) values
 ('storage','objects','qg_limited_storage_command_insert'),('storage','objects','qg_limited_storage_command_update'),('storage','objects','qg_limited_storage_command_delete');
