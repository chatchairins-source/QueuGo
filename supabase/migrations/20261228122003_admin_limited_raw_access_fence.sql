-- Defense in depth: limited actors use permission-checked RPCs, not legacy raw-table admin branches.
update qg_private.admin_access_prechange_backup set snapshot=snapshot||jsonb_build_object('row_fence_original_policies',
 (select jsonb_agg(jsonb_build_object('schema',schemaname,'table',tablename,'name',policyname,'command',cmd,'roles',roles,'permissive',permissive,'qual',qual,'with_check',with_check)) from pg_policies where schemaname in ('public','storage')));
create table qg_private.admin_access_fences(schema_name text not null,table_name text not null,policy_name text not null,primary key(schema_name,table_name,policy_name));
alter table qg_private.admin_access_fences enable row level security;
revoke all on qg_private.admin_access_fences from public,anon,authenticated,service_role;
create function qg_private.admin_is_limited() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.users u join qg_private.admin_memberships m on m.user_id=u.id
 where u.auth_user_id=auth.uid() and u.role='admin' and m.admin_role='limited')
$$;
create function qg_private.admin_storage_read_allowed(p_bucket text,p_name text,p_owner uuid,p_owner_id text) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if not qg_private.admin_is_limited() then return true;end if;
 if coalesce(p_owner_id,p_owner::text)=auth.uid()::text then return true;end if;
 if p_bucket<>'qg-evidence' then return false;end if;
 if qg_private.admin_has_permission('documents.view') and (
  exists(select 1 from qg_private.rider_reverification_requests where selfie_path=p_name) or
  exists(select 1 from qg_private.rider_vehicle_inspection_requests where vehicle_photo_path=p_name) or
  exists(select 1 from qg_private.rider_vehicles where photo_path=p_name) or
  exists(select 1 from qg_private.rider_public_license_submissions where evidence_path=p_name)) then return true;end if;
 if qg_private.admin_has_permission('orders.view') and exists(select 1 from public.qg_delivery_proofs where photo_path=p_name or extra_photo_path=p_name) then return true;end if;
 return false;
end$$;
revoke all on function qg_private.admin_is_limited(),qg_private.admin_storage_read_allowed(text,text,uuid,text) from public,anon,service_role;
grant execute on function qg_private.admin_is_limited(),qg_private.admin_storage_read_allowed(text,text,uuid,text) to authenticated;
do $fence$
declare t record;command text;policy text;condition text;
begin
 for t in select n.nspname schema_name,c.relname table_name from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('r','p') and c.relrowsecurity loop
  if t.table_name in ('users','notifications') then
   foreach command in array array['select','insert','update','delete'] loop
    policy:='qg_limited_rpc_only_'||command;
    condition:='not (select qg_private.admin_is_limited())';
    if command='select' then condition:=condition||case when t.table_name='users' then ' or auth_user_id=(select auth.uid())' else ' or user_id=(select public.get_my_user_id())' end;end if;
    execute format('create policy %I on %I.%I as restrictive for %s to authenticated %s',policy,t.schema_name,t.table_name,command,
     case command when 'insert' then 'with check ('||condition||')' when 'update' then 'using ('||condition||') with check ('||condition||')' else 'using ('||condition||')' end);
    insert into qg_private.admin_access_fences values(t.schema_name,t.table_name,policy);
   end loop;
  else
   policy:='qg_limited_rpc_only_all';
   execute format('create policy %I on %I.%I as restrictive for all to authenticated using (not (select qg_private.admin_is_limited())) with check (not (select qg_private.admin_is_limited()))',policy,t.schema_name,t.table_name);
   insert into qg_private.admin_access_fences values(t.schema_name,t.table_name,policy);
  end if;
 end loop;
 foreach command in array array['select','insert','update','delete'] loop
  policy:='qg_limited_evidence_'||command;
  condition:=case when command='select' then 'not (select qg_private.admin_is_limited()) or qg_private.admin_storage_read_allowed(bucket_id,name,owner,owner_id)'
   else 'not (select qg_private.admin_is_limited()) or coalesce(owner_id,owner::text)=(select auth.uid())::text' end;
  execute format('create policy %I on storage.objects as restrictive for %s to authenticated %s',policy,command,
   case command when 'insert' then 'with check ('||condition||')' when 'update' then 'using ('||condition||') with check ('||condition||')' else 'using ('||condition||')' end);
  insert into qg_private.admin_access_fences values('storage','objects',policy);
 end loop;
end $fence$;
