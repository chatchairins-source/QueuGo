-- Read the exact switch consumed by the existing Saver setter/dispatcher.
create function public.qg_admin_dispatch_state() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform qg_private.admin_require_permission('dispatch.view');
 return jsonb_build_object('enabled',public.queuego_feature_enabled('route_bundle',now()),'as_of',now());
end$$;
revoke all on function public.qg_admin_dispatch_state() from public,anon;
grant execute on function public.qg_admin_dispatch_state() to authenticated;
insert into qg_private.admin_rpc_ingress_allowlist(function_oid,rpc_name,signature,source_sha256)
select p.oid,p.proname,p.oid::regprocedure::text,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') from pg_proc p where p.oid='public.qg_admin_dispatch_state()'::regprocedure;
