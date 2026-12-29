create function public.qg_admin_pricing_state() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform qg_private.admin_require_permission('pricing.view');
 return jsonb_build_object('ride',public.queuego_ride_config(),'express',public.queuego_express_config(),'as_of',now());
end$$;
revoke all on function public.qg_admin_pricing_state() from public,anon;
grant execute on function public.qg_admin_pricing_state() to authenticated;
insert into qg_private.admin_rpc_ingress_allowlist(function_oid,rpc_name,signature,source_sha256)
select p.oid,p.proname,p.oid::regprocedure::text,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') from pg_proc p where p.oid='public.qg_admin_pricing_state()'::regprocedure;
