-- Preserve all existing rows/policies; protect future client inserts and credential values.
update qg_private.admin_access_prechange_backup set snapshot=snapshot||jsonb_build_object('audit_insert_original_policies',
 (select jsonb_agg(jsonb_build_object('name',policyname,'command',cmd,'roles',roles,'permissive',permissive,'with_check',with_check)) from pg_policies where schemaname='public' and tablename='audit_logs' and cmd='INSERT'));
create policy qg_admin_audit_client_actor on public.audit_logs as restrictive for insert to authenticated with check(
 user_id=public.get_my_user_id()
 and action not in ('admin_access_change','admin_owner_bootstrap','admin_account_approve','admin_account_reject','admin_account_suspend','admin_account_restore')
 and (public.is_active_admin() or action !~ '^admin_')
);
create function qg_private.admin_redact_audit_json(payload jsonb,depth integer default 0) returns jsonb
language plpgsql immutable security definer set search_path='' as $$
declare result jsonb;value_text text;
begin
 if payload is null then return null;end if;
 if depth>32 then return '"[TRUNCATED_NESTED_DATA]"'::jsonb;end if;
 case jsonb_typeof(payload)
 when 'object' then
  select coalesce(jsonb_object_agg(key,case when regexp_replace(lower(key),'[^a-z0-9]','','g')=any(array['password','accesstoken','refreshtoken','secret','clientsecret','signingkey','privatekey','servicerolekey','apikey','authorization','token','fcmtoken','pushtoken','devicetoken']) then '"[REDACTED]"'::jsonb else qg_private.admin_redact_audit_json(value,depth+1) end),'{}'::jsonb) into result from jsonb_each(payload);
 when 'array' then
  select coalesce(jsonb_agg(qg_private.admin_redact_audit_json(value,depth+1)),'[]'::jsonb) into result from jsonb_array_elements(payload);
 when 'string' then
  value_text:=payload#>>'{}';
  value_text:=regexp_replace(value_text,'\mBearer[[:space:]]+[A-Za-z0-9._~+/-]{20,}=*','[REDACTED_BEARER]','gi');
  value_text:=regexp_replace(value_text,'\meyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{10,}','[REDACTED_JWT]','g');
  result:=to_jsonb(value_text);
 else result:=payload;
 end case;
 return result;
end$$;
revoke all on function qg_private.admin_redact_audit_json(jsonb,integer) from public,anon,authenticated,service_role;
create function qg_private.admin_sanitize_audit_insert() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 new.metadata:=qg_private.admin_redact_audit_json(new.metadata);
 new.description:=qg_private.admin_redact_audit_json(to_jsonb(new.description))#>>'{}';
 return new;
end$$;
revoke all on function qg_private.admin_sanitize_audit_insert() from public,anon,authenticated,service_role;
create trigger qg_admin_sanitize_audit_before_insert before insert on public.audit_logs for each row execute function qg_private.admin_sanitize_audit_insert();
