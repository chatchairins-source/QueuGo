-- Exact operation gates. Does not enable limited-role enrollment.
insert into qg_private.admin_access_function_backups(signature,definition,source)
select p.oid::regprocedure::text,pg_get_functiondef(p.oid),p.prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='qg_private' and p.proname='admin_permission_catalog';
create or replace function qg_private.admin_permission_catalog() returns jsonb
language sql immutable set search_path='' as $$
 select '{"accounts":["view","edit","approve","reject","suspend","delete"],"documents":["view","edit","approve","reject"],"orders":["view","edit","cancel","delete"],"dispatch":["view","edit"],"credit":["view","grant"],"pricing":["view","edit"],"reports":["view","export"],"content":["view","edit","approve","reject","broadcast"],"support":["view","edit"],"audit":["view"],"settings":["view","edit"],"administrators":["view","manage"]}'::jsonb
$$;
-- Invoker functions can check the caller's own capability; this grants no data/action.
grant execute on function qg_private.admin_require_permission(text) to authenticated;
do $patch$
declare target record;fn record;patched text;matched integer;guard text;
begin
 for target in select * from (values
 ('public','queuego_admin_approve_shop',array['accounts.approve']),
 ('public','queuego_admin_request_shop_changes',array['accounts.edit']),
 ('public','queuego_admin_reject_shop',array['accounts.reject']),
 ('public','queuego_admin_shop_application',array['accounts.view','documents.view']),
 ('public','queuego_admin_shop_overview',array['accounts.view']),
 ('public','queuego_admin_archive_shop',array['accounts.suspend']),
 ('public','queuego_admin_delete_unopened_shop',array['accounts.delete']),
 ('public','admin_delete_user',array['accounts.delete']),
 ('public','qg_admin_update_shop_category',array['accounts.edit']),
 ('public','qg_admin_update_location',array['accounts.edit']),
 ('public','admin_delete_order_cash_safe',array['orders.delete']),
 ('public','qg_admin_order_trace',array['orders.view']),
 ('public','qg_admin_delivery_return_cases',array['orders.view']),
 ('public','qg_admin_delivery_return_cases_v2',array['orders.view']),
 ('public','qg_admin_delivery_return_action',array['orders.edit']),
 ('public','queuego_admin_public_licenses',array['documents.view']),
 ('public','qg_admin_ugc_report_action',array['support.edit']),
 ('public','qg_admin_ticket_action',array['support.edit']),
 ('qg_private','admin_dispatch_overview',array['dispatch.view']),
 ('qg_private','admin_notification_health',array['settings.view']),
 ('qg_private','admin_rider_review_page',array['documents.view']),
 ('qg_private','admin_request_rider_reverification',array['documents.edit']),
 ('qg_private','admin_request_rider_vehicle_inspection',array['documents.edit']),
 ('qg_private','admin_set_rider_document_expiry',array['documents.edit']),
 ('qg_private','admin_ugc_reports_page',array['support.view'])
 ) mapping(schema_name,name,permissions) loop
  matched:=0;
  select string_agg(' perform qg_private.admin_require_permission('||quote_literal(key)||');',E'\n') into guard from unnest(target.permissions) key;
  for fn in select p.prosrc,p.oid::regprocedure::text signature,pg_get_functiondef(p.oid) definition,l.lanname
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_language l on l.oid=p.prolang
   where n.nspname=target.schema_name and p.proname=target.name and p.prokind='f' loop
   matched:=matched+1;
   if fn.lanname<>'plpgsql' then raise exception 'review non-PLPGSQL target: %',fn.signature;end if;
   patched:=regexp_replace(fn.prosrc,'(^|\n)([ \t]*)begin([ \t]*\n)',E'\\1\\2begin\n'||guard||E'\n','i');
   if patched=fn.prosrc then raise exception 'guard point missing: %',fn.signature;end if;
   insert into qg_private.admin_access_function_backups(signature,definition,source) values(fn.signature,fn.definition,fn.prosrc);
   execute replace(fn.definition,fn.prosrc,patched);
  end loop;
  if matched=0 then raise exception 'required target missing: %.%',target.schema_name,target.name;end if;
 end loop;
 -- Decision-specific document authority: approval does not imply rejection.
 for target in select * from (values
 ('qg_private','admin_review_rider_reverification'),
 ('qg_private','admin_review_rider_vehicle'),
 ('qg_private','admin_review_rider_vehicle_inspection'),
 ('public','queuego_admin_review_public_license')
 ) mapping(schema_name,name) loop
  matched:=0;
  guard:=case when target.name='queuego_admin_review_public_license' then
   ' perform qg_private.admin_require_permission(case when p_expires_on is not null then ''documents.approve'' else ''documents.reject'' end);'
   else ' perform qg_private.admin_require_permission(case when lower(btrim(coalesce(p_decision,'''')))=''approved'' then ''documents.approve'' else ''documents.reject'' end);' end;
  for fn in select p.prosrc,p.oid::regprocedure::text signature,pg_get_functiondef(p.oid) definition,l.lanname
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_language l on l.oid=p.prolang
   where n.nspname=target.schema_name and p.proname=target.name and p.prokind='f' loop
   matched:=matched+1;
   if fn.lanname<>'plpgsql' then raise exception 'review decision target: %',fn.signature;end if;
   patched:=regexp_replace(fn.prosrc,'(^|\n)([ \t]*)begin([ \t]*\n)',E'\\1\\2begin\n'||guard||E'\n','i');
   if patched=fn.prosrc then raise exception 'decision guard point missing: %',fn.signature;end if;
   insert into qg_private.admin_access_function_backups(signature,definition,source) values(fn.signature,fn.definition,fn.prosrc);
   execute replace(fn.definition,fn.prosrc,patched);
  end loop;
  if matched=0 then raise exception 'decision target missing: %',target.name;end if;
 end loop;
end $patch$;
