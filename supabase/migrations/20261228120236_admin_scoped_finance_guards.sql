-- Scoped guards are inert for legacy full Admin; never enable limited enrollment here.
create table qg_private.admin_access_function_backups (
 signature text primary key, definition text not null, source text not null, captured_at timestamptz not null default now()
);
alter table qg_private.admin_access_function_backups enable row level security;
revoke all on qg_private.admin_access_function_backups from public,anon,authenticated,service_role;
create function qg_private.admin_require_permission(p_permission text) returns void
language plpgsql security definer set search_path='' as $$
declare section text:=split_part(p_permission,'.',1);action text:=split_part(p_permission,'.',2);
begin
 perform qg_private.assert_live_session();
 if not coalesce((qg_private.admin_permission_catalog()->section)?action,false) or p_permission<>section||'.'||action then
  raise exception 'unknown admin permission' using errcode='42501';
 end if;
 if not qg_private.admin_has_permission(p_permission) then raise exception 'admin permission required: %',p_permission using errcode='42501';end if;
end$$;
revoke all on function qg_private.admin_require_permission(text) from public,anon,authenticated,service_role;
-- Match named functions only, preserve their signatures and full original definitions.
do $patch$
declare target record; fn record; patched text; matched integer;
begin
 for target in select * from (values
 ('queuego_admin_configure_ride','pricing.edit'),
 ('queuego_admin_configure_express','pricing.edit'),
 ('queuego_admin_set_saver_enabled','dispatch.edit'),
 ('queuego_admin_grant_merchant_credit','credit.grant'),
 ('queuego_admin_grant_rider_credit','credit.grant'),
 ('queuego_admin_reverse_credit','credit.grant'),
 ('queuego_admin_credit_accounts','credit.view'),
 ('queuego_admin_merchant_credit_targets','credit.view'),
 ('queuego_admin_rider_credit_targets','credit.view'),
 ('admin_cash_report','reports.view')
 ) as mapping(name,permission) loop
  matched:=0;
  for fn in select p.oid,p.prosrc,p.oid::regprocedure::text signature,pg_get_functiondef(p.oid) definition,l.lanname
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_language l on l.oid=p.prolang
   where n.nspname='public' and p.proname=target.name and p.prokind='f' loop
   matched:=matched+1;
   if fn.lanname<>'plpgsql' then raise exception 'review non-PLPGSQL guard target: %',fn.signature;end if;
   patched:=regexp_replace(fn.prosrc,'(^|\n)([ \t]*)begin([ \t]*\n)',E'\\1\\2begin\n perform qg_private.admin_require_permission('||quote_literal(target.permission)||E');\n','i');
   if patched=fn.prosrc then raise exception 'guard insertion point missing: %',fn.signature;end if;
   insert into qg_private.admin_access_function_backups(signature,definition,source) values(fn.signature,fn.definition,fn.prosrc);
   execute replace(fn.definition,fn.prosrc,patched);
  end loop;
  if matched=0 then raise exception 'required guard target missing: %',target.name;end if;
 end loop;
end $patch$;
